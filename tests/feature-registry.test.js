import { ignoreFailure } from '#SRC/Shared/AsyncUtils.js';
import { FeatureWorkspaceService } from '#SRC/Features/FeatureWorkspaceService.js';
import { FeatureTasks } from '#SRC/Features/FeatureTasks.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import * as filesystem from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { withFeatureLock } from '#SRC/Features/FeatureRegistry.js';

/** @import { TestContext } from 'node:test' */

/**
 * @description Creates an isolated registry cleaned up after the test.
 * @param {TestContext} context Test lifecycle.
 * @returns {Promise<string>} Temporary registry directory.
 */
async function registry(context)
{
    const directory = await filesystem.mkdtemp(path.join(os.tmpdir(), 'feature-lock-'));
    context.after(() => filesystem.rm(directory, { recursive: true, force: true }));
    return directory;
}

test('a stopped owner is recovered and the new lock is released', async context =>
{
    const directory = await registry(context);
    const lock = path.join(directory, 'operation.lock');
    await filesystem.writeFile(lock, JSON.stringify({ pid: 12345, started: '2026-09-14T20:30:19.760Z' }));
    context.mock.method(process, 'kill', (pid, signal) =>
    {
        assert.equal(pid, 12345);
        assert.equal(signal, 0);
        throw Object.assign(new Error('No such process'), { code: 'ESRCH' });
    });

    assert.equal(await withFeatureLock(directory, async () =>
    {
        assert.equal(JSON.parse(await filesystem.readFile(lock, 'utf8')).pid, process.pid);
        return 'created';
    }), 'created');
    assert.deepEqual(await filesystem.readdir(directory), []);
});

test('a live owner is identified and its lock is preserved', async context =>
{
    const directory = await registry(context);
    await withFeatureLock(directory, async () =>
    {
        const lock = path.join(directory, 'operation.lock');
        const original = await filesystem.readFile(lock, 'utf8');
        await assert.rejects(withFeatureLock(directory, () => Promise.resolve(assert.fail('must not run'))), new RegExp(`Another feature operation.*process ${process.pid}`));
        assert.equal(await filesystem.readFile(lock, 'utf8'), original);
    });
    assert.deepEqual(await filesystem.readdir(directory), []);
});

test('unverifiable owners never trigger lock removal', async context =>
{
    const directory = await registry(context);
    const lock = path.join(directory, 'operation.lock');
    for(const content of [ '', '{', '{}', '{"pid":0}', '{"pid":-1}', 'null' ])
    {
        await filesystem.writeFile(lock, content);
        await assert.rejects(withFeatureLock(directory, () => Promise.resolve(assert.fail('must not run'))), /Cannot verify the owner/);
        assert.equal(await filesystem.readFile(lock, 'utf8'), content);
    }

    const content = JSON.stringify({ pid: process.pid });
    await filesystem.writeFile(lock, content);
    context.mock.method(process, 'kill', () =>
    {
        throw Object.assign(new Error('Access denied'), { code: 'EPERM' });
    });
    await assert.rejects(withFeatureLock(directory, () => Promise.resolve(assert.fail('must not run'))), /Cannot verify whether.*Access denied/);
    assert.equal(await filesystem.readFile(lock, 'utf8'), content);
});

test('competing recovery preserves the lock and reports that recovery is busy', async context =>
{
    const directory = await registry(context);
    const lock = path.join(directory, 'operation.lock');
    await filesystem.writeFile(lock, '{"pid":12345}');
    await filesystem.writeFile(`${lock}.recovery`, '{"pid":23456}');
    await assert.rejects(withFeatureLock(directory, () => Promise.resolve(assert.fail('must not run'))), /recovery is already in progress/);
    assert.equal(await filesystem.readFile(lock, 'utf8'), '{"pid":12345}');
    assert.equal(await filesystem.readFile(`${lock}.recovery`, 'utf8'), '{"pid":23456}');
});

