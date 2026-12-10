import path from 'node:path';
import * as vscode from 'vscode';

/** @import { FeatureWorkspaceSetup } from '#SRC/Features/FeatureWorkspaceService.js' */
/** @import { FeatureWorkspaceService } from '#SRC/Features/FeatureWorkspaceService.js' */

/** @description Displays saved features in a native collapsible sidebar section. */
export class FeatureTree
{
    /** @param {FeatureWorkspaceService} service Shared feature registry service. */
    constructor(service)
    {
        /** @type {FeatureWorkspaceService} */
        this.service = service;

        /** @type {vscode.EventEmitter} */
        this.changed = new vscode.EventEmitter();

        /** @type {vscode.Event} */
        this.onDidChangeTreeData = this.changed.event;
    }

    /** @description Refreshes feature rows after a command or registry change. */
    refresh() { this.changed.fire(); }

    /** @description Disposes the tree event emitter. */
    dispose() { this.changed.dispose(); }

    /**
     * @param {FeatureWorkspaceSetup} [element] Parent row, if any.
     * @returns {Promise<FeatureWorkspaceSetup[]>} Current feature records.
     */
    async getChildren(element)
    {
        if(element)
        {
            return [];
        }

        await this.service.recoverInterrupted();
        const records = await this.service.listFeatureWorkspaces();
        return records.filter(plan => plan.state !== 'retired');
    }

    /**
     * @param {FeatureWorkspaceSetup} plan Saved feature.
     * @returns {vscode.TreeItem} Labeled row with state and contextual actions.
     */
    getTreeItem(plan)
    {
        let icon = 'sync';
        let status = plan.state.replaceAll('-', ' ');
        let contextValue = 'featureWorking';
        if(plan.state === 'ready')
        {
            icon = 'git-branch';
            status = 'Ready';
            contextValue = 'featureReady';
        }
        else if(plan.state === 'failed' || plan.state === 'retire-failed')
        {
            icon = 'error';
            status = 'Needs attention';
            contextValue = 'featureFailed';
        }

        return {
            id: plan.identifier, label: plan.name, description: status,
            tooltip: `${plan.name}\n${plan.destination}\n${plan.root}\n${plan.error || status}`,
            iconPath: new vscode.ThemeIcon(icon), contextValue, collapsibleState: 0,
            command: { command: 'perforce.features.inspect', title: 'Inspect Feature', arguments: [plan] }
        };
    }
}

/**
 * @description Resolves a selected feature or offers a picker prioritizing the open workspace.
 * @param {FeatureWorkspaceService} service Saved feature registry.
 * @param {string} action Requested feature action.
 * @param {FeatureWorkspaceSetup} [item] Feature row supplied by the sidebar.
 * @returns {Promise<{featureWorkspace: FeatureWorkspaceSetup} | undefined>} Selected feature or canceled selection.
 */
export async function pickFeatureWorkspace(service, action, item)
{
    await service.recoverInterrupted();
    let records = await service.listFeatureWorkspaces();
    if(action !== 'inspect')
    {
        records = records.filter(plan => plan.state !== 'retired');
    }

    const activePaths = (vscode.workspace.workspaceFolders || []).map(folder => folder.uri.fsPath.toLowerCase());

    /** @description Gives the currently open feature priority in the selection list. */
    function activePriority(record)
    {
        const root = record.root.toLowerCase();
        return Number(activePaths.some(file => file === root || file.startsWith(root + path.sep)));
    }

    records.sort((left, right) => activePriority(right) - activePriority(left));
    let selection;
    if(item?.identifier)
    {
        const featureWorkspace = records.find(record => record.identifier === item.identifier);
        if(!featureWorkspace)
        {
            throw new Error('This feature was removed. Refresh the Features view.');
        }

        selection = { featureWorkspace };
    }
    else
    {
        selection = await vscode.window.showQuickPick(records.map(featureWorkspace => ({
            label: featureWorkspace.name, description: `${featureWorkspace.state} · ${featureWorkspace.mode} · ${featureWorkspace.sourceMain}`,
            detail: featureWorkspace.root, featureWorkspace
        })), { title: `${action[0].toUpperCase() + action.slice(1)} Feature Workspace` });
    }


    return selection;
}
