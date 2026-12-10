import test from 'node:test';
import assert from 'node:assert/strict';
import * as filesystem from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { FeatureFiles } from '#SRC/Features/FeatureFiles.js';

/** @import { TestContext } from 'node:test' */

/**
 * @typedef {object} SeedFixtureEntry
 * @property {string} name Fixture filename.
 * @property {string} type Submitted Perforce file type.
 * @property {string | Buffer} [local] Existing source content.
 * @property {string | Buffer} [submitted] Content used for the submitted checksum.
 * @property {string} [modified] Submitted modification timestamp.
 * @property {boolean} [noMetadata] Omit the submitted metadata record.
 * @property {boolean} [noDigest] Omit the submitted checksum.
 * @property {string} [reason] Expected fallback reason.
 */

/**
 * @description Seeds fixture files through the normal batch flow using submitted metadata.
 * @param {TestContext} context Test cleanup hooks.
 * @param {SeedFixtureEntry[]} entries Submitted files and optional local content.
 * @param {string} lineEnd Destination line endings.
 * @returns {Promise<object>} Destination paths, logs and registered revisions.
 */
async function seedFixture(context, entries, lineEnd = 'win')
{
    const base = path.resolve('artifacts/tests');
    await filesystem.mkdir(base, { recursive: true });
    const directory = await filesystem.mkdtemp(path.join(base, 'seeding-'));
    const source = path.join(directory, 'source');
    const root = path.join(directory, 'target');
    await filesystem.mkdir(source);
    await filesystem.mkdir(root);
    context.after(async () =>
    {
        for(const name of await filesystem.readdir(root))
        {
            await filesystem.chmod(path.join(root, name), 0o600);
        }

        await filesystem.rm(directory, { recursive: true });
    });

    const candidates = [];
    const records = [];
    for(const entry of entries)
    {
        if(entry.local !== undefined)
        {
            await filesystem.writeFile(path.join(source, entry.name), entry.local);
        }

        const depotFile = `//depot/feature/${entry.name}`;
        candidates.push({ depotFile, clientFile: path.join(root, entry.name), rev: '3', action: 'added' });
        if(entry.noMetadata)
        {
            continue;
        }

        let digest = createHash('md5').update(entry.submitted || 'submitted\n')
            .digest('hex');
        if(entry.noDigest)
        {
            digest = undefined;
        }

        records.push({ depotFile, digest, headType: entry.type, headModTime: entry.modified });
    }

    const registered = [];
    const perforce = { runPerforceCommand(args, options)
    {
        if(args[0] === 'fstat')
        {
            return Promise.resolve(records);
        }

        if(args[1] === '-n')
        {
            return Promise.resolve(candidates);
        }

        assert.deepEqual(args, [ 'sync', '-k' ]);
        registered.push(...options.fileList);
        return Promise.resolve([]);
    } };
    const scope = { name: 'project', path: source, local: root };
    const plan = { mode: 'stream', sourceRoot: source, scopes: [scope], lineEnd };
    const progress = [];
    await FeatureFiles.seed(plan, perforce, message => progress.push(message));
    return { root, source, progress, registered };
}

test('seeding supports modifiers while preserving bytes, line endings, permissions and timestamps', async context =>
{
    const binary = Buffer.from([ 0, 255, 13, 10, 128 ]);
    const modified = 1700000000;
    const entries = [
        { name: 'library.dll', type: 'binary+Fwm', local: binary, submitted: binary, modified: String(modified) },
        { name: 'script.txt', type: 'text+Cx', local: 'submitted\r\n' },
        { name: 'locked.txt', type: 'text+lS3', local: 'submitted\n' },
        { name: 'delta.txt', type: 'text+D', local: 'submitted\n' }
    ];
    const { root, registered, progress } = await seedFixture(context, entries);
    assert.equal(registered.length, entries.length);
    assert.ok(registered.every(file => file.endsWith('#3')));
    assert.deepEqual(await filesystem.readFile(path.join(root, 'library.dll')), binary);
    assert.equal(await filesystem.readFile(path.join(root, 'script.txt'), 'utf8'), 'submitted\r\n');
    const library = await filesystem.stat(path.join(root, 'library.dll'));
    assert.equal(library.mtimeMs, modified * 1000);
    assert.ok(library.mode & 0o200);
    const script = await filesystem.stat(path.join(root, 'script.txt'));
    assert.equal(script.mode & 0o200, 0);
    if(os.platform() !== 'win32')
    {
        assert.equal(script.mode & 0o111, 0o111);
    }

    assert.ok(progress.at(-1).includes('4 reused; 0 missing locally, 0 different, 0 unsupported'));
});

test('unsupported, missing and changed files log their type and reason and are never registered', async context =>
{
    const entries = [
        { name: 'keyword.txt', type: 'text+k', reason: 'keyword expansion' },
        { name: 'old-keyword.txt', type: 'text+ko', reason: 'keyword expansion' },
        { name: 'unicode.txt', type: 'utf16', reason: 'file type requires' },
        { name: 'archive.bin', type: 'binary+X', reason: 'archive trigger' },
        { name: 'unknown.bin', type: 'binary+z', reason: 'unsupported modifier' },
        { name: 'timestamp.bin', type: 'binary+m', reason: 'modification time' },
        { name: 'invalid-time.bin', type: 'binary+m', modified: 'invalid', reason: 'modification time' },
        { name: 'checksum.bin', type: 'binary', noDigest: true, reason: 'checksum is unavailable' },
        { name: 'metadata.bin', noMetadata: true, reason: 'checksum is unavailable' },
        { name: 'missing.txt', type: 'text+w', reason: 'source file is missing' },
        { name: 'changed.txt', type: 'text+F', local: 'edited\n', reason: 'content differs' }
    ];
    const { root, registered, progress, source } = await seedFixture(context, entries);
    assert.deepEqual(registered, []);
    assert.deepEqual(await filesystem.readdir(root), []);
    assert.equal(await filesystem.readFile(path.join(source, 'changed.txt'), 'utf8'), 'edited\n');
    for(const entry of entries)
    {
        const message = progress.find(line => line.startsWith('Normal sync required:') && line.includes(path.join(root, entry.name)));
        assert.ok(message, entry.name);
        assert.ok(message.includes(`type: ${entry.type || 'unknown'}`), message);
        assert.ok(message.includes(entry.reason), message);
    }

    assert.ok(progress.at(-1).includes('0 reused; 1 missing locally, 1 different, 9 unsupported'));
});

test('unsupported text line endings fall back while binary files still seed', async context =>
{
    const entries = [
        { name: 'text.txt', type: 'text+w', local: 'submitted\n' },
        { name: 'binary.bin', type: 'binary+F', local: 'submitted\n' }
    ];
    const { root, registered, progress } = await seedFixture(context, entries, 'share');
    assert.deepEqual(registered, ['//depot/feature/binary.bin#3']);
    assert.deepEqual(await filesystem.readdir(root), ['binary.bin']);
    assert.ok(progress.some(line => line.includes('type: text+w; line-ending setting "share"')));
});
