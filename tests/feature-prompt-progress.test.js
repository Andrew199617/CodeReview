import { watchPromptProgress } from '#SRC/Features/FeaturePromptProgress.js';
import { PromptLifecycleState } from '#SRC/Features/PromptLifecycle.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import filesystem from 'node:fs';
import filePromises from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { EventEmitter } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
import * as vscode from 'vscode';

/** @import { TestContext } from 'node:test' */
/** @import { PromptLifecycleStateValue } from '#SRC/Features/PromptLifecycle.js' */

/**
 * @description Encodes one complete lifecycle record using the retained JSONL protocol.
 * @param {PromptLifecycleStateValue} state Lifecycle state.
 * @param {string} message Progress message.
 * @returns {string} Newline-terminated status record.
 */
function statusRecord(state, message)
{
    return `${JSON.stringify({ state, message })}\n`;
}

/**
 * @description Provides a controllable read result for notification and closure races.
 * @returns {{promise: Promise<string>, resolve: function(string): void}} Pending status snapshot.
 */
function pendingRead()
{
    let resolve;
    const promise = new Promise(complete =>
    {
        resolve = complete;
    });

    return { promise, resolve };
}

/** @description Allows queued asynchronous reads and notifications to settle. */
async function flushReads()
{
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
}

/**
 * @description Captures watcher notifications, serialized snapshots and resource cleanup without a provider process.
 * @param {TestContext} context Test lifecycle restoring built-in module mocks.
 * @param {object} [options] Initial status content, watcher registration failure or provider display name.
 * @returns {object} Controllable watcher fixture.
 */
function createWatcherFixture(context, options = {})
{
    const statusPath = path.join(os.tmpdir(), 'prompt-progress-notification-test', 'status.jsonl');
    const calls = [];
    const reports = [];
    const finishes = [];
    const snapshots = [];
    const watcher = new EventEmitter();
    const terminal = { exitStatus: { code: 0 } };
    let content = options.content ?? '';
    let notify;
    let closeTerminal;
    let watcherCloses = 0;
    let listenerDisposals = 0;
    let activeReads = 0;
    let maximumReads = 0;
    const originalCloseRegistration = vscode.window.onDidCloseTerminal;

    /** @description Records disposal without relying on an operating-system watcher. */
    watcher.close = () =>
    {
        watcherCloses++;
        calls.push('watcher-close');
    };

    /**
     * @description Supplies explicitly queued snapshots before the latest retained file contents.
     * @param {string} requestedPath File to read.
     * @param {string} encoding Requested encoding.
     * @returns {Promise<string>} Captured status snapshot.
     */
    async function readSnapshot(requestedPath, encoding)
    {
        assert.equal(requestedPath, statusPath);
        assert.equal(encoding, 'utf8');
        calls.push('read');
        activeReads++;
        maximumReads = Math.max(maximumReads, activeReads);
        const snapshot = snapshots.length > 0 ? snapshots.shift() : content;
        try
        {
            if(snapshot instanceof Error)
            {
                throw snapshot;
            }

            return await snapshot;
        }
        finally
        {
            activeReads--;
            calls.push('read-done');
        }
    }

    /**
     * @description Registers the change callback before permitting the initial file read.
     * @param {string} directory Watched status directory.
     * @param {function} callback File notification callback.
     * @returns {EventEmitter} Mock file watcher.
     */
    function registerWatcher(directory, callback)
    {
        assert.equal(directory, path.dirname(statusPath));
        calls.push('watch');
        if(options.watchError)
        {
            throw options.watchError;
        }

        notify = callback;
        return watcher;
    }

    /**
     * @description Records cleanup so tests can verify final reads finish before removal.
     * @param {string} requestedPath Status file to remove.
     * @param {object} removalOptions Forced removal settings.
     * @returns {Promise<void>} Completed mock removal.
     */
    function removeStatus(requestedPath, removalOptions)
    {
        assert.equal(requestedPath, statusPath);
        assert.deepEqual(removalOptions, { force: true });
        calls.push('remove');
        return Promise.resolve();
    }

    /**
     * @description Captures terminal events and counts listener disposal.
     * @param {function} handler Terminal-close callback.
     * @returns {object} Mock subscription.
     */
    function registerTerminalClose(handler)
    {
        closeTerminal = handler;
        return { dispose()
        {
            listenerDisposals++;
            calls.push('listener-dispose');
        } };
    }

    const progress = {
        report: event => reports.push(event),
        finish: (error, message) => finishes.push({ error, message })
    };

    context.mock.method(filesystem, 'watch', registerWatcher);
    context.mock.method(filePromises, 'readFile', readSnapshot);
    context.mock.method(filePromises, 'rm', removeStatus);
    syncBuiltinESMExports();
    vscode.window.onDidCloseTerminal = registerTerminalClose;
    const monitor = watchPromptProgress(statusPath, progress, options.providerName);
    context.after(() =>
    {
        monitor.dispose();
        context.mock.restoreAll();
        syncBuiltinESMExports();
        vscode.window.onDidCloseTerminal = originalCloseRegistration;
    });

    return {
        monitor,
        terminal,
        watcher,
        statusPath,
        calls,
        reports,
        finishes,
        snapshots,
        get watcherCloses() { return watcherCloses; },
        get listenerDisposals() { return listenerDisposals; },
        get maximumReads() { return maximumReads; },
        get readCount() { return calls.filter(call => call === 'read').length; },
        set content(updated) { content = updated; },
        notify: (filename = path.basename(statusPath)) => notify('change', filename),
        closeTerminal: closed => closeTerminal(closed ?? terminal)
    };
}

