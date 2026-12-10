import { ignoreFailure } from '#SRC/Shared/AsyncUtils.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import * as filesystem from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { PerforceService, serializePerforceForm } from '#SRC/Shared/PerforceService.js';
import { FeatureWorkspaceService } from '#SRC/Features/FeatureWorkspaceService.js';
import { FeatureRetirement } from '#SRC/Features/FeatureRetirement.js';

/**
 * @description Finds an available loopback port; the server claims it after this listener closes.
 * @returns {Promise<number>} Available local port.
 */
async function localPort()
{
    const server = net.createServer();
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    await new Promise(resolve => server.close(resolve));
    return port;
}

/** @description Maximum connection attempts while waiting for the test Perforce server to start. */
const SERVER_STARTUP_ATTEMPTS = 20;

/** @description Delay in milliseconds between test server connection attempts. */
const SERVER_RETRY_DELAY_MS = 100;

/** @description Maximum duration in milliseconds of the isolated Perforce integration test. */
const INTEGRATION_TEST_TIMEOUT_MS = 300000;

/** @description Runs isolated p4d scenarios, checking pinned revisions, pending edits and recovery; requires P4D_TEST_BINARY. */
test('isolated Perforce feature workspaces', { skip: !process.env.P4D_TEST_BINARY && 'Set P4D_TEST_BINARY to run against an isolated p4d server', timeout: INTEGRATION_TEST_TIMEOUT_MS }, async context =>
{
    const root = path.resolve('artifacts/tests', `features-${Date.now()}`);
    const serverRoot = path.join(root, 'server');
    await filesystem.mkdir(serverRoot, { recursive: true });
    const previousIgnore = process.env.P4IGNORE;
    Object.assign(process.env, { P4IGNORE: path.join(root, 'test.p4ignore') });
    await filesystem.writeFile(process.env.P4IGNORE, '');
    const port = `127.0.0.1:${await localPort()}`;
    const child = spawn(process.env.P4D_TEST_BINARY, [ '-r', serverRoot, '-p', port, '-L', path.join(serverRoot, 'server.log'), '-J', path.join(serverRoot, 'journal') ], { windowsHide: true, stdio: 'ignore' });
    let launchError;
    child.on('error', error =>
    {
        launchError = error;
    });

    const source = path.join(root, 'source');
    await filesystem.mkdir(source);
    const perforce = new PerforceService({ port, user: 'feature-test', client: 'source', cwd: source });
    try
    {
        let connected = false;
        for(let i = 0; i < SERVER_STARTUP_ATTEMPTS; i++)
        {
            if(launchError)
            {
                throw launchError;
            }

            try
            {
                await perforce.runPerforceCommand(['info']);
                connected = true;
                break;
            }
            catch
            {
                await delay(SERVER_RETRY_DELAY_MS);
            }
        }

        assert.equal(connected, true, 'Temporary Perforce server did not start.');
        await perforce.runPerforceCommand([ 'depot', '-i' ], { input: serializePerforceForm({ Depot: 'streams', Type: 'stream', StreamDepth: '//streams/1', Map: 'streams/...' }) });
        await perforce.runPerforceCommand([ 'stream', '-i' ], { input: serializePerforceForm({ Stream: '//streams/main', Owner: 'feature-test', Name: 'main', Parent: 'none', ParentView: 'inherit', Type: 'mainline',
            Paths: [ 'share Project/...', 'share Shared/...', 'share Other/...', 'share C_Sharp/.editorconfig' ] }) });
        await perforce.runPerforceCommand([ 'client', '-i' ], { input: serializePerforceForm({ Client: 'source', Owner: 'feature-test', Root: source, Stream: '//streams/main' }) });
        await context.test('review commands and updated connections use the configured identity', async () =>
        {
            const reviewOutput = await perforce.run('p4', perforce._buildArgs(['info']));
            assert.match(reviewOutput, /User name: feature-test/);
            const updatedConnection = new PerforceService({ port, user: 'old-user', client: 'old-client', cwd: source });
            updatedConnection.updateConnection({ port, user: 'feature-test', client: 'source', cwd: source });
            assert.equal((await updatedConnection.runPerforceCommand(['info']))[0].clientName, 'source');
        });

        for(const folder of [ 'Project', 'Shared', 'Other' ])
        {
            await filesystem.mkdir(path.join(source, folder));
            await filesystem.writeFile(path.join(source, folder, 'file.txt'), 'submitted\n');
            await perforce.runPerforceCommand([ 'add', '-I', path.join(source, folder, 'file.txt') ]);
        }

        const sharedConfig = path.join(source, 'C_Sharp', '.editorconfig');
        await filesystem.mkdir(path.dirname(sharedConfig));
        await filesystem.writeFile(sharedConfig, 'root = true\n');
        await perforce.runPerforceCommand([ 'add', '-I', sharedConfig ]);
        await perforce.runPerforceCommand([ 'submit', '-d', 'Fixture baseline' ]);
        await perforce.runPerforceCommand([ 'edit', path.join(source, 'Project', 'file.txt') ]);
        await filesystem.writeFile(path.join(source, 'Project', 'file.txt'), 'pending edit\n');
        const service = new FeatureWorkspaceService(path.join(root, 'registry'));
        const plans = [];
        for(const mode of [ 'classic', 'stream', 'tasks' ])
        {
            for(const multiple of [ false, true ])
            {
                const name = mode + (multiple ? '-multi' : '-single');
                const settings = { mode, seedLocal: mode === 'stream', sourceMain: '//streams/main', destination: mode === 'classic' ? '//depot/features' : `//streams/feature-\${feature}`, localDirectory: path.join(root, 'features') };
                const folders = (multiple ? [ 'Project', 'Shared' ] : ['Project']).map(folder => ({ name: folder, path: path.join(source, folder) }));
                plans.push(await service.prepareFeatureWorkspace({ name, settings, folders, perforce }));
            }
        }

        await perforce.runPerforceCommand([ 'edit', path.join(source, 'Shared', 'file.txt') ]);
        await filesystem.writeFile(path.join(source, 'Shared', 'file.txt'), 'newer submit after review\n');
        await perforce.runPerforceCommand([ 'change', '-i' ], { input: serializePerforceForm({ Change: 'new', Client: 'source', User: 'feature-test', Description: 'Newer source submit', Files: ['//streams/main/Shared/file.txt'] }) });
        const pending = await perforce.runPerforceCommand([ 'changes', '-s', 'pending', '-c', 'source' ]);
        await perforce.runPerforceCommand([ 'submit', '-c', String(pending[0].change) ]);

        for(const plan of plans)
        {
            await context.test(`${plan.mode}: ${plan.scopes.length} selected folders use the reviewed baseline and reject collisions`, async () =>
            {
                const result = await service.create(plan, perforce);
                assert.equal(result.state, 'ready');
                for(const scope of result.scopes)
                {
                    assert.equal((await filesystem.readFile(path.join(scope.local, 'file.txt'), 'utf8')).replaceAll('\r\n', '\n'), 'submitted\n');
                }

                const target = new PerforceService(result.connection);
                let expectedFiles = plan.scopes.length;
                if(plan.inheritParentPaths)
                {
                    expectedFiles = 4;
                }

                assert.equal((await target.runPerforceCommand([ 'have', `${plan.root}/...` ])).length, expectedFiles);
                if(plan.inheritParentPaths)
                {
                    assert.equal((await filesystem.readFile(path.join(plan.root, 'Other', 'file.txt'), 'utf8')).replaceAll('\r\n', '\n'), 'submitted\n');
                    assert.equal((await filesystem.readFile(path.join(plan.root, 'C_Sharp', '.editorconfig'), 'utf8')).replaceAll('\r\n', '\n'), 'root = true\n');
                }

                const workspace = JSON.parse(await filesystem.readFile(result.workspaceFile, 'utf8'));
                assert.equal(workspace.settings['perforce.client'], plan.client);
                assert.equal(workspace.settings['lgd.options.features.connection'], undefined);
                assert.deepEqual(workspace.folders.map(folder => folder.name), plan.scopes.map(scope => scope.name));
                if(plan.mode === 'stream')
                {
                    assert.equal((await perforce.runPerforceCommand([ 'files', `${plan.destination}/...` ], { allowMissing: true })).length, 0, 'Sparse creation must not populate server file revisions.');
                }

                const collision = { ...plan, identifier: randomUUID(), steps: [] };
                await assert.rejects(service.create(collision, perforce), /already exists/);
            });
        }

        await context.test('failed sparse baseline before client creation can be fully retired', async () =>
        {
            const settings = { mode: 'stream', destination: `//streams/failed-\${feature}`, localDirectory: path.join(root, 'features') };
            const plan = await service.prepareFeatureWorkspace({ name: 'baseline', settings, folders: [{ name: 'Shared', path: path.join(source, 'Shared') }], perforce });
            await filesystem.mkdir(plan.root);
            plan.steps.push('reserve-directory');
            await perforce.createFeatureStream(plan);
            plan.steps.push('create-stream');
            plan.baseline += 100;
            plan.state = 'failed';
            await service.save(plan);
            const retirement = new FeatureRetirement(service);
            const inspection = await retirement.inspect(plan);
            assert.equal(inspection.clientExists, false);
            assert.equal(inspection.canDelete, true);
            await retirement.retire(plan, { deleteBranch: true });
            assert.equal(await ignoreFailure(filesystem.stat(plan.root), false), false);
            assert.equal((await service.listFeatureWorkspaces()).some(record => record.identifier === plan.identifier), false);
            assert.equal((await perforce.runPerforceCommand([ 'streams', '-F', `Stream=${plan.destination}` ])).length, 0);
        });

        await context.test('verified seeding, pending changes and guarded retirement work against Perforce', async () =>
        {
            const folders = [ 'Project', 'Shared' ].map(name => ({ name, path: path.join(source, name) }));
            const settings = { mode: 'classic', sourceMain: '//streams/main', destination: '//depot/lifecycle', localDirectory: path.join(root, 'features'), seedLocal: true, excludeUnsubmitted: false };
            const planned = await service.prepareFeatureWorkspace({ name: 'seed-and-pending', settings, folders, perforce });
            const events = [];
            Object.assign(service, { onProgress: event => events.push(event.message) });
            const created = await service.create(planned, perforce);
            Object.assign(service, { onProgress: undefined });
            assert.ok(events.some(message => message.startsWith('Copied and verified:')));
            assert.equal(await filesystem.readFile(path.join(created.scopes[0].local, 'file.txt'), 'utf8'), 'pending edit\n');
            const target = new PerforceService(created.connection);
            assert.equal((await target.runPerforceCommand(['opened'])).length, 1);
            const retirement = new FeatureRetirement(service);
            assert.equal((await retirement.inspect(created)).canDelete, false);
            await target.runPerforceCommand([ 'revert', `${created.root}/...` ]);
            const offline = path.join(created.root, 'offline.txt');
            await filesystem.writeFile(offline, 'untracked');
            assert.ok((await retirement.inspect(created)).offline.includes(offline));
            await filesystem.unlink(offline);
            const clean = await retirement.inspect(created);
            assert.deepEqual(clean.blockers, []);
            await target.runPerforceCommand([ 'edit', path.join(created.scopes[0].local, 'file.txt') ]);
            await filesystem.writeFile(path.join(created.scopes[0].local, 'file.txt'), 'feature-only work\n');
            await target.runPerforceCommand([ 'submit', '-d', 'Unique feature change' ]);
            assert.ok((await retirement.inspect(created)).unintegrated.length);
            await assert.rejects(retirement.retire(created, { deleteBranch: true }), /Explicit confirmation/);
            assert.equal(await filesystem.readFile(path.join(created.scopes[0].local, 'file.txt'), 'utf8'), 'feature-only work\n');
            const retired = await retirement.retire(created, { deleteBranch: true, confirmUnintegrated: true });
            assert.equal(retired.state, 'retired');
            assert.equal(await ignoreFailure(filesystem.stat(created.root), false), false);
            const history = await perforce.runPerforceCommand([ 'filelog', `${created.destination}/...` ]);
            assert.ok(history.length, 'Submitted history survives branch deletion.');
            assert.equal(await filesystem.readFile(path.join(source, 'Project', 'file.txt'), 'utf8'), 'pending edit\n');
        });

        for(const mode of [ 'stream', 'tasks' ])
        {
            await context.test(`${mode}: seed matching files and retire without losing history`, async () =>
            {
                const settings = { mode, destination: `//streams/seed-\${feature}`, localDirectory: path.join(root, 'features'), seedLocal: true };
                const planned = await service.prepareFeatureWorkspace({ name: mode, settings, folders: [{ name: 'Shared', path: path.join(source, 'Shared') }], perforce });
                const events = [];
                Object.assign(service, { onProgress: event => events.push(event.message) });
                const created = await service.create(planned, perforce);
                Object.assign(service, { onProgress: undefined });
                assert.ok(events.some(message => message.startsWith('Copied and verified:')));
                const retirement = new FeatureRetirement(service);
                assert.deepEqual((await retirement.inspect(created)).blockers, []);
                assert.equal((await retirement.retire(created, { deleteBranch: true, confirmUnintegrated: true })).state, 'retired');
                assert.equal((await perforce.runPerforceCommand([ 'files', '//streams/main/Shared/...' ])).length, 1);
            });
        }

        await context.test('copied folder settings preserve JSONC preferences and are opened for edit', async () =>
        {
            const configuredPlan = plans[0];
            const featureConnection = new PerforceService(configuredPlan.connection);
            const settingsDirectory = path.join(configuredPlan.scopes[0].local, '.vscode');
            await filesystem.mkdir(settingsDirectory);
            const settingsFile = path.join(settingsDirectory, 'settings.json');
            const copiedSettings = '{\n  // Preserve project preferences\n  "perforce.client": "source",\n  "lgd.options.perforceClient": "source-override",\n  "editor.tabSize": 3,\n}\n';
            await filesystem.writeFile(settingsFile, copiedSettings);
            await featureConnection.runPerforceCommand([ 'add', '-I', settingsFile ]);
            await featureConnection.runPerforceCommand([ 'submit', '-d', 'Fixture copied folder settings' ]);
            await service.updateFolderConnections(configuredPlan, featureConnection);
            const updatedSettings = await filesystem.readFile(settingsFile, 'utf8');
            assert.ok(updatedSettings.includes('// Preserve project preferences'));
            assert.ok(updatedSettings.includes('"editor.tabSize": 3'));
            assert.ok(updatedSettings.includes(`"perforce.client": "${configuredPlan.client}"`));
            assert.ok(updatedSettings.includes(`"lgd.options.perforceClient": "${configuredPlan.client}"`));
            assert.equal((await featureConnection.runPerforceCommand([ 'opened', settingsFile ]))[0].action, 'edit');
            await featureConnection.runPerforceCommand([ 'revert', settingsFile ]);
        });

        await context.test('resume rejects pending feature work and completes after it is reverted', async () =>
        {
            const recovery = await service.prepareFeatureWorkspace({ name: 'recover-sync', settings: { mode: 'stream', destination: `//streams/\${feature}`, localDirectory: path.join(root, 'features') }, folders: [{ name: 'Project', path: path.join(source, 'Project') }], perforce });
            const runOriginalStage = service.runSetupStep.bind(service);
            service.runSetupStep = async (plan, stage) =>
            {
                if(stage.name.startsWith('sync:'))
                {
                    throw new Error('Simulated connection interruption');
                }

                await runOriginalStage(plan, stage);
            };

            await assert.rejects(service.create(recovery, perforce), /Simulated connection interruption/);

            Object.assign(service, { runSetupStep: runOriginalStage });
            const recoveryP4 = new PerforceService(recovery.connection);
            const extraFile = path.join(recovery.scopes[0].local, 'pending.txt');
            await filesystem.mkdir(recovery.scopes[0].local, { recursive: true });
            await filesystem.writeFile(extraFile, 'preserve this pending feature work');
            await recoveryP4.runPerforceCommand([ 'add', '-I', extraFile ]);

            await assert.rejects(service.resume(recovery), /pending edits/);
            assert.equal(await filesystem.readFile(extraFile, 'utf8'), 'preserve this pending feature work');

            await recoveryP4.runPerforceCommand([ 'revert', extraFile ]);
            await filesystem.unlink(extraFile);

            assert.equal((await service.resume(recovery)).state, 'ready');
            assert.equal(await filesystem.readFile(path.join(source, 'Project', 'file.txt'), 'utf8'), 'pending edit\n');
        });

        console.log(`Integration artifacts: ${root}`);
    }
    finally
    {
        if(previousIgnore === undefined)
        {
            delete process.env.P4IGNORE;
        }
        else
        {
            Object.assign(process.env, { P4IGNORE: previousIgnore });
        }

        child.kill();
    }
});
