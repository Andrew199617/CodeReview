import test from 'node:test';
import assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { featureFormHtml, showFeatureWorkspaceForm } from '#SRC/Features/FeatureWorkspaceForm.js';
import { Script } from 'node:vm';

/** @import { TestContext } from 'node:test' */

/** @description Example reviewed feature setup for form tests. */
const plan = { name: 'test', destination: '//LGD/Imagine-Features/test', client: 'Imagine-test', root: 'C:/features/test', profile: '', mode: 'stream', baseline: 252, sourceMain: '//LGD/Imagine/Dev', scopes: [] };

test('React bootstrap escapes script delimiters and retains model values', () =>
{
    const profile = '"><script>alert(1)</script>';
    const html = featureFormHtml({ ...plan, profile });
    assert.ok(!html.includes(profile));
    const serialized = html.match(/<script id="initial-model"[^>]*>(?<model>[\s\S]*?)<\/script>/u).groups.model;
    assert.equal(JSON.parse(serialized).plan.profile, profile);
    assert.match(html, /script-src 'nonce-/u);
    assert.ok(!html.includes('unsafe-eval'));
});

test('changed values require review before creation and handlers are disposed', async context =>
{
    let receive;
    let close;
    let disposed = 0;
    const messages = [];
    const panel = {
        webview: { html: '', postMessage(message)
        {
            messages.push(message);

            return Promise.resolve(true);
        }, onDidReceiveMessage(handler)
        {
            receive = handler;

            return { dispose()
            {
                disposed++;
            } };
        } },
        onDidDispose(handler)
        {
            close = handler;

            return { dispose()
            {
                disposed++;
            } };
        },
        dispose() { close(); }
    };
    vscode.window.createWebviewPanel = () => panel;
    context.after(() =>
    {
        delete vscode.window.createWebviewPanel;
    });

    let reviews = 0;

    /** @description Simulates reviewed form values for this interaction. */
    function revise(current, values)
    {
        reviews++;

        return Promise.resolve({ ...current, ...values });
    }

    const result = showFeatureWorkspaceForm(plan, revise);
    const values = { name: 'test', destination: plan.destination, client: 'custom-client', root: plan.root, profile: '' };
    await receive({ action: 'create', values });
    assert.equal(reviews, 1);
    assert.equal(disposed, 0);
    assert.equal(messages.at(-1).reviewed.client, 'custom-client');
    await receive({ action: 'create', values });
    assert.equal((await result).client, 'custom-client');
    assert.equal(disposed, 2);
});

test('name-first setup prepares in the form, saves defaults without creating, and validates its scripts', async context =>
{
    let receive;
    let close;
    const messages = [];
    const panel = {
        webview: { html: '', postMessage(message)
        {
            messages.push(message);

            return Promise.resolve(true);
        }, onDidReceiveMessage(handler)
        {
            receive = handler;

            return { dispose() {} };
        } },
        onDidDispose(handler)
        {
            close = handler;

            return { dispose() {} };
        },
        dispose() { close(); }
    };
    vscode.window.createWebviewPanel = () => panel;
    context.after(() =>
    {
        delete vscode.window.createWebviewPanel;
    });

    const prepared = { ...plan, seedLocal: false, seedDirectory: '', excludeUnsubmitted: true, setupTasks: [] };
    let saved;
    const actions = {
        prepare(name)
        {
            assert.equal(name, 'test');

            return Promise.resolve(prepared);
        },
        save(current)
        {
            saved = current;

            return Promise.resolve();
        }
    };
    const result = showFeatureWorkspaceForm(undefined, (current, values) => Promise.resolve({ ...current, ...values }), actions);
    assert.ok(panel.webview.html.includes('Enter a feature name to get started.'));
    for(const html of [ panel.webview.html, featureFormHtml(prepared) ])
    {
        const script = html.match(/<script nonce="[^"]+">(?<source>[\s\S]*)<\/script>/).groups.source;
        assert.doesNotThrow(() => new Script(script));
    }

    await receive({ action: 'prepare', values: { name: 'test' } });
    assert.deepEqual(messages.at(-1).prepared, prepared);
    assert.ok(panel.webview.html.includes('Enter a feature name to get started.'));
    const values = { name: 'test', destination: plan.destination, client: plan.client, root: plan.root, profile: '', seedLocal: true, seedDirectory: '', excludeUnsubmitted: false, setupTasks: [] };
    await receive({ action: 'save', values });
    assert.equal(saved.seedLocal, true);
    assert.equal(saved.excludeUnsubmitted, false);
    assert.equal(messages.at(-1).notice, 'Defaults saved for this project.');
    await receive({ action: 'create', values });
    assert.equal((await result).seedLocal, true);
});

test('validation failures display their cause and allow a corrected request', async context =>
{
    let receive;
    let close;
    const messages = [];
    const notifications = [];
    const panel = {
        webview: {
            html: '',
            postMessage(message)
            {
                messages.push(message);

                return Promise.resolve(true);
            },
            onDidReceiveMessage(handler)
            {
                receive = handler;

                return { dispose() {} };
            }
        },
        onDidDispose(handler)
        {
            close = handler;

            return { dispose() {} };
        },
        dispose() { close(); }
    };
    vscode.window.createWebviewPanel = () => panel;
    vscode.window.showErrorMessage = message => Promise.resolve(notifications.push(message));
    context.after(() =>
    {
        delete vscode.window.createWebviewPanel;
        delete vscode.window.showErrorMessage;
    });

    let attempts = 0;

    /** @description Simulates reviewed form values for this interaction. */
    function revise(current, values)
    {
        attempts++;
        if(attempts === 1)
        {
            return Promise.reject(new Error('Perforce connection timed out'));
        }

        return Promise.resolve({ ...current, ...values });
    }

    const result = showFeatureWorkspaceForm(plan, revise);
    const values = { name: plan.name, destination: plan.destination, client: 'corrected-client', root: plan.root, profile: '' };
    await receive({ action: 'review', values });
    assert.match(messages[0].status, /Perforce/);
    assert.match(messages.at(-1).error, /review.*Perforce connection timed out/);
    assert.equal(notifications[0], messages.at(-1).error);
    await receive({ action: 'review', values });
    await receive({ action: 'create', values });
    assert.equal((await result).client, values.client);
});

/**
 * @description Captures panel updates and messages for delayed preparation tests.
 * @param {TestContext} context Test cleanup context.
 * @returns {object} Mock form panel and received messages.
 */
function captureForm(context)
{
    const messages = [];
    const notifications = [];
    let receive;
    let close;
    const panel = {
        webview: {
            html: '',
            postMessage(message)
            {
                messages.push(message);

                return Promise.resolve(true);
            },
            onDidReceiveMessage(handler)
            {
                receive = handler;

                return { dispose() {} };
            }
        },
        onDidDispose(handler)
        {
            close = handler;

            return { dispose() {} };
        },
        dispose() { close(); }
    };
    vscode.window.createWebviewPanel = () => panel;
    vscode.window.showErrorMessage = message => Promise.resolve(notifications.push(message));
    context.after(() =>
    {
        delete vscode.window.createWebviewPanel;
        delete vscode.window.showErrorMessage;
    });

    return { panel, messages, notifications, receive: message => receive(message) };
}

test('background defaults arrive without replacing the form and require review before creation', async context =>
{
    const form = captureForm(context);
    let finishPreparation;
    const pending = new Promise(resolve =>
    {
        finishPreparation = resolve;
    });
    let reviews = 0;

    /** @description Simulates reviewed form values for this interaction. */
    function revise(current)
    {
        reviews++;

        return Promise.resolve(current);
    }

    const result = showFeatureWorkspaceForm(undefined, revise, { prepare: () => pending });
    const initialHtml = form.panel.webview.html;
    const preparation = form.receive({ action: 'prepare', values: { name: 'test' } });
    await Promise.resolve();
    assert.equal(form.messages.some(message => message.prepared), false);
    assert.equal(form.panel.webview.html, initialHtml);
    finishPreparation(plan);
    await preparation;
    assert.equal(form.panel.webview.html, initialHtml);
    assert.equal(form.messages.at(-1).prepared.destination, plan.destination);
    const values = { name: plan.name, destination: plan.destination, client: plan.client, root: plan.root, profile: plan.profile };
    await form.receive({ action: 'create', values });
    assert.equal(reviews, 1);
    await form.receive({ action: 'create', values });
    assert.equal(await result, plan);
});

test('canceling during preparation ignores late defaults', async context =>
{
    const form = captureForm(context);
    let finishPreparation;
    const pending = new Promise(resolve =>
    {
        finishPreparation = resolve;
    });
    const result = showFeatureWorkspaceForm(undefined, current => Promise.resolve(current), { prepare: () => pending });
    const preparation = form.receive({ action: 'prepare', values: { name: 'test' } });
    await Promise.resolve();
    await form.receive({ action: 'cancel' });
    assert.equal(await result, undefined);
    finishPreparation(plan);
    await preparation;
    assert.equal(form.messages.some(message => message.prepared), false);
});

test('failed preparation can retry without replacing the editable form', async context =>
{
    const form = captureForm(context);
    let attempts = 0;

    /** @description Simulates retryable preparation before any workspace is created. */
    function prepare()
    {
        attempts++;
        if(attempts === 1)
        {
            return Promise.reject(new Error('Perforce unavailable'));
        }

        return Promise.resolve(plan);
    }

    const result = showFeatureWorkspaceForm(undefined, current => Promise.resolve(current), { prepare });
    const originalHtml = form.panel.webview.html;
    await form.receive({ action: 'prepare', values: { name: 'test' } });
    assert.match(form.messages.at(-1).error, /Perforce unavailable/);
    await form.receive({ action: 'prepare', values: { name: 'test' } });
    assert.ok(form.messages.at(-1).prepared);
    assert.equal(form.panel.webview.html, originalHtml);
    await form.receive({ action: 'cancel' });
    await result;
});

test('reviewed setup commands create despite object property order differences', async context =>
{
    const form = captureForm(context);
    const task = { label: 'npm install', command: 'npm install', folder: 'project' };
    const prepared = { ...plan, setupTasks: [task] };
    let reviews = 0;

    /** @description Simulates reviewed form values for this interaction. */
    function revise(current)
    {
        reviews++;

        return Promise.resolve(current);
    }

    const result = showFeatureWorkspaceForm(prepared, revise);
    const values = {
        name: plan.name, destination: plan.destination, client: plan.client, root: plan.root, profile: '',
        setupTasks: [{ folder: 'project', command: 'npm install', label: 'npm install' }]
    };
    await form.receive({ action: 'create', values });
    assert.equal(reviews, 0);
    assert.equal(await result, prepared);
});

test('changed setup commands explain why another review is needed', async context =>
{
    const form = captureForm(context);
    const prepared = { ...plan, setupTasks: [{ label: 'npm install', command: 'npm install', folder: 'project' }] };

    /** @description Simulates reviewed form values for this interaction. */
    function revise(current, values)
    {
        return Promise.resolve({ ...current, ...values });
    }

    const result = showFeatureWorkspaceForm(prepared, revise);
    const values = {
        name: plan.name, destination: plan.destination, client: plan.client, root: plan.root, profile: '',
        setupTasks: [{ folder: 'project', command: 'npm test', label: 'npm test' }]
    };
    await form.receive({ action: 'create', values });
    assert.match(form.messages.at(-1).notice, /Setup reviewed.*Create and Open/);
    await form.receive({ action: 'create', values });
    assert.equal((await result).setupTasks[0].command, 'npm test');
});

test('feature prompt composer accepts text and images without running creation review', async context =>
{
    let receive;
    let close;
    const panel = {
        webview: { html: '', onDidReceiveMessage(handler)
        {
            receive = handler;

            return { dispose() {} };
        } },
        onDidDispose(handler)
        {
            close = handler;

            return { dispose() {} };
        },
        dispose() { close(); }
    };
    vscode.window.createWebviewPanel = () => panel;
    context.after(() =>
    {
        delete vscode.window.createWebviewPanel;
    });

    /** @description Simulates reviewed form values for this interaction. */
    function revise(current, values)
    {
        return Promise.resolve({ ...current, codexPrompt: values.codexPrompt, codexImages: values.codexImages });
    }

    const pending = showFeatureWorkspaceForm(plan, revise, { promptOnly: true });
    assert.match(panel.webview.html, /"promptOnly":true/u);
    const source = panel.webview.html.match(/<script nonce="[^"]+">(?<source>[\s\S]*)<\/script>/).groups.source;
    assert.doesNotThrow(() => new Script(source));
    await receive({ action: 'prompt', values: { codexPrompt: 'Build a menu', codexImages: [] } });
    assert.equal((await pending).codexPrompt, 'Build a menu');
});

