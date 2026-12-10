import { featureErrorSummary } from '#SRC/Features/FeatureErrors.js';
import { Script } from 'node:vm';
import { FeatureWorkspaceCommands } from '#SRC/Features/FeatureWorkspaceCommands.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { FeatureWorkspaceProgress, featureProgressHtml } from '#SRC/Features/FeatureWorkspaceProgress.js';
import { FeatureWorkspaceService } from '#SRC/Features/FeatureWorkspaceService.js';

/** @import { TestContext } from 'node:test' */

test('progress retains early events, counts completed steps and preserves failure details', context =>
{
    let receive;
    let close;
    let changeViewState;
    const snapshots = [];
    let reopen;
    let statusDisposed = false;
    const statusBar = { show() {}, dispose()
    {
        statusDisposed = true;
    } };
    vscode.window.createStatusBarItem = () => statusBar;
    vscode.commands.registerCommand = (command, handler) =>
    {
        reopen = handler;
        return { dispose() {} };
    };

    const panel = {
        visible: true,
        webview: {
            html: '',
            postMessage(state)
            {
                if(!panel.visible)
                {
                    return Promise.resolve(false);
                }

                snapshots.push(structuredClone(state));
                return Promise.resolve(true);
            },
            onDidReceiveMessage(handler)
            {
                receive = handler;
                return { dispose() {} };
            }
        },
        onDidChangeViewState(handler)
        {
            changeViewState = handler;
            return { dispose() {} };
        },
        onDidDispose(handler)
        {
            close = handler;
            return { dispose() {} };
        },
        dispose() { close(); }
    };
    vscode.window.createWebviewPanel = (viewType, title, column, options) =>
    {
        assert.equal(options.retainContextWhenHidden, true);
        return panel;
    };

    context.after(() =>
    {
        delete vscode.window.createWebviewPanel;
        delete vscode.window.createStatusBarItem;
        delete vscode.commands.registerCommand;
    });
    const plan = { name: 'test', mode: 'stream', destination: '//LGD/Imagine-Features/test', client: 'Imagine-test', root: 'C:/features/test', scopes: [{}] };
    const progress = new FeatureWorkspaceProgress(plan);
    progress.report({ message: 'Create stream' });
    progress.report({ message: 'Stream created', completed: true });
    receive({ action: 'ready' });
    assert.equal(snapshots.at(-1).completed, 1);
    assert.equal(snapshots.at(-1).total, 6);
    assert.equal(snapshots.at(-1).entries.length, 2);
    const started = progress.state.started;
    panel.visible = false;
    changeViewState({ webviewPanel: panel });
    progress.report({ message: 'Downloaded while hidden', completed: true });
    panel.visible = true;
    changeViewState({ webviewPanel: panel });
    assert.equal(snapshots.at(-1).reset, true);
    assert.equal(snapshots.at(-1).entries.length, 3);
    assert.equal(snapshots.at(-1).completed, 2);
    assert.equal(snapshots.at(-1).started, started);
    assert.equal(snapshots.at(-1).message, 'Downloaded while hidden');
    receive({ action: 'close' });
    assert.equal(progress.closed, true);
    assert.equal(statusDisposed, false);
    const hiddenCount = snapshots.length;
    progress.report({ message: 'Still downloading after Hide progress' });
    assert.equal(snapshots.length, hiddenCount);
    reopen();
    receive({ action: 'ready' });
    assert.equal(snapshots.at(-1).entries.length, 4);
    assert.equal(snapshots.at(-1).started, started);
    assert.equal(snapshots.at(-1).message, 'Still downloading after Hide progress');
    receive({ action: 'close' });
    progress.finish(new Error('Download failed'));
    assert.equal(statusDisposed, false);
    assert.match(statusBar.text, /error/);
    reopen();
    receive({ action: 'ready' });
    assert.equal(snapshots.at(-1).completed, 2);
    assert.equal(snapshots.at(-1).entries.length, 5);
    assert.equal(snapshots.at(-1).finished, true);
    assert.equal(snapshots.at(-1).failed, true);
    assert.match(snapshots.at(-1).message, /Download failed/);
    receive({ action: 'close' });
    assert.equal(statusDisposed, true);
    const count = snapshots.length;
    progress.report({ message: 'Operation continues after hiding' });
    assert.equal(snapshots.length, count);
    const recovery = new FeatureWorkspaceProgress(plan, true);
    assert.equal(recovery.state.total, 3);
    recovery.finish();
    assert.equal(recovery.state.completed, 3);
    assert.equal(recovery.closed, false);
    assert.ok(recovery.panel);
    receive({ action: 'close' });
    assert.equal(recovery.closed, true);
    const html = featureProgressHtml();
    assert.ok(html.indexOf('id="log"') < html.indexOf('id="progress"'));
});

