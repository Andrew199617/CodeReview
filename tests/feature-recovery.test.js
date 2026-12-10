import test from 'node:test';
import assert from 'node:assert/strict';
import * as filesystem from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FeatureWorkspaceService } from '#SRC/Features/FeatureWorkspaceService.js';
import { FeatureFiles } from '#SRC/Features/FeatureFiles.js';
import { withoutSecrets } from '#SRC/Features/FeatureWorkspaceCommands.js';
import { PerforceService } from '#SRC/Shared/PerforceService.js';

/** @import { TestContext } from 'node:test' */

/** @description Index of the one file the fake ignore rules do not match. */
const NOT_IGNORED_INDEX = 7;

/**
 * @description Creates a temporary directory removed after the test.
 * @param {TestContext} context Test lifecycle.
 * @returns {Promise<string>} Temporary directory.
 */
async function temporaryDirectory(context)
{
    const directory = await filesystem.mkdtemp(path.join(os.tmpdir(), 'feature-recovery-'));
    context.after(() => filesystem.rm(directory, { recursive: true, force: true }));
    return directory;
}

/**
 * @description Reads a saved feature record.
 * @param {string} directory Registry directory.
 * @param {string} identifier Feature identifier.
 * @returns {Promise<object>} Parsed record.
 */
async function readRecord(directory, identifier)
{
    return JSON.parse(await filesystem.readFile(path.join(directory, `${identifier}.json`), 'utf8'));
}

test('records interrupted mid-setup or mid-retirement become failed so Resume and Delete are offered', async context =>
{
    const directory = await temporaryDirectory(context);
    const service = new FeatureWorkspaceService(directory);
    await service.save({ identifier: 'a', state: 'sync://depot/feature', steps: ['create-client'], createdAt: '1' });
    await service.save({ identifier: 'b', state: 'delete-directory', steps: [], createdAt: '2', root: 'C:/feature' });
    await service.save({ identifier: 'c', state: 'ready', steps: [], createdAt: '3' });

    await service.recoverInterrupted();

    const setup = await readRecord(directory, 'a');
    assert.equal(setup.state, 'failed');
    assert.equal(setup.failedStage, 'sync://depot/feature');
    assert.match(setup.error, /Interrupted during: Download files from \/\/depot\/feature/);
    assert.equal((await readRecord(directory, 'b')).state, 'retire-failed');
    assert.equal((await readRecord(directory, 'c')).state, 'ready');
});

test('a live operation holding the lock keeps its records running', async context =>
{
    const directory = await temporaryDirectory(context);
    const service = new FeatureWorkspaceService(directory);
    await service.save({ identifier: 'a', state: 'seed-local', steps: [], createdAt: '1' });
    await filesystem.writeFile(path.join(directory, 'operation.lock'), JSON.stringify({ pid: process.pid }));

    await service.recoverInterrupted();

    assert.equal((await readRecord(directory, 'a')).state, 'seed-local');
});

test('a failed resume is saved under the lock with the stage that was running', async context =>
{
    const directory = await temporaryDirectory(context);
    const service = new FeatureWorkspaceService(directory);
    const plan = { identifier: 'a', state: 'failed', failedStage: 'sync:old', steps: ['create-client'], createdAt: '1' };
    await service.save(plan);
    service.resumeUnlocked = current =>
    {
        current.state = 'recover-sync://depot/feature';
        return Promise.reject(new Error('Network lost'));
    };

    await assert.rejects(service.resume(plan), /Network lost/);

    const saved = await readRecord(directory, 'a');
    assert.equal(saved.state, 'failed');
    assert.equal(saved.failedStage, 'recover-sync://depot/feature');
    assert.equal(saved.error, 'Network lost');
});

test('copied editor settings drop nested and suffixed credentials', () =>
{
    const settings = {
        'editor.tabSize': 4,
        'gitlab.token': 'secret-token',
        'service.apiToken': 'secret-token',
        'lgd.options.openAI': { apiKey: 'sk-secret', model: 'gpt' },
        'files.exclude': { '**/.git': true }
    };

    assert.deepEqual(withoutSecrets(settings), {
        'editor.tabSize': 4,
        'lgd.options.openAI': { model: 'gpt' },
        'files.exclude': { '**/.git': true }
    });
});

test('links above a root are allowed while links below it are found', async context =>
{
    const directory = await temporaryDirectory(context);
    const realRoot = path.join(directory, 'real');
    const linkedRoot = path.join(directory, 'linked');
    await filesystem.mkdir(path.join(realRoot, 'inner'), { recursive: true });
    await filesystem.symlink(realRoot, linkedRoot, 'junction');
    const linkedInner = path.join(realRoot, 'inner-link');
    await filesystem.symlink(path.join(realRoot, 'inner'), linkedInner, 'junction');

    assert.equal(await FeatureFiles.findLinkBelow(linkedRoot, path.join(linkedRoot, 'inner', 'file.txt')), undefined);
    assert.equal(await FeatureFiles.findLinkBelow(realRoot, path.join(linkedInner, 'file.txt')), linkedInner);
    await assert.rejects(FeatureFiles.assertNoLinkBelow(realRoot, path.join(linkedInner, 'file.txt')), /Linked paths are not supported/);
});

test('ignore rules are checked in batches instead of one process per file', async context =>
{
    const service = new PerforceService({ cwd: 'C:/feature' });
    const files = Array.from({ length: 3000 }, (unused, index) => `C:/feature/node_modules/package-${index}/index.js`);
    const calls = [];
    context.mock.method(service, 'run', (executable, args) =>
    {
        const batch = args.slice(args.indexOf('-i') + 1);
        calls.push(batch.length);
        const ignoredLines = batch.filter(file => !file.endsWith(`package-${NOT_IGNORED_INDEX}/index.js`)).map(file => `${file} ignored`);
        return Promise.resolve(ignoredLines.join('\r\n'));
    });

    const ignored = await service.findIgnoredFiles(files);

    assert.ok(calls.length > 1 && calls.length < 10, `expected a few batches, got ${calls.length}`);
    assert.equal(calls.reduce((total, count) => total + count, 0), files.length);
    assert.equal(ignored.size, files.length - 1);
    assert.equal(ignored.has(path.resolve(files[NOT_IGNORED_INDEX]).toLowerCase()), false);
});
