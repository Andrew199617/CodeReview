import { FeatureWorkspaceService } from '#SRC/Features/FeatureWorkspaceService.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import * as filesystem from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { PerforceService, serializePerforceForm } from '#SRC/Shared/PerforceService.js';

/** @description Shared feature workspace service used by these tests. */
const workspaceService = new FeatureWorkspaceService('unused-test-storage');

test('feature naming skips streams, file history, pending files and occupied local directories', async context =>
{
    const base = await filesystem.mkdtemp(path.join(os.tmpdir(), 'feature-names-'));
    context.after(() => filesystem.rm(base, { recursive: true, force: true }));
    await filesystem.mkdir(path.join(base, 'fix-lighting-4'));
    const perforce = {
        runPerforceCommand(args)
        {
            if(args[0] === 'streams' && args.at(-1) === 'Stream=//LGD/Imagine-Features/fix-lighting')
            {
                return Promise.resolve([{ Stream: '//LGD/Imagine-Features/fix-lighting' }]);
            }

            if(args[0] === 'files' && args.at(-1).endsWith('/fix-lighting-2/...'))
            {
                return Promise.resolve([{ action: 'delete' }]);
            }

            if(args[0] === 'opened' && args.at(-1).endsWith('/fix-lighting-3/...'))
            {
                return Promise.resolve([{ action: 'add', depotFile: '//LGD/Imagine-Features/fix-lighting-3/file.txt' }]);
            }

            return Promise.resolve([]);
        }
    };
    const result = await workspaceService.findAvailableFeature({
        name: 'fix-lighting', destination: '//LGD/Imagine-Features/fix-lighting', mode: 'stream', base
    }, perforce);
    assert.deepEqual(result, { name: 'fix-lighting-5', destination: '//LGD/Imagine-Features/fix-lighting-5' });
});

test('feature availability starts independent server checks together', async context =>
{
    const base = await filesystem.mkdtemp(path.join(os.tmpdir(), 'feature-parallel-'));
    context.after(() => filesystem.rm(base, { recursive: true, force: true }));
    const started = [];
    let release;
    const pending = new Promise(resolve =>
    {
        release = resolve;
    });
    const perforce = {
        async runPerforceCommand(args)
        {
            started.push(args[0]);
            await pending;
            return [];
        }
    };
    const result = workspaceService.findAvailableFeature({
        name: 'fix', destination: '//LGD/Imagine-Features/fix', mode: 'stream', base
    }, perforce);
    try
    {
        assert.deepEqual(started, [ 'streams', 'files', 'opened' ]);
    }
    finally
    {
        release();
        await result;
    }
});

test('client names only gain a suffix when already occupied and lookup errors propagate', async () =>
{
    const checked = [];
    const perforce = {
        runPerforceCommand(args)
        {
            assert.deepEqual(args.slice(0, 2), [ 'clients', '-e' ]);
            checked.push(args[2]);
            if(args[2] === 'Imagine-fix-lighting*')
            {
                return Promise.resolve([ { client: 'Imagine-fix-lighting' }, { client: 'Imagine-fix-lighting-2' }, { client: 'Imagine-fix-lighting-other' } ]);
            }

            return Promise.resolve([]);
        }
    };
    assert.equal(await workspaceService.findAvailableClient('Imagine-fix-lighting', perforce), 'Imagine-fix-lighting-3');
    assert.deepEqual(checked, ['Imagine-fix-lighting*']);
    assert.equal(await workspaceService.findAvailableClient('CodeReview-fix-lighting', perforce), 'CodeReview-fix-lighting');
    const unavailable = { runPerforceCommand()
    {
        return Promise.reject(new Error('Connection unavailable'));
    } };
    await assert.rejects(workspaceService.findAvailableClient('Imagine-fix-lighting', unavailable), /Connection unavailable/);
});

