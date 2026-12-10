import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createHash } from 'node:crypto';
import * as filesystem from 'node:fs/promises';
import * as vscode from 'vscode';
import { FeatureWorkspaceCommands } from '#SRC/Features/FeatureWorkspaceCommands.js';
import { ensureDevelopmentLink } from '#SRC/Features/FeatureDevelopmentLink.js';

test('feature local directory resolves against the selected source folder', context =>
{
    const original = vscode.workspace.getConfiguration;
    context.after(() =>
    {
        vscode.workspace.getConfiguration = original;
    });

    const controller = Object.create(FeatureWorkspaceCommands.prototype);
    controller.configService = { getPerforceConnection: () => ({}) };
    const folder = { uri: { fsPath: path.resolve('source', 'nested', 'project') } };
    let configuredDirectory;
    vscode.workspace.getConfiguration = (section, resource) =>
    {
        assert.equal(resource, folder.uri);
        return { get(key)
        {
            if(key === 'lgd.options.features.localDirectory')
            {
                return configuredDirectory;
            }

            return undefined;
        } };
    };

    configuredDirectory = '../../../Imagine-features';
    const expected = path.resolve(folder.uri.fsPath, '../../../Imagine-features');
    assert.equal(controller.getFeatureSettings(folder).localDirectory, expected);
    configuredDirectory = `\${workspaceFolder}/../../../Imagine-features`;
    assert.equal(controller.getFeatureSettings(folder).localDirectory, expected);
    if(process.platform === 'win32')
    {
        configuredDirectory = '..\\\\..\\\\..\\Imagine-features';
        assert.equal(controller.getFeatureSettings(folder).localDirectory, expected);
    }

    configuredDirectory = path.resolve('absolute-features');
    assert.equal(controller.getFeatureSettings(folder).localDirectory, configuredDirectory);
    configuredDirectory = '';
    assert.equal(controller.getFeatureSettings(folder).localDirectory, '');
    configuredDirectory = undefined;
    assert.equal(controller.getFeatureSettings(folder).localDirectory, undefined);
});

test('development workspace opening preserves profile and paths and propagates launch diagnostics', async () =>
{
    const controller = Object.create(FeatureWorkspaceCommands.prototype);
    const base = path.resolve('artifacts/tests');
    await filesystem.mkdir(base, { recursive: true });
    const root = await filesystem.mkdtemp(path.join(base, 'editor-'));
    controller.developmentPath = path.join(root, 'source with spaces');
    await filesystem.mkdir(controller.developmentPath);
    controller.service = { storage: path.join(root, 'registry') };
    const workspace = { state: 'ready', profile: 'C++', workspaceFile: 'C:/features/test 5/test.code-workspace' };
    let argumentsUsed;
    controller.runEditorCommand = args =>
    {
        argumentsUsed = args;

        return Promise.resolve();
    };

    await controller.open(workspace);
    const developmentPath = argumentsUsed[2];
    const source = await filesystem.realpath(controller.developmentPath);
    const identity = JSON.stringify([ source, path.resolve(workspace.workspaceFile) ]);
    const expectedKey = createHash('sha256')
        .update(identity)
        .digest('hex');
    assert.equal(developmentPath, path.join(controller.service.storage, 'editor-links', expectedKey));
    assert.notEqual(developmentPath, controller.developmentPath);
    assert.equal(await filesystem.realpath(developmentPath), source);
    assert.deepEqual(argumentsUsed, [ '--new-window', '--extensionDevelopmentPath', developmentPath, '--profile', 'C++', workspace.workspaceFile ]);
    await controller.open(workspace);
    assert.equal(argumentsUsed[2], developmentPath);
    await controller.open({ ...workspace, workspaceFile: 'C:/features/another/test.code-workspace' });
    assert.notEqual(argumentsUsed[2], developmentPath);
    const nested = await ensureDevelopmentLink(controller.service.storage, developmentPath, workspace.workspaceFile);
    assert.equal(nested, developmentPath);
    controller.developmentPath = path.join(root, 'another source');
    await filesystem.mkdir(controller.developmentPath);
    await controller.open(workspace);
    assert.notEqual(argumentsUsed[2], developmentPath);
    assert.equal(await filesystem.realpath(argumentsUsed[2]), await filesystem.realpath(controller.developmentPath));
    const failure = new Error('CLI could not open the window');
    controller.runEditorCommand = () => Promise.reject(failure);

    await assert.rejects(controller.open(workspace), error => error === failure);
});

