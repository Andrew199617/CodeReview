import { ignoreMissingFile } from '#SRC/Shared/AsyncUtils.js';
import path from 'node:path';
import * as filesystem from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { PerforceService, getNumberedFields } from '#SRC/Shared/PerforceService.js';
import { withFeatureLock } from '#SRC/Features/FeatureRegistry.js';
import { FeatureFiles } from '#SRC/Features/FeatureFiles.js';

/** @import { FeatureWorkspaceSetup } from '#SRC/Features/FeatureWorkspaceService.js' */
/** @import { FeatureWorkspaceService } from '#SRC/Features/FeatureWorkspaceService.js' */

/** @typedef {{clientExists: boolean, streamExists: boolean, rootExists: boolean}} FeatureResources */
/** @typedef {{deleteBranch?: boolean, confirmUnintegrated?: boolean, force?: boolean}} RetirementOptions */

/** @description Previews and retires owned features while preserving submitted depot history. */
export class FeatureRetirement
{
    /**
     * @description Binds retirement to the shared durable registry.
     * @param {FeatureWorkspaceService} service Feature workspace service.
     */
    constructor(service)
    {
        /** @type {FeatureWorkspaceService} */
        this.service = service;
    }

    /**
     * @description Verifies recorded ownership, scope and local boundaries before deletion.
     * @param {FeatureWorkspaceSetup} plan Saved feature.
     * @param {PerforceService} perforce Feature transport.
     * @returns {Promise<FeatureResources>} Existing owned resources; rejects unsafe paths.
     */
    async validate(plan, perforce)
    {
        if(![ 'ready', 'failed', 'retire-failed' ].includes(plan.state) || !(/^[a-f0-9-]+$/).test(plan.identifier))
        {
            throw new Error('Only a recorded completed or failed feature can be retired.');
        }

        this.service.validateDepotDirectory(plan.destination);
        const unsafeRoot = !path.isAbsolute(plan.root) || path.parse(plan.root).root === path.resolve(plan.root);
        const featureRoot = plan.root.replaceAll('\\', '/');
        const sourceRoot = plan.sourceRoot.replaceAll('\\', '/');
        const overlapsSource = unsafeRoot || this.service.doDirectoriesOverlap(featureRoot, sourceRoot);
        if(overlapsSource || this.service.doDirectoriesOverlap(plan.destination, plan.sourceMain))
        {
            throw new Error('Feature paths overlap the source or filesystem root.');
        }

        await FeatureFiles.assertNoLinkBelow(path.dirname(plan.root), plan.root);
        const [client] = await perforce.runPerforceCommand([ 'client', '-o', plan.client ]);
        const clientExists = Boolean(client?.Access);
        const sameOwner = client?.Owner === plan.connection.user;
        const sameFeature = client?.Description?.includes(plan.identifier);
        const sameRoot = clientExists && path.resolve(client.Root).toLowerCase() === path.resolve(plan.root).toLowerCase();
        if(clientExists && (!sameOwner || !sameFeature || !sameRoot))
        {
            throw new Error('Client ownership or root changed. Deletion stopped.');
        }

        if(clientExists && plan.mode === 'classic')
        {
            const expected = plan.scopes.map(scope =>
            {
                FeatureFiles.contained(plan.root, path.relative(plan.root, scope.local) || '.feature-boundary-check');
                if(!this.service.isPathWithinDirectory(scope.target, plan.destination))
                {
                    throw new Error('Feature mapping escapes its branch.');
                }

                const relative = path.relative(plan.root, scope.local)
                    .split(path.sep)
                    .join('/');
                const directory = relative
                    ? `${relative}/`
                    : '';
                return `${scope.target}/... //${plan.client}/${directory}...`;
            });

            const actual = getNumberedFields(client, 'View').map(line => line.replaceAll('"', ''));
            if(JSON.stringify(actual) !== JSON.stringify(expected))
            {
                throw new Error('Client mappings changed. Deletion stopped.');
            }
        }

        let streamExists = false;
        if(plan.mode !== 'classic')
        {
            const streams = await perforce.runPerforceCommand([ 'streams', '-F', `Stream=${plan.destination}` ]);
            streamExists = streams.length > 0;
            if(streamExists)
            {
                const [stream] = await perforce.runPerforceCommand([ 'stream', '-ov', plan.destination ]);
                if(clientExists && client.Stream !== plan.destination || stream?.Owner !== plan.connection.user || !stream?.Description?.includes(plan.identifier))
                {
                    throw new Error('Stream ownership changed. Deletion stopped.');
                }

                const clients = await perforce.runPerforceCommand([ 'clients', '-S', plan.destination ]);
                const children = await perforce.runPerforceCommand([ 'streams', '-F', `Parent=${plan.destination}` ]);
                if(children.length || clients.some(item => item.client !== plan.client))
                {
                    throw new Error('The feature has child streams or other clients. Retire those first.');
                }
            }
        }

        const rootExists = Boolean(await ignoreMissingFile(filesystem.lstat(plan.root), undefined));
        if(rootExists && !plan.steps.includes('reserve-directory') && !plan.steps.includes('create-client'))
        {
            throw new Error('The local directory was not reserved by this feature. Deletion stopped.');
        }

        return { clientExists, streamExists, rootExists };
    }

