import { ConfigService } from '#SRC/Shared/ConfigService.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import * as filesystem from 'node:fs/promises';
import { FeatureWorkspaceService } from '#SRC/Features/FeatureWorkspaceService.js';

/**
 * @description Supplies scoped configuration records without loading VS Code.
 * @param {Record<string, {value?: string, defaultValue?: string, globalValue?: string, workspaceValue?: string, workspaceFolderValue?: string}>} records Inspected key values.
 * @returns {object} Minimal configuration reader.
 */
function configuration(records)
{
    return { inspect: key => records[key], get: key => records[key]?.value };
}

/** @description Shared feature workspace service used by these tests. */
const workspaceService = new FeatureWorkspaceService('unused-test-storage');

test('nested streams suggest a project feature directory and preserve the parent', async () =>
{
    const perforce = {
        runPerforceCommand(args)
        {
            if(args[0] === 'client')
            {
                return Promise.resolve([{ Stream: '//LGD/Imagine/Dev' }]);
            }

            if(args[0] === 'stream')
            {
                return Promise.resolve([{ Stream: '//LGD/Imagine/Dev', Type: 'mainline' }]);
            }

            assert.equal(args[0], 'depots');
            return Promise.resolve([{ name: 'LGD', type: 'stream', depth: '2' }]);
        }
    };
    const context = await workspaceService.buildDestinationContext({
        perforce, name: 'test-000', source: { settings: { mode: 'auto' }, folders: [] }
    });
    assert.deepEqual(context.locations, ['//LGD/Imagine-Features']);
    assert.equal(context.parent, '//LGD/Imagine/Dev');
    assert.equal(context.value, '//LGD/Imagine-Features/test-000');
    assert.equal(workspaceService.buildFeatureDestination(context.locations[0], context), context.value);
    assert.equal(workspaceService.validateDestination(context.value, context), undefined);
    const setting = workspaceService.buildDestinationSetting(context.locations[0], context);
    assert.equal(setting, `//LGD/Imagine-Features/\${feature}`);
    assert.equal(setting.replaceAll(`\${feature}`, 'test-001'), '//LGD/Imagine-Features/test-001');
    assert.equal(workspaceService.buildFeatureDestination('//LGD/Custom/', context), '//LGD/Custom/test-000');
    assert.match(workspaceService.validateDestination('//LGD/Imagine-Features/nested/test-000', context), /2 level/);
});

test('standard Perforce settings work without configured LGD values', () =>
{
    const result = new ConfigService().resolvePerforceConnection(configuration({
        'perforce.client': { workspaceValue: 'main-client' },
        'perforce.user': { workspaceValue: 'Andrew' },
        'perforce.port': { workspaceValue: 'ssl:server:1666' },
        'lgd.options.perforceClient': { defaultValue: '' }
    }));
    assert.equal(result.client, 'main-client');
    assert.equal(result.user, 'Andrew');
    assert.equal(result.port, 'ssl:server:1666');
});

test('LGD overrides win at the same scope, including explicit empty values', () =>
{
    const records = {
        'perforce.client': { workspaceValue: 'standard' },
        'lgd.options.perforceClient': { workspaceValue: 'review-override', defaultValue: '' }
    };
    assert.equal(new ConfigService().resolvePerforceConnection(configuration(records)).client, 'review-override');
    delete records['lgd.options.perforceClient'].workspaceValue;
    assert.equal(new ConfigService().resolvePerforceConnection(configuration(records)).client, 'standard');
    records['lgd.options.perforceClient'].workspaceValue = '';
    assert.equal(new ConfigService().resolvePerforceConnection(configuration(records)).client, '');
});

test('folder settings outrank workspace or user overrides', () =>
{
    assert.equal(new ConfigService().resolvePerforceConnection(configuration({
        'perforce.client': { workspaceFolderValue: 'folder' },
        'lgd.options.perforceClient': { workspaceValue: 'workspace', globalValue: 'user' }
    })).client, 'folder');
});