test('setup reports start and successful completion without completing failed steps', async () =>
{
    const service = new FeatureWorkspaceService('unused');
    service.save = async () => {};

    const events = [];
    service.onProgress = event => events.push(event);
    const plan = { root: 'C:/feature', steps: [] };
    await service.runSetupStep(plan, { name: 'reserve-directory', run: async () => {} });
    assert.deepEqual(events.map(event => event.completed), [ false, true ]);
    await assert.rejects(service.runSetupStep(plan, { name: 'failing-step', run: () => Promise.reject(new Error('failure')) }), /failure/);
    assert.equal(events.at(-1).completed, false);
    assert.deepEqual(plan.steps, ['reserve-directory']);
});

test('sync file activity is reported while the scope remains in progress', async () =>
{
    const service = new FeatureWorkspaceService('unused');
    service.save = async () => {};

    const events = [];
    service.onProgress = event => events.push(event);
    const perforce = {
        runPerforceCommand(args, options)
        {
            if(args[0] === 'sync')
            {
                options.onRecord({ action: 'added', clientFile: 'C:/feature/file.txt' });
                assert.equal(events.at(-1).completed, false);
            }

            return Promise.resolve([]);
        }
    };
    await service.syncAndVerify({ mode: 'stream', root: 'C:/feature', steps: [], scopes: [{ target: '//depot/feature', local: 'C:/feature' }] }, perforce);
    assert.ok(events.some(event => event.message.includes('file.txt')));
    assert.equal(events.filter(event => event.completed).length, 1);
});

/**
 * @description Captures progress controls and state without a running editor.
 * @param {TestContext} context Test lifecycle.
 * @returns {object} Captured view messages and handlers.
 */
function captureProgress(context)
{
    let receive;
    let close;
    const snapshots = [];
    const notifications = [];
    const panel = {
        webview: {
            postMessage(state)
            {
                snapshots.push(structuredClone(state));
                return Promise.resolve(true);
            },
            onDidReceiveMessage(handler)
            {
                receive = handler;
                return { dispose() {} };
            }
        },
        onDidChangeViewState() { return { dispose() {} }; },
        onDidDispose(handler)
        {
            close = handler;
            return { dispose() {} };
        },
        dispose() { close(); }
    };
    const originalRegistration = vscode.commands.registerCommand;
    vscode.window.createWebviewPanel = () => panel;
    vscode.window.createStatusBarItem = () => ({ show() {}, dispose() {} });
    vscode.window.showErrorMessage = message => Promise.resolve(notifications.push(message));
    vscode.commands.registerCommand = () => ({ dispose() {} });
    context.after(() =>
    {
        delete vscode.window.createWebviewPanel;
        delete vscode.window.createStatusBarItem;
        delete vscode.window.showErrorMessage;
        vscode.commands.registerCommand = originalRegistration;
    });
    return { snapshots, notifications, receive: message => receive(message) };
}

