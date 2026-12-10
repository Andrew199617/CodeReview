import { featureErrorSummary } from '#SRC/Features/FeatureErrors.js';
import * as vscode from 'vscode';
import { randomUUID } from 'node:crypto';

/** @import { FeatureWorkspaceSetup } from '#SRC/Features/FeatureWorkspaceService.js' */

/**
 * @typedef {object} FeatureProgressState
 * @property {string} title Current title value.
 * @property {string} details Current details value.
 * @property {string[]} entries Current entries value.
 * @property {boolean[]} entryErrors Current entryErrors value.
 * @property {string} message Current message value.
 * @property {number} total Current total value.
 * @property {number} completed Current completed value.
 * @property {number} started Current started value.
 * @property {boolean} finished Current finished value.
 * @property {boolean} failed Current failed value.
 * @property {boolean} controlsEnabled Current controlsEnabled value.
 * @property {boolean} retrying Current retrying value.
 * @property {boolean} forceEnabled Current forceEnabled value.
 * @property {boolean} forceDeleting Current forceDeleting value.
 * @property {boolean} pauseRequested Current pauseRequested value.
 * @property {boolean} paused Current paused value.
 */

/** @description Minimum interval between batches of file activity sent to the progress view. */
const PROGRESS_UPDATE_INTERVAL_MS = 100;

/** @description Setup steps for a sparse stream that inherits the whole parent view: stream, client and one sync. */
const INHERITED_PARENT_SETUP_STEPS = 3;


/**
 * @description Builds a progress view with a scrolling activity log above a step progress bar.
 * @returns {string} Self-contained VS Code themed progress form.
 */
export function featureProgressHtml()
{
    const nonce = randomUUID();
    return `<!DOCTYPE html><html><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<style>
body { font: var(--vscode-font-size) var(--vscode-font-family); color: var(--vscode-foreground); background: var(--vscode-editor-background); margin: 0; padding: 24px; box-sizing: border-box; height: 100vh; }
main { max-width: 1100px; margin: auto; height: 100%; display: flex; flex-direction: column; gap: 14px; }
h1 { font-size: 22px; margin: 0; } #details { white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.5; color: var(--vscode-descriptionForeground); }
#log { flex: 1; min-height: 180px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; padding: 14px; font-family: var(--vscode-editor-font-family, monospace); line-height: 1.6; color: var(--vscode-foreground); background: var(--vscode-textCodeBlock-background); border: 1px solid var(--vscode-widget-border, #80808055); }
#current { overflow-wrap: anywhere; line-height: 1.5; } .bar { display: flex; gap: 16px; align-items: center; } progress { flex: 1; width: 100%; height: 20px; accent-color: var(--vscode-progressBar-background); }
.footer { display: flex; align-items: center; justify-content: space-between; gap: 16px; color: var(--vscode-descriptionForeground); }
button { padding: 8px 16px; border: 0; font: inherit; color: var(--vscode-button-foreground); background: var(--vscode-button-background); cursor: pointer; }
#forceDelete { color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); }
.error { color: var(--vscode-errorForeground); }
[hidden] { display: none !important; }
button:disabled { opacity: .6; cursor: wait; }
.actions { display: flex; gap: 10px; }
</style></head><body><main>
<h1 id="title">Creating feature workspace</h1><div id="details"></div>
<div id="log" role="region" tabindex="0" aria-label="Setup activity log"></div>
<div id="current" role="status" aria-live="polite">Starting…</div>
<div class="bar"><progress id="progress" value="0" max="1" aria-label="Completed setup steps"></progress><span id="count">0 steps</span></div>
<div id="pauseStatus" role="status" aria-live="polite"></div>
<div class="footer"><span id="elapsed">0s elapsed</span><div class="actions"><button id="retry" hidden>Retry</button><button id="forceDelete" hidden>Force delete</button><button id="pause" hidden>Pause</button><button id="close">Hide progress</button></div></div>
</main><script nonce="${nonce}">
const vscode = acquireVsCodeApi();
const log = document.getElementById('log');
let started = Date.now();
let finished = false;
window.addEventListener('message', event => {
    const state = event.data;
    const follow = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
    document.getElementById('title').textContent = state.title;
    document.getElementById('details').textContent = state.details;
    if (state.reset) { log.replaceChildren(); }
    state.entries.forEach((text, index) => {
        const entry = document.createElement('div');
        entry.textContent = text;
        if (state.entryErrors?.[index]) { entry.className = 'error'; }
        log.append(entry);
    });
    if (follow || state.failed) { log.scrollTop = log.scrollHeight; }
    document.getElementById('current').textContent = state.message;
    document.getElementById('current').className = state.failed ? 'error' : '';
    document.getElementById('progress').max = state.total;
    document.getElementById('progress').value = state.completed;
    document.getElementById('count').textContent = state.completed + ' / ' + state.total + ' steps';
    document.getElementById('close').textContent = state.finished ? 'Close' : 'Hide progress';
    document.getElementById('retry').hidden = !state.controlsEnabled || !state.finished || !state.failed;
    document.getElementById('retry').disabled = state.retrying;
    const forceDelete = document.getElementById('forceDelete');
    forceDelete.hidden = !state.forceEnabled || !state.finished || !state.failed;
    forceDelete.disabled = state.forceDeleting;
    const pause = document.getElementById('pause');
    pause.hidden = !state.controlsEnabled || state.finished;
    pause.textContent = state.pauseRequested ? 'Resume' : 'Pause';
    const pauseStatus = document.getElementById('pauseStatus');
    pauseStatus.textContent = '';
    if (state.paused) { pauseStatus.textContent = 'Paused. Select Resume to continue. This operation keeps the feature registry reserved.'; }
    else if (state.pauseRequested) { pauseStatus.textContent = 'Pause requested. Waiting for the current step to finish safely…'; }
    started = state.started;
    finished = state.finished;
});
setInterval(() => { if (!finished) { document.getElementById('elapsed').textContent = Math.floor((Date.now() - started) / 1000) + 's elapsed'; } }, 1000);
document.getElementById('close').addEventListener('click', () => vscode.postMessage({ action: 'close' }));
document.getElementById('retry').addEventListener('click', () => vscode.postMessage({ action: 'retry' }));
document.getElementById('forceDelete').addEventListener('click', () => vscode.postMessage({ action: 'force-delete' }));
document.getElementById('pause').addEventListener('click', () => vscode.postMessage({ action: 'pause' }));
vscode.postMessage({ action: 'ready' });
</script></body></html>`;
}

