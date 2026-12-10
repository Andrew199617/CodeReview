import { ignoreMissingFile } from '#SRC/Shared/AsyncUtils.js';
import path from 'node:path';
import os from 'node:os';
import * as filesystem from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

/** @import { FileHandle } from 'node:fs/promises' */

/** @description Maximum retries when Windows briefly holds a registry record open. */
const RECORD_REPLACEMENT_ATTEMPTS = 6;

/** @description Base delay between registry replacement attempts in milliseconds. */
const RECORD_REPLACEMENT_DELAY_MS = 50;

/**
 * @description Atomically replaces a record, retrying transient Windows sharing failures.
 * @param {string} temporary Newly written file.
 * @param {string} destination Existing registry record.
 * @returns {Promise<void>} Replacement completed without deleting the old record first.
 */
export async function replaceFeatureRecord(temporary, destination)
{
    for(let i = 0; i < RECORD_REPLACEMENT_ATTEMPTS; i++)
    {
        try
        {
            await filesystem.rename(temporary, destination);
            return;
        }
        catch(error)
        {
            if(![ 'EPERM', 'EBUSY', 'EACCES' ].includes(error.code) || i === RECORD_REPLACEMENT_ATTEMPTS - 1)
            {
                throw error;
            }

            await delay(RECORD_REPLACEMENT_DELAY_MS * (i + 1));
        }
    }
}

/**
 * @description Locates the shared desktop and command-line feature registry.
 * @returns {string} Machine-local CodeReview registry directory.
 */
export function featureStorage()
{
    return path.join(os.homedir(), '.codereview', 'features');
}

/**
 * @description Imports older profile-owned CodeReview records without replacing shared records.
 * @param {string} source Previous extension storage.
 * @param {string} destination Shared registry.
 * @returns {Promise<void>} Existing CodeReview features remain discoverable.
 */
export async function migrateFeatureRecords(source, destination)
{
    const names = await ignoreMissingFile(filesystem.readdir(source), []);
    await filesystem.mkdir(destination, { recursive: true });
    for(const name of names)
    {
        if(!(/^[a-f0-9-]+\.json$/).test(name))
        {
            continue;
        }

        if(await ignoreMissingFile(filesystem.stat(path.join(destination, `${name}.retired`)), undefined))
        {
            continue;
        }

        try
        {
            await filesystem.copyFile(path.join(source, name), path.join(destination, name), filesystem.constants.COPYFILE_EXCL);
        }
        catch(error)
        {
            if(error.code !== 'EEXIST')
            {
                throw error;
            }
        }
    }
}

/**
 * @description Checks that an existing lock belongs to a process which has exited.
 * @param {string} lock Registry lock file.
 * @returns {Promise<boolean>} Whether the lock can be safely removed.
 */
async function hasStoppedLockOwner(lock)
{
    let owner;
    try
    {
        owner = JSON.parse(await filesystem.readFile(lock, 'utf8'));
    }
    catch(error)
    {
        if(error.code === 'ENOENT')
        {
            return false;
        }

        if(error instanceof SyntaxError)
        {
            throw new Error(`Cannot verify the owner of ${lock}. The lock was kept; inspect it before removing it.`);
        }

        throw error;
    }

    if(!Number.isSafeInteger(owner?.pid) || owner.pid <= 0)
    {
        throw new Error(`Cannot verify the owner of ${lock}. The lock was kept; inspect it before removing it.`);
    }

    try
    {
        process.kill(owner.pid, 0);
    }
    catch(error)
    {
        if(error.code === 'ESRCH')
        {
            return true;
        }

        throw new Error(`Cannot verify whether feature process ${owner.pid} is running. The lock at ${lock} was kept: ${error.message}`);
    }

    throw new Error(`Another feature operation holds ${lock} (process ${owner.pid}, started ${owner.started || 'unknown'}). Wait for that operation to finish.`);
}

/**
 * @description Serializes stale-lock recovery so competing windows cannot remove a new owner's lock.
 * @param {string} lock Registry lock file.
 * @returns {Promise<FileHandle>} Exclusively acquired operation lock.
 */
async function recoverFeatureLock(lock)
{
    const recoveryLock = `${lock}.recovery`;
    let recovery;
    try
    {
        recovery = await filesystem.open(recoveryLock, 'wx');
    }
    catch(error)
    {
        if(error.code === 'EEXIST')
        {
            throw new Error(`Feature lock recovery is already in progress. Retry shortly. If this persists after an interrupted recovery, inspect ${recoveryLock} before removing it.`);
        }

        throw error;
    }

    try
    {
        await recovery.writeFile(JSON.stringify({ pid: process.pid, started: new Date().toISOString() }));
        if(await hasStoppedLockOwner(lock))
        {
            await filesystem.unlink(lock);
        }

        return await filesystem.open(lock, 'wx');
    }
    finally
    {
        await recovery.close();
        await filesystem.unlink(recoveryLock);
    }
}

/**
 * @description Serializes CLI and editor mutations and recovers locks left by stopped processes.
 * @param {string} storage Shared feature registry.
 * @param {function(): Promise<unknown>} action Authorized operation.
 * @returns {Promise<unknown>} Operation result.
 */
export async function withFeatureLock(storage, action)
{
    await filesystem.mkdir(storage, { recursive: true });
    const lock = path.join(storage, 'operation.lock');
    let handle;
    try
    {
        handle = await filesystem.open(lock, 'wx');
    }
    catch(error)
    {
        if(error.code !== 'EEXIST')
        {
            throw error;
        }

        handle = await recoverFeatureLock(lock);
    }

    try
    {
        await handle.writeFile(JSON.stringify({ pid: process.pid, started: new Date().toISOString() }));
        await handle.close();
        return await action();
    }
    finally
    {
        await handle.close();
        await filesystem.unlink(lock);
    }
}