    /**
     * @description Identifies unchanged files generated by CodeReview that can be removed with the workspace.
     * @param {FeatureWorkspaceSetup} plan Saved feature.
     * @returns {Promise<Set<string>>} Exact generated paths with matching saved digests.
     */
    async generatedFiles(plan)
    {
        const generated = new Set();
        for(const [ relative, digest ] of Object.entries(plan.generatedFiles || {}))
        {
            const file = FeatureFiles.contained(plan.root, relative);
            await FeatureFiles.assertNoLinkBelow(plan.root, file);
            const bytes = await ignoreMissingFile(filesystem.readFile(file), undefined);
            if(!bytes)
            {
                continue;
            }

            const actualDigest = createHash('sha256')
                .update(bytes)
                .digest('hex');
            if(actualDigest === digest)
            {
                generated.add(path.resolve(file).toLowerCase());
            }
        }

        return generated;
    }

    /**
     * @description Inspects all local files, including files outside mapped folders, honoring P4IGNORE.
     * @param {FeatureWorkspaceSetup} plan Saved feature.
     * @param {PerforceService} perforce Feature transport.
     * @param {FeatureResources} resources Existing client and local directory.
     * @returns {Promise<string[]>} Untracked, nonignored paths blocking removal.
     */
    async offlineFiles(plan, perforce, resources)
    {
        if(!resources.rootExists)
        {
            return [];
        }

        const have = resources.clientExists
            ? await perforce.runPerforceCommand([ 'have', `${plan.root}/...` ], { allowMissing: true })
            : [];
        const tracked = new Set(have.map(file => path.resolve(file.path || file.clientFile).toLowerCase()));
        const generated = await this.generatedFiles(plan);
        const blockers = [];
        const untracked = [];
        const directories = [plan.root];
        while(directories.length)
        {
            const directory = directories.pop();
            for(const entry of await filesystem.readdir(directory, { withFileTypes: true }))
            {
                const file = path.join(directory, entry.name);
                if(entry.isSymbolicLink())
                {
                    throw new Error(`Remove or relocate the linked path before deletion: ${file}`);
                }

                if(entry.isDirectory())
                {
                    directories.push(file);
                    continue;
                }

                if(tracked.has(path.resolve(file).toLowerCase()) || generated.has(path.resolve(file).toLowerCase()))
                {
                    continue;
                }

                if(Object.hasOwn(plan.generatedFiles || {}, path.relative(plan.root, file)))
                {
                    blockers.push(file);
                    continue;
                }

                untracked.push(file);
            }
        }

        if(untracked.length)
        {
            const ignored = await perforce.findIgnoredFiles(untracked);
            blockers.push(...untracked.filter(file => !ignored.has(path.resolve(file).toLowerCase())));
        }

        return blockers;
    }