test('failed operations release their lock for another attempt', async context =>
{
    const directory = await registry(context);
    await assert.rejects(withFeatureLock(directory, () => Promise.reject(new Error('creation failed'))), /creation failed/);
    assert.equal(await withFeatureLock(directory, () => Promise.resolve('retried')), 'retried');
    assert.deepEqual(await filesystem.readdir(directory), []);
});

test('retry after a lock failure starts the original plan without a saved record', async context =>
{
    const directory = await registry(context);
    const service = new FeatureWorkspaceService(directory);
    const plan = { identifier: 'test', state: 'planned', steps: [], sourceClient: 'source-client', sourceRoot: 'C:/source', connection: {} };
    service.createUnlocked = async (current, source) =>
    {
        assert.equal(current.identifier, plan.identifier);
        assert.equal(source.getConnection().client, 'source-client');
        assert.ok(await filesystem.stat(path.join(directory, 'operation.lock')));
        return { ...current, state: 'ready' };
    };

    assert.equal((await service.retry(plan)).state, 'ready');
    assert.deepEqual(await filesystem.readdir(directory), []);
});

test('retry reads newer saved progress and never recreates a ready workspace', async context =>
{
    const directory = await registry(context);
    const service = new FeatureWorkspaceService(directory);
    const plan = { identifier: 'test', state: 'planned', steps: [] };
    const saved = { ...plan, state: 'ready', steps: [ 'create-client', 'write-workspace' ], workspaceFile: 'C:/test.code-workspace' };
    await filesystem.writeFile(path.join(directory, 'test.json'), JSON.stringify(saved));
    service.createUnlocked = () => Promise.resolve(assert.fail('must not recreate'));
    service.resumeUnlocked = () => Promise.resolve(assert.fail('must not resync'));
    assert.deepEqual(await service.retry(plan), saved);
});

test('retry uses guarded recovery after client creation and preserves failures', async context =>
{
    const directory = await registry(context);
    const service = new FeatureWorkspaceService(directory);
    const plan = { identifier: 'test', state: 'failed', failedStage: 'sync:files', steps: ['create-client'] };
    await filesystem.writeFile(path.join(directory, 'test.json'), JSON.stringify(plan));
    service.createUnlocked = () => Promise.resolve(assert.fail('must not recreate'));
    service.resumeUnlocked = current =>
    {
        assert.deepEqual(current.steps, ['create-client']);
        return Promise.reject(new Error('Pending edits must be preserved'));
    };

    await assert.rejects(service.retry(plan), /Pending edits must be preserved/);
    const saved = JSON.parse(await filesystem.readFile(path.join(directory, 'test.json'), 'utf8'));
    assert.equal(saved.failedStage, 'sync:files');
    assert.equal(saved.state, 'failed');
    assert.match(saved.error, /Pending edits/);
    assert.equal(await ignoreFailure(filesystem.stat(path.join(directory, 'operation.lock')), undefined), undefined);
});

test('retry after a setup task failure uses saved task progress and clears failure state', async context =>
{
    const directory = await registry(context);
    const service = new FeatureWorkspaceService(directory);
    const plan = { identifier: 'test', state: 'failed', failedStage: 'setup-task:1', error: 'task failed', steps: [ 'create-client', 'write-workspace', 'setup-task:0' ] };
    await filesystem.writeFile(path.join(directory, 'test.json'), JSON.stringify(plan));
    context.mock.method(FeatureTasks, 'run', current =>
    {
        assert.ok(current.steps.includes('setup-task:0'));
        current.steps.push('setup-task:1');

        return Promise.resolve();
    });
    service.resumeUnlocked = () => Promise.resolve(assert.fail('must not resync'));
    const result = await service.retry(plan);
    assert.equal(result.state, 'ready');
    assert.equal(result.error, undefined);
    assert.equal(result.failedStage, undefined);
    assert.ok(result.steps.includes('setup-task:1'));
});