test('watch registration precedes the initial read and unrelated file events are ignored', async context =>
{
    const fixture = createWatcherFixture(context, { content: statusRecord(PromptLifecycleState.Progress, 'Existing record') });
    const timeoutRegistration = context.mock.method(globalThis, 'setTimeout');
    fixture.monitor.attach(fixture.terminal);
    await flushReads();
    assert.ok(fixture.calls.indexOf('watch') < fixture.calls.indexOf('read'));
    assert.deepEqual(fixture.reports, [{ message: 'Existing record', completed: true }]);
    const initialReads = fixture.readCount;
    fixture.notify('unrelated.jsonl');
    await flushReads();
    assert.equal(fixture.readCount, initialReads);
    await fixture.closeTerminal({ exitStatus: { code: 1 } });
    assert.equal(fixture.readCount, initialReads);
    assert.equal(fixture.listenerDisposals, 0);

    fixture.content = statusRecord(PromptLifecycleState.Progress, 'Existing record') + statusRecord(PromptLifecycleState.Progress, 'Buffer filename');
    fixture.notify(Buffer.from(path.basename(fixture.statusPath)));
    await flushReads();
    fixture.content = statusRecord(PromptLifecycleState.Progress, 'Existing record') + statusRecord(PromptLifecycleState.Progress, 'Buffer filename') + statusRecord(PromptLifecycleState.Progress, 'Unknown filename');
    fixture.notify(null);
    await flushReads();
    assert.deepEqual(fixture.reports.map(event => event.message), [ 'Existing record', 'Buffer filename', 'Unknown filename' ]);
    assert.equal(timeoutRegistration.mock.callCount(), 0);
});

test('partial records and duplicate notifications are coalesced without duplicate processing', async context =>
{
    const first = statusRecord(PromptLifecycleState.Progress, 'First');
    const second = statusRecord(PromptLifecycleState.Progress, 'Second');
    const fixture = createWatcherFixture(context, { content: first + second.slice(0, -1) });
    fixture.monitor.attach(fixture.terminal);
    await flushReads();
    assert.deepEqual(fixture.reports.map(event => event.message), ['First']);
    fixture.notify();
    fixture.notify();
    fixture.notify();
    await flushReads();
    assert.deepEqual(fixture.reports.map(event => event.message), ['First']);
    const maximumCoalescedReads = 3;
    assert.ok(fixture.readCount <= maximumCoalescedReads);

    fixture.content = first + second;
    fixture.notify();
    fixture.notify();
    await flushReads();
    fixture.notify();
    await flushReads();
    assert.deepEqual(fixture.reports.map(event => event.message), [ 'First', 'Second' ]);
    assert.equal(fixture.maximumReads, 1);
    assert.equal(fixture.finishes.length, 0);
});

