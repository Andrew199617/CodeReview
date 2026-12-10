import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import * as filesystem from 'node:fs/promises';
import * as vscode from 'vscode';
import { FeaturePromptRunner } from '#SRC/Features/FeaturePromptRunner.js';

/** @import { TestContext } from 'node:test' */

/**
 * @description Creates a saved feature and a fake provider without a CLI or provider SDK.
 * @param {TestContext} context Test lifecycle.
 * @returns {Promise<object>} Isolated runner, provider, registry and captured progress.
 */
async function createPromptFixture(context)
{
    const base = path.resolve('artifacts/tests');
    await filesystem.mkdir(base, { recursive: true });
    const directory = await filesystem.mkdtemp(path.join(base, 'feature-prompt-runner-'));
    const root = path.join(directory, 'workspace');
    const scope = path.join(root, 'project');
    const storage = path.join(directory, 'registry');
    await filesystem.mkdir(scope, { recursive: true });
    await filesystem.mkdir(storage);
    const recordPath = path.join(storage, 'feature.json');
    const lockPath = path.join(storage, 'operation.lock');
    const plan = {
        identifier: 'feature', name: 'Provider-independent feature', root, state: 'ready',
        workspaceFile: path.join(root, 'feature.code-workspace'), scopes: [{ local: scope }],
        fakePrompt: 'Implement the attached design', fakeAttachments: [{ name: 'design.txt', content: 'Example design' }]
    };

    const service = {
        storage,

        /** @returns {Promise<object[]>} Fresh provider records from the isolated registry. */
        async listFeatureWorkspaces()
        {
            return [JSON.parse(await filesystem.readFile(recordPath, 'utf8'))];
        },

        /**
         * @description Persists a provider record for later runner invocations.
         * @param {object} record Feature record with provider-owned fields.
         * @returns {Promise<void>} Record saved.
         */
        async save(record)
        {
            const content = JSON.stringify(record, null, 2).replaceAll('\n', '\r\n');
            await filesystem.writeFile(recordPath, `${content}\r\n`);
        }
    };

    await service.save(plan);

    const originalTrusted = vscode.workspace.isTrusted;
    const originalWorkspace = vscode.workspace.workspaceFile;
    vscode.workspace.isTrusted = true;
    vscode.workspace.workspaceFile = { scheme: 'file', fsPath: plan.workspaceFile };
    context.after(() =>
    {
        vscode.workspace.isTrusted = originalTrusted;
        vscode.workspace.workspaceFile = originalWorkspace;
    });

    const launches = [];
    const progressPlans = [];
    const failures = [];
    const progress = { finish: error => failures.push(error) };
    const adapter = {
        name: 'Fake Provider',

        /**
         * @description Reads the fake provider's prompt and launch state.
         * @param {object} record Saved feature record.
         * @returns {object} Provider-independent prompt state.
         */
        getPrompt(record)
        {
            return { text: record.fakePrompt, startedAt: record.fakeStartedAt };
        },

        /**
         * @description Records progress creation without an editor view.
         * @param {object} record Saved feature record.
         * @returns {object} Captured progress receiver.
         */
        createProgress(record)
        {
            progressPlans.push(record.identifier);
            return progress;
        },

        /**
         * @description Captures a provider launch and saves its marker while the registry is locked.
         * @param {object} record Saved feature record, including attachments.
         * @param {object} launchContext Validated working directory and progress.
         * @returns {Promise<void>} Fake startup recorded.
         */
        async start(record, launchContext)
        {
            const owner = JSON.parse(await filesystem.readFile(lockPath, 'utf8'));
            assert.equal(owner.pid, process.pid);
            launches.push({ plan: structuredClone(record), context: launchContext });
            record.fakeStartedAt = new Date().toISOString();
            await service.save(record);
        }
    };

    const runner = new FeaturePromptRunner(service, adapter);
    return { runner, adapter, service, plan, scope, lockPath, launches, progressPlans, failures, progress };
}

