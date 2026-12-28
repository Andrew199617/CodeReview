import { readFileSync } from 'node:fs';
import { PerforceService } from '#SRC/Shared/PerforceService.js';
import { filePatch, gitProvider, swarmProvider } from './ReviewProvider.js';

/**
 * @description Handles one read-only request from Buddy. Configuration comes from the host.
 * @param {object} request Validated selection.
 * @returns {Promise<object>} Review page, change manifest or patch.
 */
async function read(request)
{
    let provider;
    if(request.source === 'git')
    {
        provider = gitProvider(process.cwd(), process.env.REVIEW_BASE);
    }
    else
    {
        const perforce = new PerforceService({ cwd: process.cwd() });
        const base = await perforce.getSwarmUrlFromProperty();
        if(!base)
        {
            throw new Error('Swarm is unavailable.');
        }

        const swarm = swarmProvider(perforce, base, process.env.REVIEW_PROJECT);
        if(!request.ref)
        {
            return { ...await swarm.list(request.after), project: process.env.REVIEW_PROJECT };
        }

        provider = swarm;
    }

    const change = await provider.open(request.ref);
    if(request.index === undefined || request.index === null)
    {
        return change;
    }

    if(request.version !== change.version)
    {
        return { notice: 'Change updated. Reopen it to see the latest files.' };
    }

    return await filePatch(provider, change, request.index);
}

try
{
    const result = await read(JSON.parse(readFileSync(0, 'utf8')));
    process.stdout.write(JSON.stringify(result));
}
catch
{
    process.exitCode = 1;
}
