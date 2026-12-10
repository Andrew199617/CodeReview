import test from 'node:test';
import assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { FeatureTree } from '#SRC/Features/FeatureTree.js';
import { FeatureWorkspaceCommands } from '#SRC/Features/FeatureWorkspaceCommands.js';

/** @description Feature rows covering each actionable state. */
const records = [
    { identifier: 'a', name: 'Ready', state: 'ready', root: 'C:/features/a', destination: '//depot/a' },
    { identifier: 'b', name: 'Failed', state: 'failed', root: 'C:/features/b', destination: '//depot/b', error: 'Interrupted' },
    { identifier: 'c', name: 'Retired', state: 'retired' }
];

test('feature rows expose status icons and stable identifiers, excluding retired entries', async () =>
{
    const tree = new FeatureTree({ recoverInterrupted: () => Promise.resolve(), listFeatureWorkspaces: () => Promise.resolve(records) });
    assert.equal((await tree.getChildren()).length, 2);
    assert.deepEqual(await tree.getChildren(records[0]), []);

    const ready = tree.getTreeItem(records[0]);
    assert.equal(ready.id, 'a');
    assert.equal(ready.contextValue, 'featureReady');
    assert.equal(ready.iconPath.id, 'git-branch');

    const failed = tree.getTreeItem(records[1]);
    assert.equal(failed.contextValue, 'featureFailed');
    assert.match(failed.tooltip, /Interrupted/);
    assert.equal(failed.iconPath.id, 'error');
});

test('row actions reload the selected record and do not open another picker', async context =>
{
    const commands = Object.create(FeatureWorkspaceCommands.prototype);
    commands.service = { recoverInterrupted: () => Promise.resolve(), listFeatureWorkspaces: () => Promise.resolve(records) };
    let opened;
    commands.open = plan =>
    {
        opened = plan;

        return Promise.resolve();
    };

    vscode.window.showQuickPick = () => assert.fail('Row actions must not show a feature picker');
    context.after(() =>
    {
        delete vscode.window.showQuickPick;
    });

    await commands.select('open', { identifier: 'a', state: 'outdated' });
    assert.equal(opened, records[0]);
    await assert.rejects(commands.select('open', { identifier: 'missing' }), /removed/);
});
