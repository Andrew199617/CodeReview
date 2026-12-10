import { ignoreFailure } from '#SRC/Shared/AsyncUtils.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import * as filesystem from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { FeatureFiles } from '#SRC/Features/FeatureFiles.js';
import { FeatureRetirement } from '#SRC/Features/FeatureRetirement.js';
import { FeatureWorkspaceService } from '#SRC/Features/FeatureWorkspaceService.js';
import { withFeatureLock, migrateFeatureRecords } from '#SRC/Features/FeatureRegistry.js';
import { FeatureTasks } from '#SRC/Features/FeatureTasks.js';
import { PerforceService } from '#SRC/Shared/PerforceService.js';

test('bulk Perforce files stay on stdin and empty lists cannot broaden a sync', async () =>
{
    const perforce = new PerforceService();
    let execution;
    perforce.run = (command, args, options) =>
    {
        execution = { command, args, options };
        return Promise.resolve('{"depotFile":"//depot/feature/file.txt"}\n');
    };

    const files = [ '//depot/feature/file.txt#1', '//depot/feature/with space.txt#2' ];
    const records = await perforce.runPerforceCommand([ 'fstat', '-Ol' ], { fileList: files });
    assert.equal(records.length, 1);
    assert.equal(execution.options.input, `${files.join('\n')}\n`);
    assert.ok(execution.args.includes('-Mj'));
    assert.ok(execution.args.includes('-x'));
    assert.ok(!execution.args.includes(files[0]));
    await assert.rejects(perforce.runPerforceCommand([ 'sync', '-k' ], { fileList: [] }), /nonempty list/);
    await assert.rejects(perforce.runPerforceCommand([ 'sync', '-k' ], { fileList: ['//depot/file\n//other/...'] }), /single-line/);
});

/**
 * @description Creates an isolated local file fixture without accessing any Perforce server.
 * @returns {Promise<object>} Paths and feature record.
 */
async function fixture()
{
    const base = path.resolve('artifacts/tests');
    await filesystem.mkdir(base, { recursive: true });
    const directory = await filesystem.mkdtemp(path.join(base, 'lifecycle-'));
    const source = path.join(directory, 'source');
    const root = path.join(directory, 'feature');
    await filesystem.mkdir(source);
    await filesystem.mkdir(root);
    return { directory, source, root, plan: { identifier: 'abcd', name: 'feature', root, sourceRoot: source,
        sourceMain: '//depot/main', destination: '//depot/feature', client: 'feature', connection: { user: 'tester' },
        mode: 'classic', state: 'ready', lineEnd: 'win', steps: ['create-client'],
        scopes: [{ name: 'project', path: source, local: root, source: '//depot/main', target: '//depot/feature' }] } };
}

test('local seeding verifies content and flushes only matching copies with destination line endings', async () =>
{
    const { source, root, plan } = await fixture();
    await filesystem.writeFile(path.join(source, 'match.txt'), 'submitted\n');
    await filesystem.writeFile(path.join(source, 'changed.txt'), 'pending source edit\n');
    const calls = [];
    const digest = createHash('md5')
        .update('submitted\n')
        .digest('hex');
    const perforce = { findIgnoredFiles()
    {
        return Promise.resolve(new Set());
    }, runPerforceCommand(args, options = {})
    {
        calls.push({ args, files: options.fileList });
        if(args[0] === 'fstat')
        {
            return Promise.resolve(options.fileList.map(file => ({ depotFile: file.split('#')[0], digest, headType: 'text' })));
        }

        if(args[1] === '-n')
        {
            return Promise.resolve([ 'match.txt', 'changed.txt' ].map(name => ({ depotFile: `//depot/feature/${name}`, clientFile: path.join(root, name), rev: '1', action: 'added' })));
        }

        return Promise.resolve([]);
    } };

    const progress = [];
    await FeatureFiles.seed(plan, perforce, message => progress.push(message));
    assert.ok(progress[0].startsWith('Scanning submitted files'));
    assert.ok(progress.at(-1).includes('1 reused; 0 missing locally, 1 different'));
    assert.equal(await filesystem.readFile(path.join(root, 'match.txt'), 'utf8'), 'submitted\r\n');
    assert.equal(await ignoreFailure(filesystem.stat(path.join(root, 'changed.txt')), false), false);
    assert.deepEqual(calls.filter(call => call.args[1] === '-k'), [{ args: [ 'sync', '-k' ], files: ['//depot/feature/match.txt#1'] }]);
    assert.equal(await filesystem.readFile(path.join(source, 'changed.txt'), 'utf8'), 'pending source edit\n');
});