test('destination building and validation enforce classic depot types and stream depth', () =>
{
    const depots = [ { name: 'depot', type: 'local' }, { name: 'Main', type: 'stream', depth: '1' } ];
    const classic = { mode: 'classic', name: 'fix-menu', depots, value: '//depot/Example-features/fix-menu' };
    assert.equal(workspaceService.buildFeatureDestination('//depot/Example-features/', classic), '//depot/Example-features/fix-menu');
    assert.equal(workspaceService.validateDestination(workspaceService.buildFeatureDestination('//depot/Example-features', classic), classic), undefined);
    assert.match(workspaceService.validateDestination(workspaceService.buildFeatureDestination('//Main', classic), classic), /streams depot/);
    const stream = { mode: 'stream', name: 'fix-menu', parent: '//Main/Example', depots, value: '//Main/Example-fix-menu' };
    assert.equal(workspaceService.buildFeatureDestination('//Main', stream), '//Main/Example-fix-menu');
    assert.equal(workspaceService.validateDestination(workspaceService.buildFeatureDestination('//Main', stream), stream), undefined);
    assert.match(workspaceService.validateDestination(workspaceService.buildFeatureDestination('//Main/features', stream), stream), /1 level/);
});

test('generated workspace uses standard keys and preserves reviewUsers', async context =>
{
    const root = await filesystem.mkdtemp(path.join(os.tmpdir(), 'feature-connection-'));
    context.after(() => filesystem.rm(root, { recursive: true, force: true }));
    const storage = path.join(root, 'metadata');
    await filesystem.mkdir(storage);
    const service = new FeatureWorkspaceService(storage);
    const plan = { identifier: 'test', root, destination: '//LGD/Imagine-Features/lighting', connection: { port: '127.0.0.1:1', user: 'fixture', client: 'feature' }, client: 'feature',
        scopes: [{ name: 'Project', local: path.join(root, 'SideProjects', 'Imagine') }], mode: 'stream', sourceMain: '//LGD/Imagine/Dev', profile: '',
        editorSettings: { 'lgd.options.perforceClient': 'old', 'lgd.options.perforceUser': 'old', 'lgd.options.perforcePort': 'old', 'lgd.options.reviewUsers': ['Andrew'] } };
    await service.writeWorkspace(plan);
    const workspace = JSON.parse(await filesystem.readFile(plan.workspaceFile, 'utf8'));
    assert.equal(plan.workspaceFile, path.join(root, 'lighting.code-workspace'));
    assert.deepEqual(workspace.folders, [{ name: 'Project', path: 'SideProjects/Imagine' }]);
    const workspaceContent = await filesystem.readFile(plan.workspaceFile, 'utf8');
    assert.equal((/(?<!\r)\n/).test(workspaceContent), false);
    assert.equal(workspace.settings['perforce.client'], 'feature');
    assert.equal(workspace.settings['perforce.user'], 'fixture');
    assert.equal(workspace.settings['perforce.port'], '127.0.0.1:1');
    assert.equal(workspace.settings['lgd.options.perforceClient'], undefined);
    assert.equal(workspace.settings['lgd.options.perforceUser'], undefined);
    assert.equal(workspace.settings['lgd.options.perforcePort'], undefined);
    assert.deepEqual(workspace.settings['lgd.options.reviewUsers'], ['Andrew']);
    const originalWorkspace = await filesystem.readFile(plan.workspaceFile, 'utf8');
    await filesystem.unlink(path.join(root, plan.configName));
    await assert.rejects(service.writeWorkspace(plan), { code: 'EEXIST' });
    assert.equal(await filesystem.readFile(plan.workspaceFile, 'utf8'), originalWorkspace);
});

test('classic checkout still offers stream depots as destination choices', async () =>
{
    const root = path.resolve('artifacts/fixture');
    const perforce = {
        runPerforceCommand(args)
        {
            if(args[0] === 'client')
            {
                return Promise.resolve([{ Client: 'fixture', Root: root, View0: '//depot/... //fixture/...' }]);
            }

            assert.equal(args[0], 'depots');
            return Promise.resolve([ { name: 'depot', type: 'local' }, { name: 'Main', type: 'stream', depth: '1' }, { name: 'spec', type: 'spec' } ]);
        }
    };
    const input = await workspaceService.buildDestinationContext({
        perforce,
        name: 'fix-menu',
        source: { settings: { mode: 'auto' }, folders: [{ name: 'Imagine', path: path.join(root, 'Imagine') }] }
    });
    assert.ok(input.locations.includes('//Main'));
    assert.ok(input.locations.includes('//depot'));
    assert.ok(!input.locations.includes('//spec'));
});