    /**
     * @description Checks opened, shelved, unresolved, offline and unintegrated work without mutations.
     * @param {FeatureWorkspaceSetup} plan Saved feature.
     * @param {PerforceService} [perforce] Optional transport for verification tests.
     * @param {{checkWorkspaceFiles?: boolean}} [options] Inspection scope.
     * @returns {Promise<object>} Reviewable deletion eligibility and outstanding integration history.
     */
    async inspect(plan, perforce = new PerforceService({ ...plan.connection, cwd: plan.sourceRoot }), options = {})
    {
        const resources = await this.validate(plan, perforce);
        const opened = await perforce.runPerforceCommand([ 'opened', '-a', `${plan.destination}/...` ], { allowMissing: true });
        const clientOpened = resources.clientExists
            ? await perforce.runPerforceCommand(['opened'], { allowMissing: true })
            : [];
        const unresolved = resources.clientExists
            ? await perforce.runPerforceCommand([ 'resolve', '-n' ], { allowMissing: true })
            : [];
        const pending = await perforce.runPerforceCommand([ 'changes', '-s', 'pending', '-c', plan.client ], { allowMissing: true });
        const shelved = await perforce.runPerforceCommand([ 'changes', '-s', 'shelved', `${plan.destination}/...` ], { allowMissing: true });
        const checkWorkspaceFiles = options.checkWorkspaceFiles !== false;
        const checkTrackedFiles = checkWorkspaceFiles && resources.clientExists && !plan.steps.includes('delete-directory');
        const modified = checkTrackedFiles
            ? await perforce.runPerforceCommand([ 'diff', '-se', `${plan.root}/...` ], { allowMissing: true })
            : [];
        const missing = checkTrackedFiles
            ? await perforce.runPerforceCommand([ 'diff', '-sd', `${plan.root}/...` ], { allowMissing: true })
            : [];
        const offline = checkWorkspaceFiles
            ? await this.offlineFiles(plan, perforce, resources)
            : [];
        const blockers = [];
        const workspaceBlockers = [];
        if(opened.length || clientOpened.length)
        {
            blockers.push('Submit or revert all checked-out files before deleting.');
        }

        if(unresolved.length)
        {
            blockers.push('Resolve all pending integrations before deleting.');
        }

        if(pending.length || shelved.length)
        {
            blockers.push('Preserve or remove pending and shelved changelists before deleting.');
        }

        if(modified.length || missing.length)
        {
            workspaceBlockers.push('Reconcile offline edits and missing tracked files, then submit or revert them.');
        }

        if(offline.length)
        {
            workspaceBlockers.push(`Resolve offline files by submitting them, moving them elsewhere, or adding disposable files to .p4ignore:\n${offline.join('\n')}`);
        }

        blockers.push(...workspaceBlockers);
        const unintegrated = [];
        for(const scope of plan.scopes)
        {
            const records = await perforce.runPerforceCommand([ 'interchanges', `${scope.target}/...`, `${scope.source}/...` ], { allowMissing: true });
            unintegrated.push(...records);
        }

        const canDelete = blockers.length === 0;
        return { ...resources, identifier: plan.identifier, root: plan.root, destination: plan.destination, blockers, workspaceBlockers, offline, unintegrated, canDelete };
    }

    /**
     * @description Rechecks eligibility then removes only the recorded client and directory, optionally deleting depot files through a normal submission.
     * @param {FeatureWorkspaceSetup} plan Saved feature.
     * @param {RetirementOptions} options Explicit deletion choices.
     * @returns {Promise<FeatureWorkspaceSetup>} Retired result; saved feature data is removed and submitted history remains available.
     */
    retire(plan, options = {})
    {
        const retireSettled = async () =>
        {
            await this.service.settleInterrupted(plan);
            return this.retireUnlocked(plan, options);
        };

        return withFeatureLock(this.service.storage, retireSettled);
    }