test('retirement blocks opened files, offline changes and shelves without issuing mutations', async () =>
{
    const { root, plan } = await fixture();
    await filesystem.writeFile(path.join(root, 'unsaved.txt'), 'keep me');
    const calls = [];
    const perforce = { findIgnoredFiles()
    {
        return Promise.resolve(new Set());
    }, runPerforceCommand(args)
    {
        calls.push(args);
        if(args[0] === 'client')
        {
            return Promise.resolve([{ Access: '1', Owner: 'tester', Root: root, Description: 'CodeReview abcd', View0: '"//depot/feature/..." "//feature/..."' }]);
        }

        if(args[0] === 'opened')
        {
            return Promise.resolve([{ depotFile: '//depot/feature/file.txt' }]);
        }

        if(args[0] === 'changes')
        {
            return Promise.resolve([{ change: '9' }]);
        }

        if(args[0] === 'diff')
        {
            return Promise.resolve([{ clientFile: path.join(root, 'file.txt') }]);
        }

        return Promise.resolve([]);
    } };

    const retirement = new FeatureRetirement(new FeatureWorkspaceService('unused'));
    const result = await retirement.inspect(plan, perforce);
    assert.equal(result.canDelete, false);
    assert.ok(result.blockers.some(message => message.includes('checked-out')));
    assert.ok(result.blockers.some(message => message.includes('shelved')));
    assert.ok(result.blockers.some(message => message.includes('.p4ignore')));
    assert.ok(calls.every(args => ![ 'delete', 'submit', 'sync' ].includes(args[0])));
    assert.equal(await filesystem.readFile(path.join(root, 'unsaved.txt'), 'utf8'), 'keep me');
});

test('forced retirement skips local workspace file checks but keeps server checks', async () =>
{
    const { root, plan } = await fixture();
    await filesystem.writeFile(path.join(root, 'unsaved.txt'), 'remove me');
    let ignoredChecks = 0;
    const calls = [];
    const perforce = { findIgnoredFiles()
    {
        ignoredChecks++;

        return Promise.resolve(new Set());
    }, runPerforceCommand(args)
    {
        calls.push(args);
        if(args[0] === 'client')
        {
            return Promise.resolve([{ Access: '1', Owner: 'tester', Root: root, Description: 'CodeReview abcd', View0: '"//depot/feature/..." "//feature/..."' }]);
        }

        return Promise.resolve([]);
    } };

    const retirement = new FeatureRetirement(new FeatureWorkspaceService('unused'));
    const result = await retirement.inspect(plan, perforce, { checkWorkspaceFiles: false });
    assert.equal(result.canDelete, true);
    assert.deepEqual(result.workspaceBlockers, []);
    assert.equal(ignoredChecks, 0);
    assert.equal(calls.some(args => args[0] === 'diff'), false);
    assert.equal(await filesystem.readFile(path.join(root, 'unsaved.txt'), 'utf8'), 'remove me');
});

