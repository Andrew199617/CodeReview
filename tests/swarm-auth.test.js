import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { PerforceService } from '#SRC/Shared/PerforceService.js';
import { SwarmService, toCodeReviewState } from '#SRC/Shared/SwarmService.js';

/** @description Primary changelist used for Swarm requests. */
const primaryChangelist = 104;

/** @description Additional changelist used for concurrent requests. */
const concurrentChangelist = 99;

/** @description Changelist requested after the initial batch. */
const laterChangelist = 106;

test('shared Perforce and Swarm services load without the VS Code extension host', () =>
{
    const script = [
        "import { PerforceService } from './src/Shared/PerforceService.js';",
        "import { SwarmService } from './src/Shared/SwarmService.js';",
        'const service = new PerforceService();',
        'new SwarmService(service);'
    ].join('\n');

    const options = { cwd: fileURLToPath(new URL('../', import.meta.url)), encoding: 'utf8', windowsHide: true };
    const output = execFileSync(process.execPath, [ '--input-type=module', '--eval', script ], options);
    assert.equal(output, '');
});

test('Perforce forwards Swarm errors to its reporter and resets duplicate filtering on connection changes', async context =>
{
    const messages = [];
    const service = new PerforceService({ user: 'first' }, message => messages.push(message));
    context.mock.method(service, '_ensureAvailable', () => Promise.resolve(true));
    context.mock.method(service, 'run', () => Promise.resolve('Change 104 on 2026/09/25 by reviewer@client *pending*\n\tReview this change.\n'));
    context.mock.method(service, 'getLoginCredentials', () => Promise.reject(new Error('Please sign in.')));
    const requests = context.mock.method(globalThis, 'fetch', () => Promise.reject(new Error('Unexpected request')));

    const changes = await service.getChangeListInfoForUser('reviewer', 'https://swarm');
    await service.getChangeListInfoForUser('reviewer', 'https://swarm');
    assert.equal(changes.length, 1);
    assert.equal(changes[0].loading, false);
    assert.deepEqual(messages, ['Swarm fetch error: Please sign in.']);

    service.updateConnection({ user: 'second' });
    await service.getChangeListInfoForUser('reviewer', 'https://swarm');
    assert.equal(messages.length, 2);
    assert.equal(requests.mock.callCount(), 0);
});

test('Swarm defaults to stderr reporting when no notification handler is supplied', async context =>
{
    const errors = context.mock.method(console, 'error', () => {});
    const service = new PerforceService();
    const swarm = new SwarmService(service);
    context.mock.method(service, 'getLoginCredentials', () => Promise.reject(new Error('Please sign in.')));

    await swarm.fetchSwarmReview('https://swarm', primaryChangelist);
    await swarm.fetchSwarmReview('https://swarm', concurrentChangelist);
    assert.equal(errors.mock.callCount(), 1);
    assert.deepEqual(errors.mock.calls[0].arguments, ['Swarm fetch error: Please sign in.']);
});

test('credentials expire after one minute and connection changes invalidate the cache', async context =>
{
    const service = new PerforceService({ user: 'first' });
    const swarm = new SwarmService(service);
    let currentTime = 1000;
    context.mock.method(Date, 'now', () => currentTime);
    const credentials = context.mock.method(service, 'getLoginCredentials', () => Promise.resolve({ user: service.getConnection().user, loginTicket: 'fixture' }));
    context.mock.method(globalThis, 'fetch', () => Promise.resolve(new Response('{"reviews":[]}')));
    await swarm.fetchSwarmReview('https://swarm', primaryChangelist);
    const justBeforeExpiration = 59_999;
    currentTime += justBeforeExpiration;
    await swarm.fetchSwarmReview('https://swarm', primaryChangelist);
    assert.equal(credentials.mock.callCount(), 1);
    currentTime += 1;
    await swarm.fetchSwarmReview('https://swarm', primaryChangelist);
    assert.equal(credentials.mock.callCount(), 2);
    service.updateConnection({ user: 'second' });
    await swarm.fetchSwarmReview('https://swarm', primaryChangelist);
    const expectedLookupsAfterConnectionChange = 3;
    assert.equal(credentials.mock.callCount(), expectedLookupsAfterConnectionChange);
});

