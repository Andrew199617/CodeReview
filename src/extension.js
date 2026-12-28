import { showWaitingReviews } from '#SRC/Reviews/WaitingReviews.js';
import { FeatureWorkspaceCommands } from '#SRC/Features/FeatureWorkspaceCommands.js';
import * as vscode from 'vscode';
import { diffAllFilesHandler, diffSelectedFileHandler } from '#SRC/DiffEditor/DiffHandler.js';
import { PerforceContentProvider } from '#SRC/extension/PerforceContentProvider.js';
import { ShelvedFilesController } from '#SRC/extension/ShelvedFilesController.js';
import { ShelvedFilesTreeDataProvider } from '#SRC/extension/ShelvedFilesTreeDataProvider.js';
import { ConfigService } from '#SRC/Shared/ConfigService.js';
import { PerforceService } from '#SRC/Shared/PerforceService.js';
import { ViewedStateService } from '#SRC/Shared/ViewedStateService.js';

/**
 * @description Displays Swarm failures in the editor.
 * @param {string} message Failure description.
 * @returns {void} Opens an error notification.
 */
function reportSwarmError(message)
{
    vscode.window.showErrorMessage(message);
}

/**
 * @description Entry point for the VS Code extension activation. Registers the shelved files view and command handlers.
 * @param {vscode.ExtensionContext} context VS Code extension context.
 * @returns {void} Completes after registering the extension.
 */
export function activate(context)
{
    const configService = new ConfigService();
    const reviewUsers = configService.getReviewUsers();

    const featureWorkspaceCommands = new FeatureWorkspaceCommands(context, configService);
    featureWorkspaceCommands.registerCommands(context);

    const perforceConnection = configService.getPerforceConnection();
    const perforceService = new PerforceService(perforceConnection, reportSwarmError);

    const viewedStateService = new ViewedStateService(context.workspaceState);
    const shelvedFilesTreeView = new ShelvedFilesTreeDataProvider(reviewUsers, perforceService, viewedStateService, configService);
    const treeView = vscode.window.createTreeView('perforce.shelvedFiles', { treeDataProvider: shelvedFilesTreeView, showCollapseAll: false });
    const shelvedFilesTreeController = new ShelvedFilesController(shelvedFilesTreeView, perforceService, configService, viewedStateService);

    const contentProvider = new PerforceContentProvider(perforceService);
    const cmdContentProvider = vscode.workspace.registerTextDocumentContentProvider('perforce-shelved', contentProvider);

    const cmdWaiting = vscode.commands.registerCommand('perforce.waitingReviews', () => showWaitingReviews(perforceService));
    const cmdFetch = vscode.commands.registerCommand('perforce.shelvedFiles.find', () => shelvedFilesTreeController.promptAndFetch());
    const cmdDiffSelected = vscode.commands.registerCommand('perforce.shelvedFiles.diffSelected', item => diffSelectedFileHandler(item, shelvedFilesTreeView, perforceService));
    const cmdDiffAll = vscode.commands.registerCommand('perforce.shelvedFiles.diffAll', item => diffAllFilesHandler(item, shelvedFilesTreeView, perforceService));
    const cmdRefreshChangelist = vscode.commands.registerCommand('perforce.shelvedFiles.refreshChangelist', item => shelvedFilesTreeController.refreshChangelist(item));
    const cmdRetryLoadUser = vscode.commands.registerCommand('perforce.shelvedFiles.retryLoadUser', item => shelvedFilesTreeController.retryLoadUser(item));

    context.subscriptions.push(
        treeView,
        cmdContentProvider,
        cmdWaiting,
        cmdFetch,
        cmdDiffSelected,
        cmdDiffAll,
        cmdRefreshChangelist,
        cmdRetryLoadUser
    );
}

/** @description Cleanup hook when the extension is deactivated. */
export function deactivate() { }
