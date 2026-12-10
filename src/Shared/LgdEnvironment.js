import * as filesystem from 'node:fs/promises';
import path from 'node:path';

/**
 * @description Resolves a console Node.js executable without a shell shim.
 * @param {string} [searchPath] Executable search path.
 * @returns {Promise<string>} Absolute executable path without a shell shim.
 */
export async function findNodeRuntime(searchPath = process.env.PATH || '')
{
    let executable = 'node';
    if(process.platform === 'win32')
    {
        executable = 'node.exe';
    }

    for(const directory of searchPath.split(path.delimiter).filter(Boolean))
    {
        const candidate = path.join(directory, executable);
        try
        {
            const resolved = await filesystem.realpath(candidate);
            const info = await filesystem.stat(resolved);
            if(info.isFile())
            {
                return resolved;
            }
        }
        catch(error)
        {
            if(error.code !== 'ENOENT' && error.code !== 'ENOTDIR')
            {
                throw error;
            }
        }
    }

    const error = new Error('Node.js was not found on PATH.');
    error.code = 'NODE_RUNTIME_NOT_FOUND';
    throw error;
}