test('a change arriving during an asynchronous read schedules the latest snapshot serially', async context =>
{
    const fixture = createWatcherFixture(context);
    const pending = pendingRead();
    const first = statusRecord(PromptLifecycleState.Progress, 'Before read');
    fixture.snapshots.push(pending.promise);
    fixture.monitor.attach(fixture.terminal);
    await flushReads();
    fixture.content = first + statusRecord(PromptLifecycleState.Progress, 'During read');
    fixture.notify();
    fixture.notify();
    assert.equal(fixture.readCount, 1);
    pending.resolve(first);
    await flushReads();
    assert.deepEqual(fixture.reports.map(event => event.message), [ 'Before read', 'During read' ]);
    assert.equal(fixture.readCount, 2);
    assert.equal(fixture.maximumReads, 1);
});

test('missing files are tolerated and truncation or replacement restarts the JSONL cursor', async context =>
{
    const fixture = createWatcherFixture(context);
    fixture.snapshots.push(Object.assign(new Error('Temporarily absent'), { code: 'ENOENT' }));
    fixture.monitor.attach(fixture.terminal);
    await flushReads();
    assert.equal(fixture.finishes.length, 0);
    assert.equal(fixture.watcherCloses, 0);

    fixture.content = statusRecord(PromptLifecycleState.Progress, 'Old first') + statusRecord(PromptLifecycleState.Progress, 'Old second');
    fixture.notify();
    await flushReads();
    fixture.snapshots.push(Object.assign(new Error('Missing during replacement'), { code: 'ENOENT' }));
    fixture.notify();
    await flushReads();
    fixture.notify();
    await flushReads();
    assert.deepEqual(fixture.reports.map(event => event.message), [ 'Old first', 'Old second' ]);
    assert.equal(fixture.finishes.length, 0);
    fixture.content = statusRecord(PromptLifecycleState.Progress, 'Truncated');
    fixture.notify();
    await flushReads();
    fixture.content = statusRecord(PromptLifecycleState.Progress, 'Replaced with different first') + statusRecord(PromptLifecycleState.Progress, 'Replacement second');
    fixture.notify();
    await flushReads();
    assert.deepEqual(fixture.reports.map(event => event.message), [ 'Old first', 'Old second', 'Truncated', 'Replaced with different first', 'Replacement second' ]);
    assert.equal(fixture.finishes.length, 0);
});

test('started continues watching and completed closes the watcher while retaining final terminal cleanup', async context =>
{
    const started = statusRecord(PromptLifecycleState.Started, 'Started');
    const completed = statusRecord(PromptLifecycleState.Completed, 'Completed');
    const fixture = createWatcherFixture(context, { content: started });
    fixture.monitor.attach(fixture.terminal);
    await flushReads();
    assert.deepEqual(fixture.finishes, [{ error: undefined, message: 'Started' }]);
    assert.equal(fixture.watcherCloses, 0);
    fixture.content = started + completed;
    fixture.notify();
    await flushReads();
    assert.deepEqual(fixture.finishes, [ { error: undefined, message: 'Started' }, { error: undefined, message: 'Completed' } ]);
    assert.equal(fixture.watcherCloses, 1);
    assert.equal(fixture.listenerDisposals, 0);
    fixture.watcher.emit('error', new Error('Late error after completion'));
    assert.equal(fixture.finishes.length, 2);
    const completedReads = fixture.readCount;
    fixture.notify();
    await flushReads();
    assert.equal(fixture.readCount, completedReads);

    fixture.content = started + completed + statusRecord(PromptLifecycleState.Progress, 'Final diagnostic');
    await fixture.closeTerminal();
    assert.deepEqual(fixture.reports, [{ message: 'Final diagnostic', completed: true }]);
    assert.equal(fixture.finishes.length, 2);
    assert.equal(fixture.watcherCloses, 1);
    assert.equal(fixture.listenerDisposals, 1);
    assert.equal(fixture.calls.at(-1), 'remove');
    await fixture.closeTerminal();
    fixture.monitor.dispose();
    assert.equal(fixture.calls.filter(call => call === 'remove').length, 1);
    assert.equal(fixture.listenerDisposals, 1);
});

test('failed stops file watching and terminal closure retains the recorded failure once', async context =>
{
    const fixture = createWatcherFixture(context, { content: statusRecord(PromptLifecycleState.Failed, 'Startup failure') });
    fixture.monitor.attach(fixture.terminal);
    await flushReads();
    assert.equal(fixture.finishes[0].error.message, 'Startup failure');
    assert.equal(fixture.watcherCloses, 1);
    assert.equal(fixture.listenerDisposals, 0);
    fixture.terminal.exitStatus.code = 1;
    await fixture.closeTerminal();
    assert.equal(fixture.finishes.length, 1);
    assert.equal(fixture.listenerDisposals, 1);
    assert.equal(fixture.calls.at(-1), 'remove');
});

