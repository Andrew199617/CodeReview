import { ignoreFailure, ignoreMissingFile } from '#SRC/Shared/AsyncUtils.js';
import { PromptLifecycleState } from '#SRC/Features/PromptLifecycle.js';
import * as filesystem from 'node:fs/promises';
import { watch } from 'node:fs';
import path from 'node:path';
import * as vscode from 'vscode';

/** @import { FeatureWorkspaceProgress } from '#SRC/Features/FeatureWorkspaceProgress.js' */

/**
 * @description Keeps prompt startup and exit diagnostics in the feature progress view.
 * @param {string} statusPath Launch-specific status file.
 * @param {FeatureWorkspaceProgress} progress Existing feature progress view.
 * @param {string} [providerName] Provider name used in monitoring diagnostics.
 * @returns {{attach: function(vscode.Terminal): void, dispose: function(): void}} Terminal lifecycle tracking.
 */
export function watchPromptProgress(statusPath, progress, providerName = 'Prompt')
{
    const statusFilename = path.basename(statusPath);
    let watcher;
    let subscription;
    let terminal;

    let stopped = false;
    let closing = false;
    let consumedContent = '';
    let settled = false;
    let failed = false;
    let exited = false;

    let readPending = false;
    let reading = Promise.resolve();

    /** @description Releases file notifications while retaining terminal-close cleanup. */
    function stopWatching()
    {
        readPending = false;
        watcher?.close();
        watcher = undefined;
    }

    /** @description Stops monitoring and releases the terminal event listener. */
    function dispose()
    {
        if(stopped)
        {
            return;
        }

        stopped = true;
        stopWatching();
        subscription?.dispose();
        subscription = undefined;
    }

    /**
     * @description Retains monitoring failures and releases file notifications.
     * @param {Error} error Filesystem or parser failure.
     * @param {string} operation Failed monitoring operation.
     */
    function failMonitoring(error, operation)
    {
        if(stopped)
        {
            return;
        }

        progress.finish(new Error(`Could not ${operation} ${providerName} startup progress: ${error.message}`));
        settled = true;
        exited = true;
        stopWatching();
    }

    /** @description Replays complete status records and retains failures after startup. */
    async function readStatus()
    {
        const content = await ignoreMissingFile(filesystem.readFile(statusPath, 'utf8'), undefined);
        if(stopped || content === undefined)
        {
            return;
        }

        if(!content.startsWith(consumedContent))
        {
            consumedContent = '';
        }

        const lines = content.slice(consumedContent.length).split('\n');
        for(let i = 0; i < lines.length - 1; i++)
        {
            if(stopped)
            {
                return;
            }

            const event = JSON.parse(lines[i]);
            consumedContent += `${lines[i]}\n`;
            if(event.state === PromptLifecycleState.Failed)
            {
                progress.finish(new Error(event.message));
                settled = true;
                failed = true;
                exited = true;
            }
            else if(event.state === PromptLifecycleState.Started || event.state === PromptLifecycleState.Completed)
            {
                if(event.state === PromptLifecycleState.Completed)
                {
                    exited = true;
                }

                progress.finish(undefined, event.message);
                settled = true;
            }
            else
            {
                progress.report({ message: event.message, completed: true });
            }
        }

        if(exited)
        {
            stopWatching();
        }
    }

    /**
     * @description Waits for the preceding read before processing the next status snapshot.
     * @param {Promise<void>} previous Earlier queued status read.
     * @returns {Promise<void>} Completes after status updates or error reporting.
     */
    async function readAfter(previous)
    {
        try
        {
            await previous;
            if(stopped || closing || exited)
            {
                readPending = false;
                return;
            }

            readPending = false;
            await readStatus();
        }
        catch(error)
        {
            failMonitoring(error, 'read');
        }
    }

    /** @description Coalesces file notifications and serializes status reads. */
    function refresh()
    {
        if(!stopped && !closing && !exited && !readPending)
        {
            readPending = true;
            reading = readAfter(reading);
        }

        return reading;
    }

    /**
     * @description Reads relevant directory changes, including events without a filename.
     * @param {string} eventType Native change or rename notification.
     * @param {string | Buffer | null} filename Changed directory entry when available.
     */
    function onChange(eventType, filename)
    {
        if(filename && filename.toString() !== statusFilename)
        {
            return;
        }

        refresh();
    }

    /**
     * @description Retains native watcher errors while the terminal is still running.
     * @param {Error} error Native watcher failure.
     */
    function onWatchError(error)
    {
        if(!closing && !exited)
        {
            failMonitoring(error, 'watch');
        }
    }

    /**
     * @description Reads final diagnostics when the launcher terminal exits.
     * @param {vscode.Terminal} closed Closed VS Code terminal.
     * @returns {Promise<void>} Final state retained in the progress view.
     */
    async function onClose(closed)
    {
        if(closed !== terminal || stopped || closing)
        {
            return;
        }

        closing = true;
        try
        {
            await reading;
            if(stopped)
            {
                return;
            }

            await readStatus();
            const code = closed.exitStatus?.code;
            if(!stopped && !failed && (!settled || code !== undefined && code !== 0))
            {
                progress.finish(new Error(`${providerName} terminal closed before successful completion (exit code: ${code ?? 'unavailable'}). Review the startup log above and send the prompt again to retry.`));
            }
        }
        catch(error)
        {
            failMonitoring(error, 'read');
        }
        finally
        {
            dispose();
            await ignoreFailure(filesystem.rm(statusPath, { force: true }), undefined);
        }
    }

    /**
     * @description Starts monitoring the terminal after it has been created.
     * @param {vscode.Terminal} launched Terminal running the prompt launcher.
     * @returns {void} Tracks startup without blocking the interactive session.
     */
    function attach(launched)
    {
        if(stopped || terminal)
        {
            return;
        }

        terminal = launched;
        subscription = vscode.window.onDidCloseTerminal(onClose);
        try
        {
            watcher = watch(path.dirname(statusPath), onChange);
            watcher.on('error', onWatchError);
            refresh();
        }
        catch(error)
        {
            failMonitoring(error, 'watch');
        }
    }

    return { attach, dispose };
}