test('pause finishes the active step and blocks the next step until Resume', async context =>
{
    const view = captureProgress(context);
    const plan = { name: 'test', mode: 'stream', scopes: [], steps: [] };
    const progress = new FeatureWorkspaceProgress(plan);
    context.after(() => progress.dispose());
    progress.enableControls(async () => {});
    const service = new FeatureWorkspaceService('unused');
    service.save = async () => {};

    service.beforeSetupStep = () => progress.waitIfPaused();
    let finishStep;
    const pendingStep = new Promise(resolve =>
    {
        finishStep = resolve;
    });
    let startedStep;
    const started = new Promise(resolve =>
    {
        startedStep = resolve;
    });
    const first = service.runSetupStep(plan, { name: 'first', run: () =>
    {
        startedStep();
        return pendingStep;
    } });
    await started;
    view.receive({ action: 'pause' });
    assert.equal(progress.state.pauseRequested, true);
    assert.equal(progress.state.paused, false);
    finishStep();
    await first;
    let secondRan = false;
    const second = service.runSetupStep(plan, { name: 'second', run: () =>
    {
        secondRan = true;

        return Promise.resolve();
    } });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(plan.steps, ['first']);
    assert.equal(secondRan, false);
    assert.equal(progress.state.paused, true);
    view.receive({ action: 'close' });
    assert.equal(progress.state.paused, true);
    progress.show();
    view.receive({ action: 'pause' });
    await second;
    assert.equal(secondRan, true);
    assert.equal(progress.state.paused, false);
    assert.deepEqual(plan.steps, [ 'first', 'second' ]);
});

test('Retry is available after failure and ignores duplicate clicks during an attempt', async context =>
{
    const view = captureProgress(context);
    const progress = new FeatureWorkspaceProgress({ name: 'test', mode: 'stream', scopes: [] });
    context.after(() => progress.dispose());
    let finishRetry;
    const pending = new Promise(resolve =>
    {
        finishRetry = resolve;
    });
    let retries = 0;
    progress.enableControls(async () =>
    {
        retries++;
        progress.restart();
        await pending;
        progress.finish();
    });
    await view.receive({ action: 'retry' });
    assert.equal(retries, 0);
    progress.finish(new Error('Another feature operation holds the lock'));
    assert.equal(view.snapshots.at(-1).controlsEnabled, true);
    assert.equal(view.snapshots.at(-1).failed, true);
    const attempt = view.receive({ action: 'retry' });
    await view.receive({ action: 'retry' });
    assert.equal(retries, 1);
    assert.equal(progress.state.retrying, true);
    finishRetry();
    await attempt;
    assert.equal(progress.state.failed, false);
    assert.equal(progress.state.finished, true);
    assert.equal(progress.state.retrying, false);
    assert.ok(progress.state.entries.some(entry => entry.includes('holds the lock')));
});

test('force delete is available only after a failed retirement and ignores duplicate clicks', async context =>
{
    const view = captureProgress(context);
    const progress = new FeatureWorkspaceProgress({ name: 'test', mode: 'stream', scopes: [] }, false, 'retire');
    context.after(() => progress.dispose());
    let finishForce;
    const pending = new Promise(resolve =>
    {
        finishForce = resolve;
    });
    let forceDeletes = 0;
    progress.enableForceDelete(async () =>
    {
        forceDeletes++;
        progress.restart('Force deleting feature');
        await pending;
        progress.finish();
    });
    await view.receive({ action: 'force-delete' });
    assert.equal(forceDeletes, 0);
    progress.finish(new Error('Offline files remain'));
    assert.equal(view.snapshots.at(-1).forceEnabled, true);
    const attempt = view.receive({ action: 'force-delete' });
    await view.receive({ action: 'force-delete' });
    assert.equal(forceDeletes, 1);
    assert.equal(progress.state.forceDeleting, true);
    finishForce();
    await attempt;
    assert.equal(progress.state.failed, false);
    assert.equal(progress.state.forceDeleting, false);
});

