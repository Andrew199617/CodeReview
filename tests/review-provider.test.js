import assert from 'node:assert/strict';
import test from 'node:test';
import { filePatch, gitProvider, swarmProvider } from '#SRC/Reviews/ReviewProvider.js';
import { PerforceService } from '#SRC/Shared/PerforceService.js';

test('passwordless access is limited to accounts explicitly confirmed by p4', async context =>
{
    const perforce = new PerforceService({ port: 'server:1666' });
    context.mock.method(perforce, 'run', (executable, args) =>
    {
        if(args.includes('info'))
        {
            return '... userName reviewer\n... serverAddress server:1666\n';
        }

        if(args.includes('tickets'))
        {
            return '';
        }

        const statusArguments = -2;
        assert.deepEqual(args.slice(statusArguments), [ 'login', '-s' ]);
        return "'login' not necessary, no password set for this user.";
    });

    assert.deepEqual(await perforce.getLoginCredentials(), { user: 'reviewer', loginTicket: '' });
});

test('queue uses the selected project, cursor and archived shelf, never a caller file path', async context =>
{
    const perforce = new PerforceService();
    const review = {
        id: 98, author: 'author', description: 'Title', projects: { audio: [] },
        versions: [{ archiveChange: 109 }]
    };

    context.mock.method(perforce, 'getLoginCredentials', () => ({ user: 'test', loginTicket: '' }));
    context.mock.method(globalThis, 'fetch', address =>
    {
        const url = new URL(address);
        if(url.pathname.endsWith('/98'))
        {
            return Response.json({ review });
        }

        assert.equal(url.searchParams.get('state'), 'needsReview');
        assert.equal(url.searchParams.get('after'), '100');
        assert.equal(url.searchParams.get('project'), 'audio');
        return Response.json({ reviews: [review], lastSeen: review.id, totalCount: 1 });
    });

    context.mock.method(perforce, 'runPerforceCommand', args =>
    {
        assert.deepEqual(args, [ 'describe', '-S', '-s', '109' ]);
        return [{ depotFile0: '//app/file', action0: 'edit', rev0: '2', type0: 'text' }];
    });

    const provider = swarmProvider(perforce, 'https://swarm', 'audio');
    const cursor = 100;
    const page = await provider.list(cursor);
    assert.equal(page.next, review.id);
    assert.deepEqual(page.reviews[0].projects, ['audio']);
    const change = await provider.open('98');
    assert.equal(change.files[0].base, '//app/file#2');
    assert.equal(change.files[0].target, '//app/file@=109');
    await assert.rejects(filePatch(provider, change, 1), /not in this change/);
    context.mock.method(perforce, 'reviewText', spec => Promise.resolve(spec.endsWith('#2') ? 'before\n' : 'after\n'));

    const patch = await filePatch(provider, change, 0);
    assert.deepEqual(patch.hunks[0].lines, [ '-before', '+after' ]);
});

test('Git review blocks revision expressions and option injection', async () =>
{
    const provider = gitProvider(process.cwd());
    await assert.rejects(provider.open('HEAD~2'));
    await assert.rejects(provider.open('--help'));
});

test('C++ patches preserve source lines and use independent syntax state for each revision', async () =>
{
    const change = { files: [{ path: 'example.cpp' }] };
    const before = '/* comment\nstill comment\n*/\n';
    const after = 'void Test() {\n    return;\n}\n';
    const provider = { contents: () => Promise.resolve([ before, after ]) };
    const patch = await filePatch(provider, change, 0);
    const [hunk] = patch.hunks;
    assert.equal(hunk.lines[1], '-still comment');
    assert.equal(hunk.tokens[1][0][1], '#7AB965');
    const functionLine = hunk.lines.indexOf('+void Test() {');
    assert.ok(hunk.tokens[functionLine].some(token => token[1] === '#CF7070'));
});

test('a large unrelated line far before the hunk does not prevent highlighting', async () =>
{
    const longLine = 20000;
    const gap = 300;
    const prefix = 'x'.repeat(longLine) + '\n'.repeat(gap);
    const change = { files: [{ path: 'example.js' }] };
    const provider = { contents: () => Promise.resolve([ prefix, `${prefix}// added\n` ]) };
    const patch = await filePatch(provider, change, 0);
    assert.equal(patch.hunks[0].tokens.at(-1)[0][1], '#7AB965');
});