test('concurrent unauthorized responses share a refresh even when the ticket value stays the same', async context =>
{
    const swarm = new SwarmService(new PerforceService());
    const credentials = context.mock.method(swarm, '_loadSwarmAuthorization', () => Promise.resolve('Basic fixture'));
    const attempts = new Map();
    context.mock.method(globalThis, 'fetch', url =>
    {
        const count = (attempts.get(url) || 0) + 1;
        attempts.set(url, count);
        if(count === 1)
        {
            return Promise.resolve(new Response('Unauthorized', { status: 401 }));
        }

        return Promise.resolve(new Response('{"reviews":[{"id":42,"state":"approved"}]}'));
    });

    const reviews = await Promise.all([ swarm.fetchSwarmReview('https://swarm', primaryChangelist), swarm.fetchSwarmReview('https://swarm', concurrentChangelist) ]);
    assert.equal(credentials.mock.callCount(), 2);
    assert.deepEqual(reviews, [ { id: 42, state: 'approved' }, { id: 42, state: 'approved' } ]);
    assert.deepEqual([...attempts.values()], [ 2, 2 ]);
});

test('an old failed lookup cannot clear new credentials after a connection change', async context =>
{
    const service = new PerforceService({ user: 'first' });
    const swarm = new SwarmService(service);
    const pending = Promise.withResolvers();
    const credentials = context.mock.method(swarm, '_loadSwarmAuthorization', () => pending.promise);
    const requests = context.mock.method(globalThis, 'fetch', () => Promise.resolve(new Response('{"reviews":[]}')));
    const oldRequest = swarm.fetchSwarmReview('https://old-swarm', primaryChangelist);
    service.updateConnection({ user: 'second' });
    credentials.mock.mockImplementation(() => Promise.resolve('Basic new-connection'));
    await swarm.fetchSwarmReview('https://new-swarm', primaryChangelist);
    pending.reject(new Error('old failure'));
    assert.equal(await oldRequest, undefined);
    await swarm.fetchSwarmReview('https://new-swarm', concurrentChangelist);
    assert.equal(credentials.mock.callCount(), 2);
    assert.equal(requests.mock.callCount(), 2);
    assert.ok(requests.mock.calls.every(call => call.arguments[0].startsWith('https://new-swarm')));
});

test('a completed old lookup is discarded even if the connection changes away and back', async context =>
{
    const service = new PerforceService({ user: 'first' });
    const swarm = new SwarmService(service);
    const pending = Promise.withResolvers();
    context.mock.method(swarm, '_loadSwarmAuthorization', () => pending.promise);
    const requests = context.mock.method(globalThis, 'fetch', () => Promise.resolve(new Response('{"reviews":[]}')));
    const oldRequest = swarm.fetchSwarmReview('https://swarm', primaryChangelist);
    service.updateConnection({ user: 'second' });
    service.updateConnection({ user: 'first' });
    pending.resolve('Basic stale');
    assert.equal(await oldRequest, undefined);
    assert.equal(requests.mock.callCount(), 0);
});

test('saved ticket selection rejects other accounts and servers and accepts resolved SSL addresses', () =>
{
    const service = new PerforceService({ port: 'ssl:alias:1666' });
    const loginTicket = '0123456789abcdef0123456789abcdef';
    const otherLoginTicket = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const output = `other:1666 (reviewer) ${otherLoginTicket}\r\nresolved:1666 (someone-else) ${otherLoginTicket}\r\nssl:resolved:1666 (reviewer) ${loginTicket}\r\n`;
    assert.equal(service._findSavedLoginTicket(output, { port: 'resolved:1666', user: 'reviewer' }), loginTicket);
    assert.equal(service._findSavedLoginTicket(output, { port: 'resolved:1666', user: 'missing' }), undefined);
    assert.equal(service._findSavedLoginTicket(output, { port: 'unrelated:1666', user: 'reviewer' }), undefined);
    assert.equal(service._findSavedLoginTicket(`alias:1666 (reviewer) ${loginTicket}`, { port: 'resolved:1666', user: 'reviewer' }), loginTicket);
});

test('tickets saved under a P4PORT alias from p4 set match without a configured port', async context =>
{
    const service = new PerforceService();
    const loginTicket = '0123456789abcdef0123456789abcdef';
    context.mock.method(service, 'run', (executable, args) =>
    {
        if(args.includes('info'))
        {
            return Promise.resolve('... userName reviewer\r\n... serverAddress sd-real-host.example.com:1666\r\n');
        }

        if(args[0] === 'set')
        {
            return Promise.resolve('P4PORT=Alias.Example.com:1666\r\n');
        }

        return Promise.resolve(`alias.example.com:1666 (reviewer) ${loginTicket}\r\n`);
    });

    assert.deepEqual(await service.getLoginCredentials(), { user: 'reviewer', loginTicket });
});

test('Swarm review states are converted to CodeReviewStates values', () =>
{
    assert.equal(toCodeReviewState('needsReview'), 'needs_review');
    assert.equal(toCodeReviewState('needsRevision'), 'needs_revision');
    assert.equal(toCodeReviewState('approved'), 'approved');
});

