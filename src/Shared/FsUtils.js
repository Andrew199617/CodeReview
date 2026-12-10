import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * @description Creates the directory and any missing parents.
 * @param {string} strDir Directory to create.
 * @returns {Promise<void>} Resolves when the directory is ready.
 */
export async function ensureDir(strDir)
{
    await fs.mkdir(strDir, { recursive: true });
}

export function sanitizeFileName(strName)
{
    return strName.replace(/[\\/:*?"<>|]/g, '_');
}

/**
 * @description Reads a UTF-8 text file.
 * @param {string} strFile File path to resolve and read.
 * @returns {Promise<string>} File contents.
 */
export function readText(strFile)
{
    return fs.readFile(path.resolve(strFile), 'utf8');
}

/**
 * @description Normalizes end of line characters to LF only.
 * @param {string} content Raw text content.
 * @returns {string} Normalized content.
 */
export function normalizeEols(content)
{
    if(content === null || content === undefined)
    {
        return '';
    }

    return String(content)
        .replace(/\r\n/g, '\n')
        .replace(/\r/g, '\n');
}