test('changed generated files block deletion while exact generated files are recognized', async () =>
{
    const { root, plan } = await fixture();
    const file = path.join(root, 'feature.code-workspace');
    await filesystem.writeFile(file, '{}');
    plan.generatedFiles = { 'feature.code-workspace': createHash('sha256')
        .update('{}')
        .digest('hex') };
    const retirement = new FeatureRetirement(new FeatureWorkspaceService('unused'));
    assert.equal((await retirement.generatedFiles(plan)).size, 1);
    await filesystem.writeFile(file, '{"userEdit":true}');
    assert.equal((await retirement.generatedFiles(plan)).size, 0);
});

test('shared registry lock prevents simultaneous editor and CLI mutations and releases on failure', async () =>
{
    const { directory } = await fixture();
    await withFeatureLock(directory, async () =>
    {
        await assert.rejects(withFeatureLock(directory, () => Promise.resolve(assert.fail('must not run'))), /Another feature operation/);
    });

    await assert.rejects(withFeatureLock(directory, () => Promise.reject(new Error('fixture failure'))), /fixture failure/);
    assert.equal(await withFeatureLock(directory, () => Promise.resolve('available')), 'available');
});

test('setup runs in the feature, reports failures and retries only unfinished commands', async () =>
{
    const { directory, root, source, plan } = await fixture();
    plan.setupTasks = [
        { folder: 'project', command: 'node -e "require(\'fs\').appendFileSync(\'setup.txt\', process.env.P4CLIENT)"' },
        { folder: 'project', command: 'node -e "process.exit(7)"' }
    ];
    const service = new FeatureWorkspaceService(path.join(directory, 'registry'));
    await assert.rejects(FeatureTasks.run(plan, service), /exit code 7/);
    assert.ok(plan.steps.includes('setup-task:0'));
    assert.ok(!plan.steps.includes('setup-task:1'));
    assert.equal(await filesystem.readFile(path.join(root, 'setup.txt'), 'utf8'), 'feature');
    assert.equal(await ignoreFailure(filesystem.stat(path.join(source, 'setup.txt')), false), false);
    plan.setupTasks[1].command = 'node -e "require(\'fs\').writeFileSync(\'finished.txt\', \'done\')"';
    await FeatureTasks.run(plan, service);
    assert.equal(await filesystem.readFile(path.join(root, 'setup.txt'), 'utf8'), 'feature');
    assert.equal(await filesystem.readFile(path.join(root, 'finished.txt'), 'utf8'), 'done');
});

test('failed features without a client still block untracked local work', async () =>
{
    const { root, plan } = await fixture();
    plan.state = 'failed';
    plan.steps = ['reserve-directory'];
    const file = path.join(root, 'keep.txt');
    await filesystem.writeFile(file, 'local work');
    const perforce = { findIgnoredFiles()
    {
        return Promise.resolve(new Set());
    }, runPerforceCommand()
    {
        return Promise.resolve([]);
    } };

    const retirement = new FeatureRetirement(new FeatureWorkspaceService('unused'));
    const inspection = await retirement.inspect(plan, perforce);
    assert.equal(inspection.clientExists, false);
    assert.equal(inspection.canDelete, false);
    assert.deepEqual(inspection.offline, [file]);
    plan.steps = [];
    await assert.rejects(retirement.inspect(plan, perforce), /not reserved/);
});

test('retired registry and Codex requests are removed without reimporting old profiles', async () =>
{
    const { directory, plan } = await fixture();
    const storage = path.join(directory, 'registry');
    const legacy = path.join(directory, 'legacy');
    const service = new FeatureWorkspaceService(storage);
    await service.save(plan);
    await filesystem.mkdir(legacy);
    await filesystem.copyFile(path.join(storage, 'abcd.json'), path.join(legacy, 'abcd.json'));
    const request = path.join(storage, 'abcd.codex-request.json');
    await filesystem.writeFile(request, '{"prompt":"saved prompt"}');
    await new FeatureRetirement(service).forget(plan);
    await migrateFeatureRecords(legacy, storage);
    assert.deepEqual(await service.listFeatureWorkspaces(), []);
    assert.equal(await ignoreFailure(filesystem.stat(request), false), false);
});