test('terminal closure flushes a missed change and ignores its incomplete final record', async context =>
{
    const fixture = createWatcherFixture(context);
    fixture.monitor.attach(fixture.terminal);
    await flushReads();
    fixture.content = statusRecord(PromptLifecycleState.Progress, 'Missed notification')
        + statusRecord(PromptLifecycleState.Completed, 'Completed before close')
        + statusRecord(PromptLifecycleState.Progress, 'Incomplete final record').slice(0, -1);
    await fixture.closeTerminal();
    assert.deepEqual(fixture.reports, [{ message: 'Missed notification', completed: true }]);
    assert.deepEqual(fixture.finishes, [{ error: undefined, message: 'Completed before close' }]);
    assert.equal(fixture.watcherCloses, 1);
    assert.equal(fixture.listenerDisposals, 1);
    assert.ok(fixture.calls.lastIndexOf('read-done') < fixture.calls.indexOf('remove'));
});

test('terminal closure waits for the active snapshot then forces a serialized final read before cleanup', async context =>
{
    const fixture = createWatcherFixture(context);
    const active = pendingRead();
    const final = pendingRead();
    fixture.snapshots.push(active.promise, final.promise);
    fixture.monitor.attach(fixture.terminal);
    await flushReads();
    fixture.notify();
    const closing = fixture.closeTerminal();
    await flushReads();
    assert.equal(fixture.readCount, 1);
    assert.ok(!fixture.calls.includes('remove'));
    const first = statusRecord(PromptLifecycleState.Progress, 'Active snapshot');
    active.resolve(first);
    await flushReads();
    assert.equal(fixture.readCount, 2);
    assert.ok(!fixture.calls.includes('remove'));
    final.resolve(first + statusRecord(PromptLifecycleState.Completed, 'Final snapshot'));
    await closing;
    assert.deepEqual(fixture.reports.map(event => event.message), ['Active snapshot']);
    assert.deepEqual(fixture.finishes, [{ error: undefined, message: 'Final snapshot' }]);
    assert.equal(fixture.maximumReads, 1);
    assert.equal(fixture.readCount, 2);
    assert.equal(fixture.calls.at(-1), 'remove');
});

test('nonzero terminal exit after started reports failure', async context =>
{
    const fixture = createWatcherFixture(context, { content: statusRecord(PromptLifecycleState.Started, 'Started') });
    fixture.monitor.attach(fixture.terminal);
    await flushReads();
    fixture.terminal.exitStatus.code = 1;
    await fixture.closeTerminal();
    assert.equal(fixture.finishes[0].message, 'Started');
    assert.match(fixture.finishes[1].error.message, /closed before successful completion.*exit code: 1/);
    assert.equal(fixture.listenerDisposals, 1);
});

test('terminal closure without lifecycle status reports failure even with a zero exit code', async context =>
{
    const fixture = createWatcherFixture(context);
    fixture.monitor.attach(fixture.terminal);
    await fixture.closeTerminal();
    assert.equal(fixture.finishes.length, 1);
    assert.match(fixture.finishes[0].error.message, /closed before successful completion.*exit code: 0/);
    assert.equal(fixture.calls.at(-1), 'remove');
});

test('watch registration failure retains diagnostics and terminal-close cleanup', async context =>
{
    const fixture = createWatcherFixture(context, { watchError: new Error('Notifications unavailable') });
    fixture.monitor.attach(fixture.terminal);
    await flushReads();
    assert.equal(fixture.finishes.length, 1);
    assert.match(fixture.finishes[0].error.message, /Notifications unavailable/);
    assert.equal(fixture.readCount, 0);
    assert.equal(fixture.listenerDisposals, 0);
    await fixture.closeTerminal();
    assert.equal(fixture.finishes.length, 1);
    assert.equal(fixture.calls.at(-1), 'remove');
    fixture.monitor.dispose();
    assert.equal(fixture.listenerDisposals, 1);
});

