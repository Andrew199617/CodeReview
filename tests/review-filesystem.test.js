import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { CodeReviewRunner } from '#SRC/CodeReview/CodeReviewRunner.js';

/** @import { TestContext } from 'node:test' */

/**
 * @description Exercises run() filesystem behavior with Perforce discovery and AI review stubbed.
 * @param {TestContext} context Test cleanup context.
 * @returns {Promise<object>} Runner and filesystem paths.
 */
async function createReviewFixture(context)
{
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'code-review-fs-'));
    context.after(() => fs.rm(directory, { recursive: true, force: true }));
    const runner = new CodeReviewRunner({}, {});
    runner.getDescribe = () => Promise.resolve('');
    runner.listFilesFromDescribe = () => ['//depot/example.js'];
    runner.getDiffsForFiles = () => [{ strDepotFile: '//depot/example.js', strDiff: '+example' }];
    const options = {
        cl: 123,
        outDir: path.join(directory, 'nested', 'reviews'),
        instructionsFile: path.join(directory, 'instructions.txt'),
        summary: false
    };

    return { runner, options };
}

test('run reviews each file diff separately with its depot path', async context =>
{
    const { runner, options } = await createReviewFixture(context);
    await fs.writeFile(options.instructionsFile, 'Review correctness.');
    let reviewedDiffs;
    runner.reviewDiffsConcurrently = (instructions, fileDiffs) =>
    {
        reviewedDiffs = fileDiffs;
        return Promise.resolve([{ strDepotFile: '//depot/example.js', strContent: 'Review complete' }]);
    };

    await runner.run(options);
    assert.deepEqual(reviewedDiffs, [{ strDepotFile: '//depot/example.js', strDiff: '+example' }]);
});

test('review waits for directory creation and UTF-8 instructions before writing results', async context =>
{
    const { runner, options } = await createReviewFixture(context);
    const instructions = 'Review correctness. Café.\r\nPreserve these instructions.';
    await fs.writeFile(options.instructionsFile, instructions);
    runner.reviewDiffsConcurrently = async actualInstructions =>
    {
        assert.equal(actualInstructions, instructions);
        assert.equal((await fs.stat(options.outDir)).isDirectory(), true);
        return [{ strDepotFile: '//depot/example.js', strContent: 'Review complete' }];
    };

    const result = await runner.run(options);
    assert.equal(result.nFiles, 1);
    assert.match(await fs.readFile(path.join(options.outDir, '__depot_example.js.md'), 'utf8'), /Review complete/);
});

test('missing instructions reject before any review starts', async context =>
{
    const { runner, options } = await createReviewFixture(context);
    runner.reviewDiffsConcurrently = () => assert.fail('Review must not start');
    await assert.rejects(runner.run(options), { code: 'ENOENT' });
});

test('an output path occupied by a file rejects before reviewing', async context =>
{
    const { runner, options } = await createReviewFixture(context);
    await fs.writeFile(options.instructionsFile, 'Existing file');
    options.outDir = options.instructionsFile;
    runner.reviewDiffsConcurrently = () => assert.fail('Review must not start');
    await assert.rejects(runner.run(options), { code: 'EEXIST' });
});

test('run waits for review writes before summary generation and for the summary before returning', async context =>
{
    const { runner, options } = await createReviewFixture(context);
    options.summary = true;
    await fs.writeFile(options.instructionsFile, 'Review instructions');
    const results = [
        { strDepotFile: '//depot/first.js', strContent: 'First review' },
        { strDepotFile: '//depot/second.js', strContent: 'Second review' }
    ];

    runner.reviewDiffsConcurrently = () => Promise.resolve(results);
    const completedWrites = new Set();
    const writeFile = fs.writeFile;
    context.mock.method(fs, 'writeFile', async (file, content) =>
    {
        await writeFile(file, content);
        completedWrites.add(path.basename(file));
    });

    runner.reviewer.summarizeAcrossFiles = (actualResults, changelist) =>
    {
        assert.deepEqual(actualResults, results);
        assert.equal(changelist, options.cl);
        assert.deepEqual(completedWrites, new Set([ '__depot_first.js.md', '__depot_second.js.md' ]));
        return Promise.resolve('Summary complete');
    };

    await runner.run(options);
    assert.ok(completedWrites.has('summary.md'));
    assert.equal(await fs.readFile(path.join(options.outDir, 'summary.md'), 'utf8'), 'Summary complete');
});

test('review write failure rejects the run without generating a summary', async context =>
{
    const { runner, options } = await createReviewFixture(context);
    options.summary = true;
    await fs.writeFile(options.instructionsFile, 'Review instructions');
    runner.reviewDiffsConcurrently = () => Promise.resolve([
        { strDepotFile: '//depot/first.js', strContent: 'First review' }
    ]);
    runner.reviewer.summarizeAcrossFiles = () => assert.fail('Summary must not start');
    const failure = new Error('Output write failed');
    context.mock.method(fs, 'writeFile', () => Promise.reject(failure));
    await assert.rejects(runner.run(options), error => error === failure);
});

test('summary write failure rejects the run after the review files are written', async context =>
{
    const { runner, options } = await createReviewFixture(context);
    options.summary = true;
    await fs.writeFile(options.instructionsFile, 'Review instructions');
    runner.reviewDiffsConcurrently = () => Promise.resolve([
        { strDepotFile: '//depot/example.js', strContent: 'Review complete' }
    ]);
    runner.reviewer.summarizeAcrossFiles = () => Promise.resolve('Summary complete');
    const failure = new Error('Summary write failed');
    const writeFile = fs.writeFile;
    context.mock.method(fs, 'writeFile', (file, content) =>
    {
        if(path.basename(file) === 'summary.md')
        {
            return Promise.reject(failure);
        }

        return writeFile(file, content);
    });

    await assert.rejects(runner.run(options), error => error === failure);
    assert.match(await fs.readFile(path.join(options.outDir, '__depot_example.js.md'), 'utf8'), /Review complete/);
});