    /**
     * @description Removes saved feature data after cleanup and prevents older profiles from importing it again.
     * @param {FeatureWorkspaceSetup} plan Retired feature.
     * @returns {Promise<void>} Registry and saved prompt removed.
     */
    async forget(plan)
    {
        const record = FeatureFiles.contained(this.service.storage, `${plan.identifier}.json`);
        await filesystem.writeFile(`${record}.retired`, 'Retired\r\n');
        await filesystem.rm(FeatureFiles.contained(this.service.storage, `${plan.identifier}.codex-request.json`), { force: true });
        await filesystem.rm(`${record}.tmp`, { force: true });
        await filesystem.rm(record, { force: true });
    }

    /**
     * @description Runs retirement under the shared operation lock.
     * @param {FeatureWorkspaceSetup} plan Saved feature.
     * @param {RetirementOptions} options Explicit deletion choices.
     * @returns {Promise<FeatureWorkspaceSetup>} Retired feature.
     */
    async retireUnlocked(plan, options)
    {
        const perforce = new PerforceService({ ...plan.connection, cwd: plan.sourceRoot });
        const message = options.force
            ? 'Checking ownership and submitted integration history'
            : 'Checking ownership, opened files, offline files and integration history';
        this.service.reportProgress(message);
        const inspection = await this.inspect(plan, perforce, { checkWorkspaceFiles: !options.force });
        if(!inspection.canDelete)
        {
            throw new Error(inspection.blockers.join('\n\n'));
        }

        if(options.deleteBranch && inspection.unintegrated.length && !options.confirmUnintegrated)
        {
            throw new Error('The feature has submitted work not integrated back to its source. Explicit confirmation is required to delete the branch.');
        }

        if(options.deleteBranch && !inspection.clientExists)
        {
            const files = await perforce.runPerforceCommand([ 'files', `${plan.destination}/...` ], { allowMissing: true });
            if(files.some(file => ![ 'delete', 'move/delete' ].includes(file.action)))
            {
                throw new Error('The branch contains submitted files but its client is missing. Keep the Perforce branch during local cleanup, or restore its client before deleting depot files.');
            }
        }

        try
        {
            if(options.deleteBranch && inspection.streamExists)
            {
                await this.service.runSetupStep(plan, { name: 'unlock-stream', run: () => perforce.unlockFeatureStream(plan) });
            }

            if(options.deleteBranch && inspection.clientExists)
            {
                const deletionStep = { name: 'delete-branch', async run()
                {
                    const files = await perforce.runPerforceCommand([ 'files', `${plan.destination}/...` ], { allowMissing: true });
                    if(files.some(file => ![ 'delete', 'move/delete' ].includes(file.action)))
                    {
                        await perforce.runPerforceCommand([ 'delete', `${plan.destination}/...` ]);
                        await perforce.runPerforceCommand([ 'submit', '-d', `Retire CodeReview feature ${plan.identifier}; preserve depot history`, `${plan.destination}/...` ]);
                    }
                } };

                await this.service.runSetupStep(plan, deletionStep);
            }

            if(inspection.rootExists)
            {
                await FeatureFiles.assertNoLinkBelow(path.dirname(plan.root), plan.root);
                await this.service.runSetupStep(plan, { name: 'delete-directory', run: () => filesystem.rm(plan.root, { recursive: true }) });
            }

            if(inspection.clientExists)
            {
                await this.service.runSetupStep(plan, { name: 'delete-client', run: () => perforce.runPerforceCommand([ 'client', '-d', plan.client ]) });
            }

            if(options.deleteBranch && inspection.streamExists)
            {
                await this.service.runSetupStep(plan, { name: 'delete-stream', run: () => perforce.runPerforceCommand([ 'stream', '-d', plan.destination ]) });
            }

            Object.assign(plan, { state: 'retired', retiredAt: new Date().toISOString() });
            await this.forget(plan);
            return plan;
        }
        catch(error)
        {
            plan.failedStage = plan.state;
            plan.state = 'retire-failed';
            plan.error = error.message;
            await this.service.save(plan);
            throw error;
        }
    }
}