test('prepared stream plans use readable clients and consistent numbered feature paths', async context =>
{
    const base = await filesystem.mkdtemp(path.join(os.tmpdir(), 'feature-plan-'));
    context.after(() => filesystem.rm(base, { recursive: true, force: true }));
    const sourceRoot = path.join(base, 'source');
    let occupied = false;
    const perforce = {
        getConnection() { return { port: 'fixture:1666', user: 'Andrew' }; },
        runPerforceCommand(args)
        {
            switch(args[0])
            {
                case 'info': return Promise.resolve([{ userName: 'Andrew', serverAddress: 'fixture:1666' }]);
                case 'client': return Promise.resolve([{ Client: 'source', Access: 'today', Root: sourceRoot, Stream: '//LGD/Imagine/Dev', View0: '//LGD/Imagine/Dev/... //source/...' }]);
                case 'stream': return Promise.resolve([{ Stream: '//LGD/Imagine/Dev', Type: 'mainline' }]);
                case 'depots': return Promise.resolve([{ name: 'LGD', type: 'stream', depth: '2' }]);
                case 'changes':
                    if(args.at(-1) === '//LGD/Imagine/Dev/...')
                    {
                        return Promise.resolve([{ change: '260' }]);
                    }

                    return Promise.resolve([{ change: '252' }]);
                case 'streams':
                    if(occupied && args.at(-1).endsWith('/fix-lighting'))
                    {
                        return Promise.resolve([{ Stream: '//LGD/Imagine-Features/fix-lighting' }]);
                    }

                    return Promise.resolve([]);
                case 'opened': return Promise.resolve([{ action: 'edit', change: 'default', stream: '//LGD/Imagine/Dev', user: 'Andrew' }]);
                case 'files':
                case 'clients':
                case 'set': return Promise.resolve([]);
                default: return Promise.reject(new Error(`Unexpected command: ${args[0]}`));
            }
        }
    };
    const input = {
        name: 'fix-lighting', perforce,
        settings: { mode: 'stream', destination: `//LGD/Imagine-Features/\${feature}`, localDirectory: path.join(base, 'features') },
        folders: [{ name: 'Imagine', path: path.join(sourceRoot, 'SideProjects', 'Imagine') }]
    };
    const initial = await workspaceService.prepareFeatureWorkspace(input);
    assert.equal(initial.inheritParentPaths, true);
    assert.equal(initial.baseline, 260);
    assert.equal(initial.name, 'fix-lighting');
    assert.equal(initial.client, 'Imagine-fix-lighting');
    const legacy = await workspaceService.prepareFeatureWorkspace({
        ...input, settings: { ...input.settings, destination: `//LGD/Imagine-Features/Dev-\${feature}` }
    });
    assert.equal(legacy.destination, '//LGD/Imagine-Features/fix-lighting');
    const values = { name: 'better-lighting', destination: initial.destination, client: initial.client, root: initial.root, profile: 'C++' };
    initial.profileOptions = [ 'Default', 'C++' ];
    await assert.rejects(workspaceService.reviseFeatureWorkspace(initial, { ...values, profile: 'Typo' }, perforce), /existing VS Code profile/);
    const revised = await workspaceService.reviseFeatureWorkspace(initial, values, perforce);
    assert.equal(revised.destination, '//LGD/Imagine-Features/better-lighting');
    assert.equal(revised.client, 'Imagine-better-lighting');
    assert.equal(revised.connection.client, revised.client);
    assert.equal(revised.connection.cwd, revised.root);
    assert.equal(revised.scopes[0].local, path.join(revised.root, 'SideProjects', 'Imagine'));
    assert.equal(revised.scopes[0].target, `${revised.destination}/SideProjects/Imagine`);
    assert.equal(revised.baseline, initial.baseline);
    assert.equal(revised.profile, 'C++');
    await assert.rejects(workspaceService.reviseFeatureWorkspace(initial, { ...values, root: sourceRoot }, perforce), /outside the source/);
    await assert.rejects(workspaceService.reviseFeatureWorkspace(initial, { ...values, destination: '//LGD/Imagine/Dev' }, perforce), /overlap/);
    await assert.rejects(workspaceService.reviseFeatureWorkspace(initial, { ...values, client: 'bad/client' }, perforce), /Client names/);
    occupied = true;
    const numbered = await workspaceService.prepareFeatureWorkspace(input);
    assert.equal(numbered.name, 'fix-lighting-2');
    assert.equal(numbered.client, 'Imagine-fix-lighting-2');
    assert.equal(numbered.connection.client, numbered.client);
    assert.equal(numbered.destination, '//LGD/Imagine-Features/fix-lighting-2');
    assert.equal(numbered.root, path.join(base, 'features', numbered.name));
    assert.equal(numbered.scopes[0].target, `${numbered.destination}/SideProjects/Imagine`);
    assert.equal(numbered.parent, '//LGD/Imagine/Dev');
});

