import { FeatureWorkspaceService } from '#SRC/Features/FeatureWorkspaceService.js';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { ConfigService } from '#SRC/Shared/ConfigService.js';

/** @description Restores the VS Code stub between configuration tests. */
afterEach(() =>
{
    delete vscode.workspace.getConfiguration;
});

/** @description Shared feature workspace service used by these tests. */
const workspaceService = new FeatureWorkspaceService('unused-test-storage');

test('remembered destinations use a classic directory or reusable stream template', () =>
{
    assert.equal(workspaceService.buildDestinationSetting('//depot/Imagine-features/', { mode: 'classic', name: 'fix-menu' }), '//depot/Imagine-features');
    assert.equal(workspaceService.buildDestinationSetting('//Main', { mode: 'stream', parent: '//Main/Imagine', name: 'fix-menu' }), `//Main/Imagine-\${feature}`);
    assert.equal(workspaceService.buildDestinationSetting('//Tasks', { mode: 'tasks', parent: '//Main/Imagine', name: 'fix-menu' }), `//Tasks/Imagine-\${feature}`);
});

test('new destination is saved to workspace even when a user default exists', async () =>
{
    const writes = [];
    const configuration = {
        inspect: () => ({ globalValue: '//depot/global-features' }),
        update: (key, value, target) =>
        {
            writes.push({ key, value, target });
            return Promise.resolve();
        }
    };
    vscode.workspace.getConfiguration = () => configuration;
    await new ConfigService().setFeatureDestination('//depot/project-features', undefined);
    assert.deepEqual(writes, [{ key: 'lgd.options.features.destination', value: '//depot/project-features', target: vscode.ConfigurationTarget.Workspace }]);
});

test('an existing folder override is updated in that folder', async () =>
{
    const resource = { fsPath: '/project' };
    const writes = [];
    const configuration = {
        inspect: () => ({ workspaceFolderValue: '' }),
        update: (key, value, target) =>
        {
            writes.push({ key, value, target });
            return Promise.resolve();
        }
    };
    vscode.workspace.getConfiguration = (section, actualResource) =>
    {
        assert.equal(actualResource, resource);
        return configuration;
    };

    await new ConfigService().setFeatureDestination('//depot/project-features', resource);
    assert.deepEqual(writes, [{ key: 'lgd.options.features.destination', value: '//depot/project-features', target: vscode.ConfigurationTarget.WorkspaceFolder }]);
});

test('connection setters write the winning key and project scope for each field', async () =>
{
    const service = new ConfigService();
    for(const field of [ 'client', 'user', 'port' ])
    {
        const suffix = field[0].toUpperCase() + field.slice(1);
        const standardKey = `perforce.${field}`;
        const overrideKey = `lgd.options.perforce${suffix}`;
        const scenarios = [
            { records: { [standardKey]: { workspaceValue: 'standard' }, [overrideKey]: { workspaceValue: '' } }, key: overrideKey, target: vscode.ConfigurationTarget.Workspace },
            { records: { [standardKey]: { workspaceFolderValue: 'folder' }, [overrideKey]: { workspaceValue: 'override' } }, key: standardKey, target: vscode.ConfigurationTarget.WorkspaceFolder },
            { records: { [overrideKey]: { workspaceFolderValue: 'folder' } }, key: overrideKey, target: vscode.ConfigurationTarget.WorkspaceFolder },
            { records: { [standardKey]: { globalValue: 'inherited' } }, key: standardKey, target: vscode.ConfigurationTarget.Workspace },
            { records: { [overrideKey]: { globalValue: 'inherited' } }, key: overrideKey, target: vscode.ConfigurationTarget.Workspace },
            { records: {}, key: overrideKey, target: vscode.ConfigurationTarget.Workspace }
        ];
        for(const scenario of scenarios)
        {
            const writes = [];
            vscode.workspace.getConfiguration = () => ({
                get: () => undefined,
                inspect: key => scenario.records[key],
                update: (key, value, target) =>
                {
                    writes.push({ key, value, target });
                    const scope = target === vscode.ConfigurationTarget.WorkspaceFolder ? 'workspaceFolderValue' : 'workspaceValue';
                    scenario.records[key] = { ...scenario.records[key], [scope]: value };
                    return Promise.resolve();
                }
            });
            await service[`setPerforce${suffix}`]('new-value');
            assert.deepEqual(writes, [{ key: scenario.key, value: 'new-value', target: scenario.target }], `${field}: ${JSON.stringify(scenario.records)}`);
            assert.equal(service[`getPerforce${suffix}`](), 'new-value');
        }
    }
});

test('obsolete feature connection no longer overrides normal settings', () =>
{
    vscode.workspace.getConfiguration = () => ({
        get(key)
        {
            if(key === 'lgd.options.features.connection')
            {
                return { client: 'obsolete-client' };
            }

            return undefined;
        },
        inspect: key =>
        {
            if(key === 'perforce.client')
            {
                return { workspaceValue: 'active-client' };
            }

            return undefined;
        }
    });
    assert.equal(new ConfigService().getPerforceClient(), 'active-client');
});