test('rejected retries leave the failure view available and explain the rejection', async context =>
{
    const view = captureProgress(context);
    const progress = new FeatureWorkspaceProgress({ name: 'test', mode: 'stream', scopes: [] });
    context.after(() => progress.dispose());
    progress.enableControls(() => Promise.reject(new Error('Another feature operation is running')));
    progress.finish(new Error('Initial failure'));
    await view.receive({ action: 'retry' });
    assert.match(view.notifications[0], /Another feature operation/);
    assert.equal(progress.state.finished, true);
    assert.equal(progress.state.failed, true);
    assert.equal(progress.state.retrying, false);
});

test('progress scripts parse and provide Retry and Pause controls', () =>
{
    const html = featureProgressHtml();
    const script = html.match(/<script nonce="[^"]+">(?<source>[\s\S]*)<\/script>/).groups.source;
    assert.doesNotThrow(() => new Script(script));
    assert.match(html, /id="retry" hidden>Retry/);
    assert.match(html, /id="forceDelete" hidden>Force delete/);
    assert.match(html, /id="pause" hidden>Pause/);
});

test('failed creation retries in the same view and opens the recovered workspace', async context =>
{
    const view = captureProgress(context);
    vscode.workspace.isTrusted = true;
    context.after(() =>
    {
        delete vscode.workspace.isTrusted;
    });
    const controller = Object.create(FeatureWorkspaceCommands.prototype);
    const plan = { name: 'test', mode: 'stream', scopes: [], baseline: 261 };
    const workspace = { ...plan, state: 'ready', workspaceFile: 'C:/test.code-workspace' };
    const service = new FeatureWorkspaceService('unused');
    let retried = 0;
    service.retry = current =>
    {
        assert.equal(current, plan);
        retried++;
        return Promise.resolve(workspace);
    };

    controller.service = service;
    controller.busy = true;
    let opened;
    controller.open = current =>
    {
        opened = current;

        return Promise.resolve();
    };

    await assert.rejects(controller.runFeatureSetup(plan, () => Promise.reject(new Error('Stale lock'))), /Stale lock/);
    assert.equal(service.beforeSetupStep, undefined);
    assert.equal(service.onProgress, undefined);
    await view.receive({ action: 'retry' });
    assert.equal(retried, 0);
    assert.match(view.notifications[0], /no other running feature operation/);
    controller.busy = false;
    await view.receive({ action: 'retry' });
    assert.equal(retried, 1);
    assert.equal(opened, workspace);
    assert.equal(controller.busy, false);
    assert.equal(service.beforeSetupStep, undefined);
    assert.equal(service.onProgress, undefined);
    assert.equal(view.snapshots.at(-1).failed, false);
    assert.equal(view.snapshots.at(-1).finished, true);
    view.receive({ action: 'close' });
});


test('large command failures keep status concise and retain red details when the log is replayed', context =>
{
    const view = captureProgress(context);
    const progress = new FeatureWorkspaceProgress({ name: 'test', mode: 'stream', scopes: [] });
    context.after(() => progress.dispose());
    const failure = new Error(`Build FAILED\n${'Compiler diagnostics\n'.repeat(500)}`);
    failure.command = 'powershell.exe -File Build-Windows.ps1';
    const wrapped = new Error(`${failure.message}\nSetup progress was saved.`, { cause: failure });
    progress.report({ message: 'Starting build', completed: true });
    progress.finish(wrapped);
    assert.equal(progress.state.message, 'An exception occurred while running powershell.exe -File Build-Windows.ps1. See the progress log for details.');
    assert.equal(featureErrorSummary(wrapped), progress.state.message);
    assert.ok(progress.state.entries.at(-1).includes(failure.message));
    assert.deepEqual(progress.state.entryErrors, [ false, true ]);
    view.receive({ action: 'ready' });
    assert.deepEqual(view.snapshots.at(-1).entryErrors, [ false, true ]);
    assert.equal(view.snapshots.at(-1).entries.length, 2);
    assert.match(featureProgressHtml(), /entry.className = 'error'/);
    assert.match(featureProgressHtml(), /entry.textContent = text/);
});