test('pending work checks distinguish destination files and stream edits from unrelated stream edits', () =>
{
    const destination = '//LGD/Imagine-Features/test';
    assert.equal(workspaceService.hasOpenedDestination([{ stream: '//LGD/Imagine/Dev', action: 'edit' }], destination), false);
    assert.equal(workspaceService.hasOpenedDestination([{ stream: destination, action: 'edit' }], destination), true);
    assert.equal(workspaceService.hasOpenedDestination([{ depotFile: `${destination}/file.txt`, action: 'add' }], destination), true);
    assert.equal(workspaceService.hasOpenedDestination([{ depotFile: `${destination}-2/file.txt`, action: 'add' }], destination), false);
});

test('feature names cannot escape local or depot destinations', () =>
{
    for(const name of [ '../main', 'a/b', 'a\\b', 'main@42', 'main#1', 'nul', 'COM1', '', '-flag', 'x\nRoot: elsewhere' ])
    {
        assert.throws(() => workspaceService.validateFeatureName(name), /Use 1–48/, JSON.stringify(name));
    }

    assert.equal(workspaceService.validateFeatureName('fix-editor_42'), 'fix-editor_42');
});

test('depot directories reject revision and mapping injection', () =>
{
    for(const directory of [ '//depot/a@42', '//depot/a#1', '//depot/../main', '//depot/a/*', '//depot/a\nView:', 'relative' ])
    {
        assert.throws(() => workspaceService.validateDepotDirectory(directory), /absolute depot directory/, JSON.stringify(directory));
    }

    assert.equal(workspaceService.validateDepotDirectory('//depot/features/...'), '//depot/features');
});

test('classic source mapping selects the project and rejects sibling path prefixes', () =>
{
    const result = workspaceService.resolveSourceMapping({ client: { Client: 'main', View0: '//depot/... //main/...' }, relative: 'SideProjects/Imagine', folder: { name: 'Imagine' } });
    assert.equal(result.source, '//depot/SideProjects/Imagine');
    const root = workspaceService.resolveSourceMapping({ client: { Client: 'main', View0: '//depot/... //main/...' }, relative: '', folder: { name: 'Root' } });
    assert.equal(root.source, '//depot');
    assert.throws(() => workspaceService.resolveSourceMapping({ client: { Client: 'main', View0: '//depot/project/... //main/project/...' }, relative: 'project-other', folder: { name: 'Other' } }), /split, overlaid, excluded, or remapped/);
});

test('excluded and overlaid mappings and unmapped parent folders are rejected', () =>
{
    for(const extra of [ '-//depot/project/private/... //main/project/private/...', '+//other/project/... //main/project/...' ])
    {
        assert.throws(() => workspaceService.resolveSourceMapping({ client: { Client: 'main', View0: '//depot/... //main/...', View1: extra }, relative: 'project', folder: { name: 'Project' } }), /split, overlaid, excluded, or remapped/, extra);
    }

    assert.throws(() => workspaceService.resolveSourceMapping({ client: { Client: 'main', View0: '//depot/project/... //main/project/...' }, relative: '', folder: { name: 'Parent' } }), /unmapped parent/);
});

