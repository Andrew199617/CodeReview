import * as filesystem from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { FeatureFiles } from '#SRC/Features/FeatureFiles.js';

/**
 * @description Creates or reuses a validated workspace-specific link to the running development extension.
 * @param {string} storage Shared feature registry directory.
 * @param {string} extensionPath Running development extension directory.
 * @param {string} workspaceFile Feature workspace file.
 * @returns {Promise<string>} Stable development path for this feature and source checkout.
 */
export async function ensureDevelopmentLink(storage, extensionPath, workspaceFile)
{
    const source = await filesystem.realpath(extensionPath);
    const identity = JSON.stringify([ source, path.resolve(workspaceFile) ]);
    const key = createHash('sha256').update(identity).digest('hex');
    const directory = path.join(storage, 'editor-links');
    await FeatureFiles.assertOrdinaryPath(directory);
    await filesystem.mkdir(directory, { recursive: true });
    const link = path.join(directory, key);
    let type = 'dir';
    if(process.platform === 'win32')
    {
        type = 'junction';
    }

    try
    {
        await filesystem.symlink(source, link, type);
    }
    catch(error)
    {
        if(error.code !== 'EEXIST')
        {
            throw error;
        }

        const info = await filesystem.lstat(link);
        const target = await filesystem.realpath(link);
        if(!info.isSymbolicLink() || path.relative(source, target) !== '')
        {
            throw new Error(`The feature editor link does not point to the running extension: ${link}`);
        }
    }

    return link;
}