test('a fake provider starts only in its trusted ready workspace, once automatically and again on explicit retry', async context =>
{
    const fixture = await createPromptFixture(context);
    const { runner, adapter, service, plan, launches, progressPlans } = fixture;
    vscode.workspace.isTrusted = false;
    await runner.start();
    vscode.workspace.isTrusted = true;
    vscode.workspace.workspaceFile = { scheme: 'untitled', fsPath: plan.workspaceFile };
    await runner.start();
    vscode.workspace.workspaceFile = { scheme: 'file', fsPath: path.join(plan.root, 'other.code-workspace') };
    await runner.start();
    vscode.workspace.workspaceFile.fsPath = plan.workspaceFile;
    plan.state = 'failed';
    await service.save(plan);
    await runner.start();
    assert.equal(launches.length, 0);
    assert.equal(progressPlans.length, 0);

    plan.state = 'ready';
    await service.save(plan);
    await runner.start();
    assert.equal(launches.length, 1);
    assert.equal(launches[0].context.cwd, fixture.scope);
    assert.equal(launches[0].context.progress, fixture.progress);
    assert.equal(launches[0].plan.fakePrompt, plan.fakePrompt);
    assert.deepEqual(launches[0].plan.fakeAttachments, plan.fakeAttachments);
    assert.equal(launches[0].plan.codexPrompt, undefined);
    assert.ok((await service.listFeatureWorkspaces())[0].fakeStartedAt);

    const reopened = new FeaturePromptRunner(service, adapter);
    await reopened.start();
    assert.equal(launches.length, 1);
    assert.equal(progressPlans.length, 1);
    const suppliedProgress = { finish: error => assert.fail(error) };
    await reopened.start(true, suppliedProgress);
    assert.equal(launches.length, 2);
    assert.equal(launches[1].context.progress, suppliedProgress);
    assert.equal(progressPlans.length, 1);
    await assert.rejects(filesystem.access(fixture.lockPath), { code: 'ENOENT' });
});

test('empty prompts stay pending and explicit retry identifies the selected provider', async context =>
{
    const { runner, service, plan, launches, progressPlans } = await createPromptFixture(context);
    plan.fakePrompt = ' \r\n ';
    await service.save(plan);
    await runner.start();
    await assert.rejects(runner.start(true), { message: 'Open a completed feature workspace with a saved Fake Provider prompt first.' });
    assert.equal(launches.length, 0);
    assert.equal(progressPlans.length, 0);
});

test('multiple scopes use the feature root and an escaping single scope never reaches the provider', async context =>
{
    const { runner, service, plan, scope, lockPath, launches, failures } = await createPromptFixture(context);
    plan.scopes = [ { local: scope }, { local: path.join(plan.root, 'other') } ];
    await service.save(plan);
    await runner.start();
    assert.equal(launches[0].context.cwd, plan.root);

    plan.scopes = [{ local: path.resolve(plan.root, '..', 'outside') }];
    await service.save(plan);
    await assert.rejects(runner.start(true), /File escapes its feature directory/);
    assert.equal(launches.length, 1);
    assert.equal(failures.length, 1);
    assert.match(failures[0].message, /File escapes its feature directory/);
    await assert.rejects(filesystem.access(lockPath), { code: 'ENOENT' });
});

test('the launch marker is rechecked under the lock before starting the provider', async context =>
{
    const { runner, service, plan, lockPath, launches } = await createPromptFixture(context);
    const readRecords = service.listFeatureWorkspaces.bind(service);
    let reads = 0;
    context.mock.method(service, 'listFeatureWorkspaces', async () =>
    {
        reads++;
        if(reads === 2)
        {
            const owner = JSON.parse(await filesystem.readFile(lockPath, 'utf8'));
            assert.equal(owner.pid, process.pid);
            await service.save({ ...plan, fakeStartedAt: '2026-10-03T00:00:00.000Z' });
        }

        return readRecords();
    });

    await runner.start();
    assert.equal(reads, 2);
    assert.equal(launches.length, 0);
    assert.equal((await readRecords())[0].fakeStartedAt, '2026-10-03T00:00:00.000Z');
    await assert.rejects(filesystem.access(lockPath), { code: 'ENOENT' });
});

test('provider startup errors finish progress, release the lock and permit a later attempt', async context =>
{
    const { runner, adapter, service, lockPath, launches, failures } = await createPromptFixture(context);
    const failure = new Error('Fake provider preparation failed');
    const failedStart = context.mock.method(adapter, 'start', () => Promise.reject(failure));
    await assert.rejects(runner.start(), error => error === failure);
    assert.deepEqual(failures, [failure]);
    assert.equal((await service.listFeatureWorkspaces())[0].fakeStartedAt, undefined);
    await assert.rejects(filesystem.access(lockPath), { code: 'ENOENT' });

    failedStart.mock.restore();
    await runner.start();
    assert.equal(launches.length, 1);
    assert.ok((await service.listFeatureWorkspaces())[0].fakeStartedAt);
});