test('missing saved tickets give login guidance without starting a login or HTTP request', async context =>
{
    const service = new PerforceService();
    const messages = [];
    const swarm = new SwarmService(service, message => messages.push(message));
    context.mock.method(service, 'run', (executable, args) =>
    {
        if(args.includes('login'))
        {
            assert.equal(args.at(-1), '-s');
            return Promise.resolve('Ticket expired');
        }

        if(args.includes('info'))
        {
            return Promise.resolve('... userName reviewer\n... serverAddress server:1666\n');
        }

        assert.equal(args.at(-1), 'tickets');
        return Promise.resolve('');
    });

    const fetchMock = context.mock.method(globalThis, 'fetch', () => Promise.reject(new Error('Unexpected request')));
    await swarm.fetchSwarmReview('https://swarm', primaryChangelist);
    assert.equal(fetchMock.mock.callCount(), 0);
    assert.match(messages[0], /No saved Perforce ticket.*p4 login/);
});

test('Swarm uses the active user and ticket, shares concurrent lookup, and caches tickets between batches', async context =>
{
    const service = new PerforceService({ user: 'reviewer', port: 'server:1666', cwd: 'workspace' });
    const swarm = new SwarmService(service);
    const commands = [];
    const loginTicket = '0123456789abcdef0123456789abcdef';
    context.mock.method(service, 'run', (executable, args, options) =>
    {
        commands.push(args);
        assert.equal(executable, 'p4');
        assert.equal(options.cwd, 'workspace');
        assert.equal(options.stdin, 'ignore');
        const connectionArgumentCount = 4;
        assert.deepEqual(args.slice(0, connectionArgumentCount), [ '-p', 'server:1666', '-u', 'reviewer' ]);
        if(args.includes('info'))
        {
            return Promise.resolve('... userName reviewer\r\n... serverAddress server:1666\r\n');
        }

        assert.equal(args.at(-1), 'tickets');
        return Promise.resolve(`server:1666 (reviewer) ${loginTicket}`);
    });

    context.mock.method(globalThis, 'fetch', (url, options) =>
    {
        assert.match(url, /^https:\/\/swarm\/api\/v9\/reviews\?change=/);
        assert.equal(options.headers.Authorization, `Basic ${Buffer.from(`reviewer:${loginTicket}`).toString('base64')}`);
        assert.equal(options.headers.Cookie, undefined);
        assert.equal(options.redirect, 'error');
        return Promise.resolve(new Response(JSON.stringify({ reviews: [{ id: 42, state: 'needsReview' }] })));
    });

    const reviews = await Promise.all([ swarm.fetchSwarmReview('https://swarm/', primaryChangelist), swarm.fetchSwarmReview('https://swarm', concurrentChangelist) ]);
    assert.deepEqual(reviews, [ { id: 42, state: 'needs_review' }, { id: 42, state: 'needs_review' } ]);
    assert.equal(commands.length, 2);
    await swarm.fetchSwarmReview('https://swarm', laterChangelist);
    assert.equal(commands.length, 2);
});

test('non-JSON authentication failures produce one actionable notification and allow recovery', async context =>
{
    const service = new PerforceService();
    const messages = [];
    const swarm = new SwarmService(service, message => messages.push(message));
    context.mock.method(swarm, '_loadSwarmAuthorization', () => Promise.resolve('Basic fixture'));
    const fetchMock = context.mock.method(globalThis, 'fetch', () => Promise.resolve(new Response('<html>Unauthorized</html>', { status: 401 })));
    await Promise.all([ swarm.fetchSwarmReview('https://swarm', primaryChangelist), swarm.fetchSwarmReview('https://swarm', concurrentChangelist) ]);
    assert.equal(messages.length, 1);
    assert.match(messages[0], /Perforce/);
    fetchMock.mock.mockImplementation(() => Promise.resolve(new Response(JSON.stringify({ reviews: [] }))));
    assert.equal(await swarm.fetchSwarmReview('https://swarm', primaryChangelist), undefined);
    fetchMock.mock.mockImplementation(() => Promise.resolve(new Response('', { status: 403 })));
    await swarm.fetchSwarmReview('https://swarm', primaryChangelist);
    assert.equal(messages.length, 2);
});

test('failed ticket lookup never exposes command output or sends a request', async context =>
{
    const service = new PerforceService();
    const messages = [];
    const swarm = new SwarmService(service, message => messages.push(message));
    context.mock.method(service, 'run', () => Promise.reject(new Error('sensitive command output')));
    const fetchMock = context.mock.method(globalThis, 'fetch', () => Promise.reject(new Error('Unexpected request')));
    await swarm.fetchSwarmReview('https://swarm', primaryChangelist);
    assert.equal(fetchMock.mock.callCount(), 0);
    assert.equal(messages.length, 1);
    assert.match(messages[0], /Perforce/);
    assert.doesNotMatch(messages[0], /sensitive/);
});
