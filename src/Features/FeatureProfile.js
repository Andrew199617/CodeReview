import * as filesystem from 'node:fs/promises';
import path from 'node:path';

/**
 * @description Lists saved desktop profiles and identifies the current profile when possible.
 * @param {string} storagePath Extension global storage directory supplied by VS Code.
 * @returns {Promise<{current: string, names: string[]}>} Existing profile choices and detected selection.
 */
export async function readAvailableProfiles(storagePath)
{
    const normalized = storagePath.replaceAll('\\', '/');
    const custom = normalized.match(/^(?<userDirectory>.+)\/profiles\/(?<profileId>.+)\/globalStorage\/[^/]+$/);
    const standard = normalized.match(/^(?<userDirectory>.+)\/globalStorage\/[^/]+$/);
    const userDirectory = custom?.groups.userDirectory || standard?.groups.userDirectory;
    if(!userDirectory)
    {
        return { current: '', names: [] };
    }

    try
    {
        const content = await filesystem.readFile(path.join(userDirectory, 'globalStorage', 'storage.json'), 'utf8');
        const metadata = JSON.parse(content);
        const profiles = metadata.userDataProfiles || [];
        if(!Array.isArray(profiles))
        {
            return { current: '', names: [] };
        }

        const names = [...new Set([ 'Default', ...profiles.filter(profile => typeof profile.name === 'string').map(profile => profile.name) ])];
        if(custom)
        {
            const profile = profiles.find(entry => entry.location === custom.groups.profileId);
            return { current: typeof profile?.name === 'string' ? profile.name : '', names };
        }

        if(profiles.some(profile => profile.useDefaultFlags?.globalState))
        {
            return { current: '', names };
        }

        return { current: 'Default', names };
    }
    catch
    {
        return { current: '', names: [] };
    }
}

/**
 * @description Resolves the current desktop profile from VS Code's profile-scoped extension storage.
 * @param {string} storagePath Extension global storage directory supplied by VS Code.
 * @returns {Promise<string>} Profile name, or empty when the storage cannot identify it reliably.
 */
export async function readCurrentProfile(storagePath)
{
    return (await readAvailableProfiles(storagePath)).current;
}