test('watch and terminal failures use the supplied provider display name', async context =>
{
    const fixture = createWatcherFixture(context, {
        providerName: 'Example Provider',
        watchError: new Error('Notifications unavailable')
    });

    fixture.monitor.attach(fixture.terminal);
    await flushReads();
    assert.equal(fixture.finishes[0].error.message, 'Could not watch Example Provider startup progress: Notifications unavailable');
    fixture.terminal.exitStatus.code = 1;
    await fixture.closeTerminal();
    assert.match(fixture.finishes.at(-1).error.message, /^Example Provider terminal closed before successful completion.*exit code: 1/);
    assert.equal(fixture.listenerDisposals, 1);
    assert.equal(fixture.calls.at(-1), 'remove');
});

test('watcher errors close notifications and terminal closure disposes remaining resources once', async context =>
{
    const fixture = createWatcherFixture(context);
    fixture.monitor.attach(fixture.terminal);
    await flushReads();
    fixture.watcher.emit('error', new Error('Directory disappeared'));
    await flushReads();
    assert.equal(fixture.finishes.length, 1);
    assert.match(fixture.finishes[0].error.message, /Directory disappeared/);
    assert.deepEqual(fixture.reports, []);
    assert.equal(fixture.watcherCloses, 1);
    assert.equal(fixture.listenerDisposals, 0);
    await fixture.closeTerminal();
    assert.equal(fixture.finishes.length, 1);
    assert.equal(fixture.listenerDisposals, 1);
    fixture.monitor.dispose();
    assert.equal(fixture.watcherCloses, 1);
});

test('watcher failure during a read retains startup status and a subsequent nonzero terminal failure', async context =>
{
    const fixture = createWatcherFixture(context);
    const pending = pendingRead();
    fixture.snapshots.push(pending.promise);
    fixture.monitor.attach(fixture.terminal);
    await flushReads();
    fixture.watcher.emit('error', new Error('Watcher lost connection'));
    const started = statusRecord(PromptLifecycleState.Started, 'Started while reading');
    fixture.content = started;
    pending.resolve(started);
    await flushReads();
    assert.match(fixture.finishes[0].error.message, /Watcher lost connection/);
    assert.deepEqual(fixture.finishes[1], { error: undefined, message: 'Started while reading' });
    assert.equal(fixture.watcherCloses, 1);
    fixture.watcher.emit('error', new Error('Late watcher error'));
    assert.equal(fixture.finishes.length, 2);
    fixture.terminal.exitStatus.code = 1;
    await fixture.closeTerminal();
    assert.match(fixture.finishes.at(-1).error.message, /closed before successful completion.*exit code: 1/);
    assert.equal(fixture.listenerDisposals, 1);
    assert.equal(fixture.calls.at(-1), 'remove');
});

test('unreadable status snapshots stop notifications and retain terminal-close cleanup', async context =>
{
    const fixture = createWatcherFixture(context);
    fixture.snapshots.push(Object.assign(new Error('Permission denied'), { code: 'EACCES' }));
    fixture.monitor.attach(fixture.terminal);
    await flushReads();
    assert.equal(fixture.finishes.length, 1);
    assert.match(fixture.finishes[0].error.message, /Could not read Prompt startup progress.*Permission denied/);
    assert.equal(fixture.watcherCloses, 1);
    assert.equal(fixture.listenerDisposals, 0);
    await fixture.closeTerminal();
    assert.equal(fixture.finishes.length, 1);
    assert.equal(fixture.listenerDisposals, 1);
});

test('a final read failure still releases the watcher, terminal listener and status file', async context =>
{
    const fixture = createWatcherFixture(context);
    fixture.monitor.attach(fixture.terminal);
    await flushReads();
    fixture.snapshots.push(new Error('Final read unavailable'));
    await fixture.closeTerminal();
    assert.equal(fixture.finishes.length, 1);
    assert.match(fixture.finishes[0].error.message, /Final read unavailable/);
    assert.equal(fixture.watcherCloses, 1);
    assert.equal(fixture.listenerDisposals, 1);
    assert.equal(fixture.calls.at(-1), 'remove');
});

test('malformed complete JSONL records fail once while incomplete JSON is left pending', async context =>
{
    const fixture = createWatcherFixture(context, { content: '{incomplete' });
    fixture.monitor.attach(fixture.terminal);
    await flushReads();
    assert.equal(fixture.finishes.length, 0);
    fixture.content = '{malformed}\n';
    fixture.notify();
    await flushReads();
    assert.equal(fixture.finishes.length, 1);
    assert.match(fixture.finishes[0].error.message, /Could not read Prompt startup progress/);
    assert.equal(fixture.watcherCloses, 1);
    assert.equal(fixture.listenerDisposals, 0);
    fixture.content = '';
    await fixture.closeTerminal();
    assert.equal(fixture.listenerDisposals, 1);
});