/** @description Tracks setup activity in a separate progress form without controlling the operation lifetime. */
export class FeatureWorkspaceProgress
{
    /**
     * @description Opens the activity log and calculates the expected setup step count.
     * @param {FeatureWorkspaceSetup} plan Feature being created or recovered.
     * @param {boolean} [recovery] Whether this is a resumed download.
     * @param {string} [operation] Creation, retirement or task execution.
     */
    constructor(plan, recovery = false, operation = 'create')
    {
        /** @type {vscode.WebviewPanel | undefined} */
        this.panel = undefined;

        /** @type {string} */
        this.panelTitle = `Feature: ${plan.name}`;

        /** @type {boolean} */
        this.closed = true;

        /** @type {vscode.Disposable[]} */
        this.subscriptions = [];

        /** @type {ReturnType<typeof setTimeout> | undefined} */
        this.updateTimer = undefined;

        /** @type {number} */
        this.sentEntries = 0;

        /** @type {string} */
        this.operation = operation;

        /** @type {function(): Promise<void> | undefined} */
        this.onRetry = undefined;

        /** @type {function(): Promise<void> | undefined} */
        this.onForceDelete = undefined;

        /** @type {function(): void | undefined} */
        this.resumePending = undefined;
        let total = plan.scopes.length + 2;
        if(plan.mode === 'stream' && plan.inheritParentPaths)
        {
            total = INHERITED_PARENT_SETUP_STEPS;
        }

        if(!recovery)
        {
            total += 2;
            if(plan.mode !== 'classic')
            {
                total++;
            }

            if(plan.mode !== 'stream')
            {
                total += plan.scopes.length;
            }
        }

        /**
         * @description Current log and progress snapshot retained until the webview is ready.
         * @type {FeatureProgressState}
         */
        this.state = {
            title: `Creating ${plan.name}`, details: `Stream or branch: ${plan.destination}\nClient: ${plan.client}\nLocal folder: ${plan.root}`,
            entries: [], entryErrors: [], message: 'Starting…', total, completed: 0, started: Date.now(), finished: false, failed: false,
            controlsEnabled: false, retrying: false, forceEnabled: false, forceDeleting: false, pauseRequested: false, paused: false
        };
        if(recovery)
        {
            this.state.title = `Recovering ${plan.name}`;
        }

        if(operation === 'retire')
        {
            this.state.title = `Retiring ${plan.name}`;
            this.state.total = 4;
        }

        if(operation === 'tasks')
        {
            this.state.title = `Preparing ${plan.name}`;
            this.state.total = Math.max(1, plan.setupTasks?.length || 0);
        }

        if(operation === 'codex')
        {
            this.state.title = `Starting Codex: ${plan.name}`;
            this.state.total = 7;
        }

        if(operation === 'create')
        {
            this.state.total += plan.setupTasks?.length || 0;
            if(plan.seedLocal)
            {
                this.state.total++;
            }

            if(plan.excludeUnsubmitted === false)
            {
                this.state.total++;
            }
        }

        const command = `perforce.features.progress.${randomUUID()}`;

        /** @type {vscode.Disposable} */
        this.showCommand = vscode.commands.registerCommand(command, () => this.show());

        /** @type {vscode.StatusBarItem} */
        this.statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left);
        this.statusBar.text = `$(sync~spin) ${plan.name}: Show progress`;
        this.statusBar.tooltip = 'Show feature workspace progress and activity log';
        this.statusBar.command = command;
        this.statusBar.show();
        this.show();
    }

    /** @description Opens or reveals the progress form with its retained activity. */
    show()
    {
        if(this.panel)
        {
            this.panel.reveal(vscode.ViewColumn.Active);
            return;
        }

        const panelOptions = { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [] };
        this.panel = vscode.window.createWebviewPanel('perforce.featureProgress', this.panelTitle, vscode.ViewColumn.Active, panelOptions);
        this.closed = false;
        this.subscriptions.push(this.panel.webview.onDidReceiveMessage(message =>
        {
            if(message?.action === 'ready')
            {
                this.publish(true);
            }

            if(message?.action === 'close')
            {
                this.panel.dispose();
            }

            if(message?.action === 'pause')
            {
                this.togglePause();
            }

            if(message?.action === 'retry')
            {
                return this.retry();
            }

            if(message?.action === 'force-delete')
            {
                return this.forceDelete();
            }
        }));

        this.subscriptions.push(this.panel.onDidChangeViewState(event =>
        {
            if(event.webviewPanel.visible)
            {
                this.publish(true);
            }
        }));

        this.subscriptions.push(this.panel.onDidDispose(() =>
        {
            this.releasePanel();
            if(this.state.finished)
            {
                this.dispose();
            }
        }));

        this.panel.webview.html = featureProgressHtml();
    }

    /** @description Releases a hidden form while retaining its operation and reopening control. */
    releasePanel()
    {
        this.closed = true;
        this.panel = undefined;
        clearTimeout(this.updateTimer);
        this.updateTimer = undefined;
        for(const subscription of this.subscriptions)
        {
            subscription.dispose();
        }

        this.subscriptions = [];
    }

    /**
     * @description Enables progress controls for a creation or recovery operation.
     * @param {function(): Promise<void>} retry Retry callback with command-level concurrency checks.
     * @returns {void} Makes the controls available in the view.
     */
    enableControls(retry)
    {
        this.onRetry = retry;
        this.state.controlsEnabled = true;
        this.publish();
    }

    /**
     * @description Makes force cleanup available after local workspace files block retirement.
     * @param {function(): Promise<void>} forceDelete Force cleanup callback.
     * @returns {void} Makes the force cleanup control available after failure.
     */
    enableForceDelete(forceDelete)
    {
        this.onForceDelete = forceDelete;
        this.state.forceEnabled = true;
        this.publish();
    }

    /** @description Requests a pause at the next safe boundary or resumes a waiting operation. */
    togglePause()
    {
        if(!this.state.controlsEnabled || this.state.finished)
        {
            return;
        }

        this.state.pauseRequested = !this.state.pauseRequested;
        if(!this.state.pauseRequested)
        {
            this.state.paused = false;
            this.resumePending?.();
            this.resumePending = undefined;
        }

        this.publish();
    }

    /**
     * @description Waits between setup steps without interrupting in-flight Perforce or shell commands.
     * @returns {Promise<void>} Resolves when setup may continue.
     */
    async waitIfPaused()
    {
        while(this.state.pauseRequested)
        {
            this.state.paused = true;
            const resumed = new Promise(resolve =>
            {
                this.resumePending = resolve;
            });

            this.publish();
            await resumed;
        }
    }

    /**
     * @description Starts another attempt while retaining the previous activity log.
     * @param {string} [title] Title for the new attempt.
     * @returns {void} Resets the progress state for the new attempt.
     */
    restart(title = 'Retrying feature workspace')
    {
        this.state.finished = false;
        this.state.failed = false;
        this.state.pauseRequested = false;
        this.state.paused = false;
        this.state.title = title;
        this.state.started = Date.now();
        this.state.completed = 0;
        this.statusBar.text = `$(sync~spin) ${this.panelTitle}: Show progress`;
        this.report({ message: 'Retrying from saved setup progress…' });
        this.publish();
    }

    /**
     * @description Accepts one retry request at a time and reports rejected requests in the editor.
     * @returns {Promise<void>} Completes after the retry attempt.
     */
    async retry()
    {
        if(!this.onRetry || !this.state.finished || !this.state.failed || this.state.retrying)
        {
            return;
        }

        this.state.retrying = true;
        this.publish();
        try
        {
            await this.onRetry();
        }
        catch(error) { await vscode.window.showErrorMessage(featureErrorSummary(error)); }
        finally
        {
            this.state.retrying = false;
            this.publish();
        }
    }

    /**
     * @description Starts one confirmed force cleanup attempt and preserves the failed view if it is rejected.
     * @returns {Promise<void>} Completes after the force cleanup callback returns.
     */
    async forceDelete()
    {
        if(!this.onForceDelete || !this.state.finished || !this.state.failed || this.state.forceDeleting)
        {
            return;
        }

        this.state.forceDeleting = true;
        this.publish();
        try
        {
            await this.onForceDelete();
        }
        catch(error) { await vscode.window.showErrorMessage(featureErrorSummary(error)); }
        finally
        {
            this.state.forceDeleting = false;
            this.publish();
        }
    }

    /** @description Releases the form and its reopening control. */
    dispose()
    {
        const panel = this.panel;
        this.releasePanel();
        panel?.dispose();
        this.statusBar.dispose();
        this.showCommand.dispose();
    }

    /**
     * @description Sends new activity entries or replays the log when a view becomes ready.
     * @param {boolean} [reset] Whether to resend the entire log.
     * @returns {Promise<void>} Completes after posting to the view.
     */
    async publish(reset = false)
    {
        clearTimeout(this.updateTimer);
        this.updateTimer = undefined;
        if(this.closed)
        {
            return;
        }

        const first = reset ? 0 : this.sentEntries;
        const snapshot = { ...this.state, reset, entries: this.state.entries.slice(first), entryErrors: this.state.entryErrors.slice(first) };
        this.sentEntries = this.state.entries.length;
        try
        {
            await this.panel.webview.postMessage(snapshot);
        }
        catch
        {
            this.sentEntries = 0;
        }
    }

    /**
     * @description Appends a setup event and advances completed steps when appropriate.
     * @param {{message: string, completed?: boolean, error?: boolean, summary?: string}} event Setup operation or result.
     * @returns {void} Updates the progress form.
     */
    report(event)
    {
        this.state.message = event.summary || event.message;
        this.state.entries.push(`${new Date().toLocaleTimeString()}  ${event.message}`);
        this.state.entryErrors.push(Boolean(event.error));
        if(event.completed)
        {
            this.state.completed = Math.min(this.state.total, this.state.completed + 1);
        }

        if(event.completed || this.state.finished)
        {
            this.publish();
        }
        else if(!this.closed && !this.updateTimer)
        {
            this.updateTimer = setTimeout(() => this.publish(), PROGRESS_UPDATE_INTERVAL_MS);
        }
    }

    /**
     * @description Leaves a completed or failed activity log available for inspection.
     * @param {Error} [error] Failure to display; absent for success.
     * @param {string} [message] Completion message for the current operation.
     * @returns {void} Finalizes the progress state.
     */
    finish(error, message)
    {
        this.state.pauseRequested = false;
        this.state.paused = false;
        this.resumePending?.();
        this.resumePending = undefined;
        this.state.finished = true;
        this.state.failed = Boolean(error);
        let icon = 'check';
        if(error)
        {
            icon = 'error';
        }

        this.statusBar.text = `$(${icon}) ${this.panelTitle}: Show progress`;
        if(error)
        {
            this.state.title = `Feature ${this.operation} failed`;
            this.report({ message: error.message, error: true, summary: featureErrorSummary(error) });
        }
        else
        {
            this.state.completed = this.state.total;
            this.state.title = 'Feature workspace ready';
            if(this.operation === 'codex')
            {
                this.state.title = 'Codex prompt status';
            }

            if(this.operation === 'retire')
            {
                this.state.title = 'Feature retirement';
            }

            this.report({ message: message || 'Workspace created and opened.' });
        }
    }
}