test('form values cannot introduce additional fields', () =>
{
    assert.throws(() => serializePerforceForm({ Description: 'safe\nRoot: unsafe' }), /Invalid control character/);
    assert.throws(() => serializePerforceForm({ View: ['safe\nunsafe'] }), /Invalid control character/);
    assert.equal(serializePerforceForm({ Description: 'safe', View: ['//depot/... //main/...'] }), 'Description: safe\nView:\n\t//depot/... //main/...\n');
});

test('legacy scoped sparse validation rejects scope expansion and a moving baseline', () =>
{
    const service = new PerforceService();
    const plan = { mode: 'stream', baseline: 42, scopes: [{ source: '//streams/main/Project', target: '//streams/feature/Project', streamPath: 'Project/...' }] };
    const stream = { View0: '//streams/main/Project/... Project/...', View1: '+//streams/feature/Project/... Project/...', ChangeView0: '//streams/main/Project/...@42' };
    service.validateStream(plan, stream);
    assert.throws(() => service.validateStream(plan, { ...stream, View2: '//other/libs/... libs/...' }), /unselected or remapped path/);
    assert.throws(() => service.validateStream(plan, { ...stream, ChangeView0: '//streams/main/Project/...@43' }), /reviewed sparse baseline/);
});

test('sparse creation follows the parent view rather than editor folders', async () =>
{
    const service = new PerforceService();
    let specification;
    service.runPerforceCommand = (args, options) =>
    {
        assert.deepEqual(args, [ 'stream', '-i' ]);
        specification = options.input;
        return Promise.resolve([]);
    };

    const plan = { mode: 'stream', inheritParentPaths: true, baseline: 42, destination: '//streams/feature', parent: '//streams/main',
        name: 'feature', identifier: 'fixture', sourceMain: '//streams/main', connection: { user: 'tester' },
        scopes: [{ source: '//streams/main/Project', target: '//streams/feature/Project', streamPath: 'Project/...' }] };
    await service.createFeatureStream(plan);
    assert.ok(specification.includes('Paths:\n\tshare ... @42\n'));
    assert.ok(specification.includes('ParentView: inherit\n'));
    assert.ok(!specification.includes('share Project/...'));
    const stream = { Stream: plan.destination, Parent: plan.parent, Type: 'sparsedev', ParentView: 'inherit', Paths0: 'share ... @42',
        View0: '//streams/main/Project/... Project/...', View1: '+//streams/feature/Project/... Project/...',
        View2: '//streams/main/C_Sharp/.editorconfig C_Sharp/.editorconfig',
        View3: '+//streams/feature/C_Sharp/.editorconfig C_Sharp/.editorconfig', ChangeView0: '//streams/main/...@42' };
    service.validateStream(plan, stream);
    assert.throws(() => service.validateStream(plan, { ...stream, Parent: '//streams/other' }), /reviewed parent/);
    assert.throws(() => service.validateStream(plan, { ...stream, Paths0: 'share Project/... @42' }), /reviewed parent/);
    assert.throws(() => service.validateStream(plan, { ...stream, ChangeView0: '//streams/main/...@43' }), /reviewed sparse baseline/);
});

test('inherited sparse sync covers shared dependencies outside editor folders', async () =>
{
    const service = new FeatureWorkspaceService('unused-test-storage');
    service.runSetupStep = (plan, stage) => Promise.resolve(stage.run());
    const calls = [];
    const perforce = { runPerforceCommand(args)
    {
        calls.push(args);
        return Promise.resolve([]);
    } };
    const plan = { mode: 'stream', inheritParentPaths: true, root: path.resolve('feature'), parent: '//streams/main', destination: '//streams/feature',
        scopes: [{ local: path.resolve('feature/Project'), target: '//streams/feature/Project' }] };
    await service.syncAndVerify(plan, perforce);
    assert.deepEqual(calls[0], [ 'sync', `${plan.root}/...` ]);
    assert.equal(calls.filter(args => args[0] === 'sync').length, 1);
});