test('explicit disposal cancels queued and in-flight reads and is idempotent', async context =>
{
    const fixture = createWatcherFixture(context);
    const pending = pendingRead();
    fixture.snapshots.push(pending.promise);
    fixture.monitor.attach(fixture.terminal);
    await flushReads();
    fixture.notify();
    fixture.monitor.dispose();
    fixture.monitor.dispose();
    pending.resolve(statusRecord(PromptLifecycleState.Completed, 'Canceled completion'));
    await flushReads();
    fixture.notify();
    await fixture.closeTerminal();
    assert.deepEqual(fixture.reports, []);
    assert.deepEqual(fixture.finishes, []);
    assert.equal(fixture.readCount, 1);
    assert.equal(fixture.watcherCloses, 1);
    assert.equal(fixture.listenerDisposals, 1);
    assert.ok(!fixture.calls.includes('remove'));
});

/**
 * @description Bounds an actual local-file notification wait without polling the filesystem.
 * @param {Promise<string>} notification Expected notification result.
 * @returns {Promise<string>} Notification or a test timeout failure.
 */
async function waitForNotification(notification)
{
    const timeoutMilliseconds = 5000;
    let timeout;
    const deadline = new Promise((resolve, reject) =>
    {
        timeout = setTimeout(() => reject(new Error('Local file notification timed out')), timeoutMilliseconds);
    });

    try
    {
        return await Promise.race([ notification, deadline ]);
    }
    finally
    {
        clearTimeout(timeout);
    }
}

test('actual local directory notifications observe appended and replaced files and final-close diagnostics', async context =>
{
    const directory = await filePromises.mkdtemp(path.join(os.tmpdir(), 'prompt-progress-watch-'));
    const statusPath = path.join(directory, 'status.jsonl');
    const initial = pendingRead();
    const appended = pendingRead();
    const completed = pendingRead();
    const reports = [];
    const finishes = [];
    const originalRegistration = vscode.window.onDidCloseTerminal;
    let closeTerminal;
    const progress = {
        report(event)
        {
            reports.push(event.message);
            if(event.message === 'Initial')
            {
                initial.resolve(event.message);
            }
            else if(event.message === 'Appended')
            {
                appended.resolve(event.message);
            }
        },
        finish(error, message)
        {
            finishes.push({ error, message });
            completed.resolve(message);
        }
    };

    vscode.window.onDidCloseTerminal = handler =>
    {
        closeTerminal = handler;
        return { dispose() {} };
    };

    const monitor = watchPromptProgress(statusPath, progress);
    context.after(async () =>
    {
        monitor.dispose();
        vscode.window.onDidCloseTerminal = originalRegistration;
        assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir()));
        await filePromises.rm(directory, { recursive: true, force: true });
    });

    const terminal = { exitStatus: { code: 0 } };
    await filePromises.writeFile(statusPath, statusRecord(PromptLifecycleState.Progress, 'Initial'));
    monitor.attach(terminal);
    await waitForNotification(initial.promise);
    const appendedRecord = statusRecord(PromptLifecycleState.Progress, 'Appended');
    await filePromises.appendFile(statusPath, appendedRecord.slice(0, -1));
    await filePromises.appendFile(statusPath, '\n');
    await waitForNotification(appended.promise);
    const replacement = path.join(directory, 'replacement.jsonl');
    await filePromises.writeFile(replacement, statusRecord(PromptLifecycleState.Progress, 'Replacement') + statusRecord(PromptLifecycleState.Completed, 'Completed'));
    await filePromises.rm(statusPath);
    await filePromises.rename(replacement, statusPath);
    await waitForNotification(completed.promise);
    await filePromises.appendFile(statusPath, statusRecord(PromptLifecycleState.Progress, 'After completion'));
    await closeTerminal(terminal);
    assert.deepEqual(reports, [ 'Initial', 'Appended', 'Replacement', 'After completion' ]);
    assert.deepEqual(finishes, [{ error: undefined, message: 'Completed' }]);
    await assert.rejects(filePromises.stat(statusPath), { code: 'ENOENT' });
});