test('development workspace opening rejects conflicting links and directories without launching', async () =>
{
    const controller = Object.create(FeatureWorkspaceCommands.prototype);
    const base = path.resolve('artifacts/tests');
    await filesystem.mkdir(base, { recursive: true });
    const root = await filesystem.mkdtemp(path.join(base, 'editor-conflict-'));
    controller.developmentPath = path.join(root, 'source');
    await filesystem.mkdir(controller.developmentPath);
    controller.service = { storage: path.join(root, 'registry') };
    const workspace = { state: 'ready', workspaceFile: path.join(root, 'feature.code-workspace') };
    let launched = false;
    controller.runEditorCommand = () =>
    {
        launched = true;
        return Promise.resolve();
    };

    const developmentPath = await ensureDevelopmentLink(controller.service.storage, controller.developmentPath, workspace.workspaceFile);
    await filesystem.unlink(developmentPath);
    const foreignSource = path.join(root, 'foreign-source');
    await filesystem.mkdir(foreignSource);
    let linkType = 'dir';
    if(process.platform === 'win32')
    {
        linkType = 'junction';
    }

    await filesystem.symlink(foreignSource, developmentPath, linkType);
    await assert.rejects(controller.open(workspace), /does not point to the running extension/);
    assert.equal(launched, false);
    assert.ok((await filesystem.lstat(developmentPath)).isSymbolicLink());
    assert.equal(await filesystem.realpath(developmentPath), await filesystem.realpath(foreignSource));

    await filesystem.unlink(developmentPath);
    await filesystem.mkdir(developmentPath);
    const retainedFile = path.join(developmentPath, 'keep.txt');
    await filesystem.writeFile(retainedFile, 'Existing content');
    await assert.rejects(controller.open(workspace), /does not point to the running extension/);
    assert.equal(launched, false);
    assert.ok((await filesystem.lstat(developmentPath)).isDirectory());
    assert.equal(await filesystem.readFile(retainedFile, 'utf8'), 'Existing content');
});

test('installed workspace opening requests a separate window and preserves the selected profile', async context =>
{
    const originalCommand = vscode.commands.executeCommand;
    context.after(() =>
    {
        vscode.commands.executeCommand = originalCommand;
    });

    const calls = [];
    vscode.commands.executeCommand = (...args) =>
    {
        calls.push(args);

        return Promise.resolve();
    };

    const controller = Object.create(FeatureWorkspaceCommands.prototype);
    const workspace = { state: 'ready', profile: 'C++', workspaceFile: path.resolve('feature.code-workspace') };
    await controller.open(workspace);
    assert.equal(calls[0][0], 'vscode.openFolder');
    assert.equal(calls[0][1].fsPath, workspace.workspaceFile);
    assert.deepEqual(calls[0][2], { forceNewWindow: true, forceProfile: 'C++' });
    await controller.open({ ...workspace, profile: '' });
    assert.deepEqual(calls[1][2], { forceNewWindow: true });
    await assert.rejects(controller.open({ ...workspace, state: 'failed' }), /incomplete/);
    assert.equal(calls.length, 2);
});

test('feature command failures retain diagnostics and provide a working Show Log action', async context =>
{
    const original = vscode.window.showErrorMessage;
    context.after(() =>
    {
        vscode.window.showErrorMessage = original;
    });

    const controller = Object.create(FeatureWorkspaceCommands.prototype);
    const lines = [];
    let shown = false;
    controller.output = { appendLine: line => lines.push(line), show: preserveFocus =>
    {
        shown = preserveFocus;
    } };
    let notification;
    vscode.window.showErrorMessage = (message, action) =>
    {
        notification = message;
        assert.equal(action, 'Show Log');
        return Promise.resolve(action);
    };

    const error = new Error('Launcher failed');
    error.command = 'code --new-window example.code-workspace';
    error.stdout = 'CLI diagnostic output';
    error.stderr = 'CLI diagnostic error';
    error.cause = new Error('Underlying failure');
    await controller.reportCommandFailure('perforce.features.open', error);
    assert.match(notification, /Perforce Feature Workspaces output/);
    assert.doesNotMatch(notification, /progress log/);
    assert.ok(lines.some(line => line.includes('perforce.features.open')));
    assert.ok(lines.includes(error.stack));
    assert.ok(lines.some(line => line.includes(error.stdout)));
    assert.ok(lines.some(line => line.includes(error.stderr)));
    assert.ok(lines.some(line => line.includes(error.cause.stack)));
    assert.equal(shown, true);
});
