import { validateCodexApprovalMode } from '#SRC/Features/CodexPermissions.js';
import { featureErrorSummary } from '#SRC/Features/FeatureErrors.js';
import { FeatureTree, pickFeatureWorkspace } from '#SRC/Features/FeatureTree.js';
import { validateImageAttachments } from '#SRC/Features/Images/ImageValidation.js';
import * as vscode from 'vscode';
import path from 'node:path';
import { execa } from 'execa';
import { parse } from 'jsonc-parser';
import { PerforceService } from '#SRC/Shared/PerforceService.js';
import { FeatureWorkspaceService } from '#SRC/Features/FeatureWorkspaceService.js';
import { showFeatureWorkspaceForm } from '#SRC/Features/FeatureWorkspaceForm.js';
import { readAvailableProfiles } from '#SRC/Features/FeatureProfile.js';
import { featureStorage, migrateFeatureRecords, withFeatureLock } from '#SRC/Features/FeatureRegistry.js';
import { FeatureTasks } from '#SRC/Features/FeatureTasks.js';
import { FeatureRetirement } from '#SRC/Features/FeatureRetirement.js';
import { FeatureWorkspaceProgress } from '#SRC/Features/FeatureWorkspaceProgress.js';
import { FeaturePromptRunner } from '#SRC/Features/FeaturePromptRunner.js';
import { CodexPromptAdapter } from '#SRC/Features/CodexPromptAdapter.js';
import { ensureDevelopmentLink } from '#SRC/Features/FeatureDevelopmentLink.js';

/** @import { SourceFolder } from '#SRC/Features/FeatureWorkspaceService.js' */
/** @import { ConfigService } from '#SRC/Shared/ConfigService.js' */
/** @import { FeatureSettings } from '#SRC/Features/FeatureWorkspaceService.js' */
/** @import { FeatureSource } from '#SRC/Features/FeatureWorkspaceService.js' */
/** @import { FeatureWorkspaceSetup } from '#SRC/Features/FeatureWorkspaceService.js' */

/** @description Matches setting names that hold credentials, such as apiKey, gitlab.token or db.password. */
const SECRET_SETTING_PATTERN = /(?:key|token|password|passwd|secret|credentials?|auth)$/i;

/**
 * @description Copies editor settings, dropping credential-like keys at every nesting level.
 * @param {Record<string, unknown>} settings Workspace settings to copy.
 * @returns {Record<string, unknown>} Settings without credential values.
 */
export function withoutSecrets(settings)
{
    const copy = {};
    for(const [ key, value ] of Object.entries(settings))
    {
        if(SECRET_SETTING_PATTERN.test(key))
        {
            continue;
        }

        if(value && typeof value === 'object' && !Array.isArray(value))
        {
            copy[key] = withoutSecrets(value);
        }
        else
        {
            copy[key] = value;
        }
    }

    return copy;
}

/** @description Adds feature commands to the existing Perforce view. */
export class FeatureWorkspaceCommands
{
    /**
     * @description Initializes feature services and extension-owned feature workspace storage.
     * @param {vscode.ExtensionContext} context Extension lifecycle and storage.
     * @param {ConfigService} configService Shared configuration service from activation.
     */
    constructor(context, configService)
    {
        /**
         * @description Feature workspace service.
         * @type {FeatureWorkspaceService}
         */
        this.service = new FeatureWorkspaceService(featureStorage());

        /** @type {string} */
        this.previousStorage = path.join(context.globalStorageUri.fsPath, 'features');

        /** @type {string} */
        this.profileStorage = context.globalStorageUri.fsPath;

        /** @type {FeaturePromptRunner} */
        this.promptRunner = new FeaturePromptRunner(this.service, new CodexPromptAdapter(this.service));

        /** @type {string | undefined} */
        this.developmentPath = undefined;
        if(context.extensionMode === vscode.ExtensionMode.Development)
        {
            this.developmentPath = context.extensionPath;
        }

        /**
         * @description Prevents concurrent creation from this window.
         * @type {boolean}
         */
        this.busy = false;

        /** @type {FeatureTree | undefined} */
        this.tree = undefined;

        /**
         * @description Reads and writes project configuration.
         * @type {ConfigService}
         */
        this.configService = configService;

        /** @type {vscode.OutputChannel} */
        this.output = vscode.window.createOutputChannel('Perforce Feature Workspaces');
        context.subscriptions.push(this.output);
    }

    /**
     * @description Registers feature creation, recovery, setup and retirement commands.
     * @param {vscode.ExtensionContext} context Extension lifecycle.
     * @returns {void} Commands are disposed with the extension.
     */
    registerCommands(context)
    {
        this.tree = new FeatureTree(this.service);
        const view = vscode.window.createTreeView('perforce.features', { treeDataProvider: this.tree, showCollapseAll: false });
        const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(this.service.storage, '*.json'));
        const refreshTree = () => this.tree.refresh();
        context.subscriptions.push(this.tree, view, watcher);
        context.subscriptions.push(watcher.onDidCreate(refreshTree));
        context.subscriptions.push(watcher.onDidChange(refreshTree));
        context.subscriptions.push(watcher.onDidDelete(refreshTree));
        this.initializeRegistry();
        this.registerCommand(context, 'perforce.features.refresh', () => this.tree.refresh());
        this.registerCommand(context, 'perforce.features.prompt', item => this.select('prompt', item));
        this.registerCommand(context, 'perforce.features.new', () => this.create());
        this.registerCommand(context, 'perforce.features.open', item => this.select('open', item));
        this.registerCommand(context, 'perforce.features.inspect', item => this.select('inspect', item));
        this.registerCommand(context, 'perforce.features.resume', item => this.select('resume', item));
        this.registerCommand(context, 'perforce.features.delete', item => this.select('delete', item));
        this.registerCommand(context, 'perforce.features.setup', item => this.select('setup', item));
        this.registerCommand(context, 'perforce.features.codex', item => this.select('codex', item));
        const startPendingCodex = () => this.startPendingCodex();
        context.subscriptions.push(vscode.workspace.onDidGrantWorkspaceTrust(startPendingCodex));
        startPendingCodex();
    }

    /** @description Migrates saved records before the first tree refresh and reports startup failures. */
    async initializeRegistry()
    {
        try
        {
            await migrateFeatureRecords(this.previousStorage, this.service.storage);
            this.tree.refresh();
        }
        catch(error)
        {
            await vscode.window.showErrorMessage(featureErrorSummary(error));
        }
    }

    /**
     * @description Starts the pending prompt and reports a recoverable launch failure.
     * @param {string} prefix Context for a startup failure.
     * @returns {Promise<void>} Completes after launch or notification.
     */
    async startPendingCodex(prefix = 'Could not start the feature prompt')
    {
        try
        {
            await this.promptRunner.start();
        }
        catch(error)
        {
            await vscode.window.showErrorMessage(`${prefix}: ${error.message}`);
        }
    }

    /**
     * @description Registers a command with shared error reporting and disposal.
     * @param {vscode.ExtensionContext} context Extension lifecycle.
     * @param {string} command Command identifier.
     * @param {function(FeatureWorkspaceSetup=): Promise<void>} action Command action.
     * @returns {void} Registers the command for this extension instance.
     */
    registerCommand(context, command, action)
    {
        const ensureRegistry = () => migrateFeatureRecords(this.previousStorage, this.service.storage);
        const refresh = () => this.tree.refresh();
        const reportFailure = error => this.reportCommandFailure(command, error);
        async function executeAction(item)
        {
            try
            {
                await ensureRegistry();
                await action(item);
            }
            catch(error)
            {
                await reportFailure(error);
            }
            finally{ refresh(); }
        }

        const registration = vscode.commands.registerCommand(command, executeAction);
        context.subscriptions.push(registration);
    }

    /**
     * @description Records complete command diagnostics and provides a direct way to open them.
     * @param {string} command Failed feature command.
     * @param {Error} error Original command failure.
     * @returns {Promise<void>} Resolves after handling the notification.
     */
    async reportCommandFailure(command, error)
    {
        this.output.appendLine(`[${new Date().toISOString()}] ${command}`);
        this.output.appendLine(error.stack || String(error));
        if(error.stdout)
        {
            this.output.appendLine(`stdout:\n${error.stdout}`);
        }

        if(error.stderr)
        {
            this.output.appendLine(`stderr:\n${error.stderr}`);
        }

        if(error.cause)
        {
            this.output.appendLine(`Cause: ${error.cause.stack || error.cause}`);
        }

        const summary = featureErrorSummary(error, 'Perforce Feature Workspaces output');
        const selected = await vscode.window.showErrorMessage(summary, 'Show Log');
        if(selected === 'Show Log')
        {
            this.output.show(true);
        }
    }

    /**
     * @description Launches the running VS Code installation's CLI without relying on a shell or PATH shim.
     * @param {string[]} args Editor command-line arguments.
     * @returns {Promise<void>} Resolves after the CLI dispatches the window request.
     */
    async runEditorCommand(args)
    {
        const cli = path.join(vscode.env.appRoot, 'out', 'cli.js');
        const options = { windowsHide: true, env: { ELECTRON_RUN_AS_NODE: '1', VSCODE_DEV: '' } };
        await execa(process.execPath, [ cli, ...args ], options);
    }

    /**
     * @description Resolves settings in folder, workspace, user and default precedence.
     * @param {vscode.WorkspaceFolder} folder Context for resource-scoped configuration.
     * @returns {FeatureSettings} Feature and Perforce settings.
     */
    getFeatureSettings(folder)
    {
        const config = vscode.workspace.getConfiguration(undefined, folder.uri);
        const connection = this.configService.getPerforceConnection(folder.uri);
        let localDirectory = config.get('lgd.options.features.localDirectory');
        if(localDirectory)
        {
            localDirectory = localDirectory.replaceAll(`\${workspaceFolder}`, folder.uri.fsPath);
            localDirectory = path.resolve(folder.uri.fsPath, localDirectory);
        }

        return {
            mode: config.get('lgd.options.features.mode'),
            source: config.get('lgd.options.features.source'),
            sourceMain: config.get('lgd.options.features.sourceMain'),
            destination: config.get('lgd.options.features.destination'),
            localDirectory: localDirectory,
            profile: config.get('lgd.options.features.profile'),
            seedLocal: config.get('lgd.options.features.seedLocal'),
            seedDirectory: config.get('lgd.options.features.seedDirectory'),
            excludeUnsubmitted: config.get('lgd.options.features.excludeUnsubmitted'),
            setupTasks: config.get('lgd.options.features.setupTasks'),
            codexPrompt: config.get('lgd.options.features.codexPrompt'),
            charset: connection.charset,
            connection
        };
    }

    /**
     * @description Returns feature settings with localDirectory as written, before it is resolved against the folder path.
     * @param {vscode.WorkspaceFolder} folder Context for resource-scoped configuration.
     * @returns {FeatureSettings} Settings that are equal across folders sharing one configuration.
     */
    getComparableSettings(folder)
    {
        const config = vscode.workspace.getConfiguration(undefined, folder.uri);
        const settings = this.getFeatureSettings(folder);
        settings.localDirectory = config.get('lgd.options.features.localDirectory');
        return settings;
    }

    /**
     * @description Selects compatible local project folders, asking when mappings/settings differ.
     * @returns {Promise<FeatureSource|undefined>} Selected folders and their settings, or cancellation.
     */
    async selectSourceFolders()
    {
        let folders = vscode.workspace.workspaceFolders || [];
        if(!folders.length || folders.some(folder => folder.uri.scheme !== 'file') || vscode.env.remoteName)
        {
            throw new Error('Open a local Perforce project folder or multi-folder workspace first. Remote and virtual workspaces are not supported yet.');
        }

        let settings = this.getFeatureSettings(folders[0]);
        const firstComparable = JSON.stringify(this.getComparableSettings(folders[0]));
        if(folders.some(folder => JSON.stringify(this.getComparableSettings(folder)) !== firstComparable))
        {
            const selected = await vscode.window.showQuickPick(folders.map(folder => ({ label: folder.name, description: folder.uri.fsPath, folder })), {
                title: 'Folders have different Perforce settings. Choose the source project.'
            });
            if(!selected)
            {
                return;
            }

            folders = [selected.folder];
            settings = this.getFeatureSettings(selected.folder);
        }

        if(settings.source?.length)
        {
            const selectedNames = new Set(settings.source);
            folders = folders.filter(folder => selectedNames.has(folder.name) || selectedNames.has(folder.uri.fsPath));
            if(folders.length !== selectedNames.size)
            {
                throw new Error('lgd.options.features.source must contain unique names or absolute paths of currently open workspace folders. Add required dependencies to the workspace first.');
            }
        }

        return { settings, folders: folders.map(folder => ({ name: folder.name, path: folder.uri.fsPath })) };
    }

    /**
     * @description Creates a feature after reviewing the exact submitted source and destination.
     * @returns {Promise<void>} Completes after opening the new workspace or cancelling.
     */
    async create()
    {
        if(!vscode.workspace.isTrusted)
        {
            throw new Error('Trust this workspace before creating a Perforce feature.');
        }

        if(this.busy)
        {
            throw new Error('A feature workspace is already being created in this window.');
        }

        this.busy = true;
        try
        {
            const source = await this.selectSourceFolders();
            if(!source)
            {
                return;
            }

            const perforce = new PerforceService({ ...source.settings.connection, charset: source.settings.charset, cwd: source.folders[0].path });
            const prepare = async name =>
            {
                this.service.validateFeatureName(name);
                let settings = source.settings;
                if(!settings.destination)
                {
                    const context = await this.service.buildDestinationContext({ source, name, perforce });
                    const location = context.locations.find(value => !this.service.validateDestination(this.service.buildFeatureDestination(value, context), context));
                    if(!location)
                    {
                        throw new Error('Configure lgd.options.features.destination with an existing compatible depot location.');
                    }

                    settings = { ...settings, destination: this.service.buildDestinationSetting(location, context) };
                }

                const prepared = await this.service.prepareFeatureWorkspace({ ...source, settings, name, perforce });
                const profiles = await readAvailableProfiles(this.profileStorage);
                prepared.profileOptions = profiles.names;
                if(!profiles.names.includes(prepared.profile))
                {
                    prepared.profile = profiles.current;
                }

                prepared.settings = settings;
                prepared.taskOptions = await FeatureTasks.discover(source.folders);
                if(vscode.workspace.workspaceFile?.scheme === 'file')
                {
                    const document = await vscode.workspace.openTextDocument(vscode.workspace.workspaceFile);
                    const errors = [];
                    const workspace = parse(document.getText(), errors, { allowTrailingComma: true });
                    if(errors.length)
                    {
                        throw new Error('Fix JSON errors in the current workspace before creating a feature.');
                    }

                    prepared.editorSettings = withoutSecrets(workspace.settings || {});
                    prepared.editorWorkspace = { tasks: workspace.tasks, launch: workspace.launch, extensions: workspace.extensions };
                }

                return prepared;
            };

            const revise = (current, values) => this.service.reviseFeatureWorkspace(current, values, perforce);
            const save = plan => this.saveDefaults(plan, source.folders[0]);
            const reviewed = await showFeatureWorkspaceForm(undefined, revise, { prepare, save });
            if(!reviewed)
            {
                return;
            }

            await this.runFeatureSetup(reviewed, () => this.service.create(reviewed, perforce));
        }
        finally
        {
            this.busy = false;
        }
    }

    /**
     * @description Shows creation or recovery activity through opening the finished workspace.
     * @param {FeatureWorkspaceSetup} plan Reviewed or recovering feature.
     * @param {function(): Promise<FeatureWorkspaceSetup>} action Setup operation.
     * @param {boolean} [recovery] Whether this is recovery of a failed setup.
     * @returns {Promise<void>} Completes after setup and opening the editor.
     */
    async runFeatureSetup(plan, action, recovery = false)
    {
        const progress = new FeatureWorkspaceProgress(plan, recovery);
        const retry = async () =>
        {
            if(!vscode.workspace.isTrusted || this.busy)
            {
                throw new Error('Retry requires a trusted workspace and no other running feature operation.');
            }

            this.busy = true;
            try
            {
                progress.restart();
                await this.executeFeatureSetup(progress, plan, () => this.service.retry(plan));
            }
            finally{ this.busy = false; }
        };

        progress.enableControls(retry);
        await this.executeFeatureSetup(progress, plan, action);
    }

    /**
     * @description Runs one setup attempt with progress reporting and pause checkpoints.
     * @param {FeatureWorkspaceProgress} progress Shared progress view retained across retries.
     * @param {FeatureWorkspaceSetup} plan Feature being created or recovered.
     * @param {function(): Promise<FeatureWorkspaceSetup>} action Setup or retry operation.
     * @returns {Promise<void>} Completes after opening the workspace or displaying a failure.
     */
    async executeFeatureSetup(progress, plan, action)
    {
        const previousReporter = this.service.onProgress;
        const previousCheckpoint = this.service.beforeSetupStep;
        this.service.onProgress = event => progress.report(event);
        this.service.beforeSetupStep = () => progress.waitIfPaused();
        try
        {
            await progress.waitIfPaused();
            progress.report({ message: `Using submitted baseline ${plan.baseline}` });
            const workspace = await action();
            await progress.waitIfPaused();
            if(workspace.codexPrompt?.trim())
            {
                progress.report({ message: 'Codex prompt queued for the new feature window after setup.' });
            }

            progress.report({ message: `Open workspace: ${workspace.workspaceFile}` });
            await this.open(workspace);
            progress.report({ message: 'Opened VS Code workspace', completed: true });
            progress.finish();
        }
        catch(error)
        {
            progress.finish(error);
            throw error;
        }
        finally
        {
            this.service.onProgress = previousReporter;
            this.service.beforeSetupStep = previousCheckpoint;
        }
    }

    /**
     * @description Saves reusable creation choices in project scope without saving the feature name or client.
     * @param {FeatureWorkspaceSetup} plan Reviewed settings.
     * @param {SourceFolder} folder Source folder.
     * @returns {Promise<void>} Project defaults persisted.
     */
    async saveDefaults(plan, folder)
    {
        let destination = plan.destination;
        if(destination.endsWith(plan.name))
        {
            destination = `${destination.slice(0, -plan.name.length)}\${feature}`;
        }
        else
        {
            throw new Error('The destination must end with the feature name to save it as a reusable template.');
        }

        const values = {
            destination, localDirectory: path.dirname(plan.root), profile: plan.profile,
            seedLocal: plan.seedLocal, seedDirectory: plan.seedDirectory,
            excludeUnsubmitted: plan.excludeUnsubmitted, setupTasks: plan.setupTasks, codexPrompt: plan.codexPrompt || ''
        };

        const configuration = vscode.workspace.getConfiguration(undefined, vscode.Uri.file(folder.path));
        for(const [ name, value ] of Object.entries(values))
        {
            const key = `lgd.options.features.${name}`;
            let target = vscode.ConfigurationTarget.Workspace;
            if(configuration.inspect(key)?.workspaceFolderValue !== undefined)
            {
                target = vscode.ConfigurationTarget.WorkspaceFolder;
            }

            await configuration.update(key, value, target);
        }
    }

    /**
     * @description Reviews deletion eligibility and asks for the exact local or depot removal action.
     * @param {FeatureWorkspaceSetup} plan Selected feature.
     * @returns {Promise<void>} Deletion completed or canceled.
     */
    async deleteFeature(plan)
    {
        if(!vscode.workspace.isTrusted || this.busy)
        {
            throw new Error('Deletion requires a trusted workspace and no running feature operation.');
        }

        this.busy = true;
        const progress = new FeatureWorkspaceProgress(plan, false, 'retire');
        const previousReporter = this.service.onProgress;
        this.service.onProgress = event => progress.report(event);
        try
        {
            const retirement = new FeatureRetirement(this.service);
            progress.report({ message: 'Checking files and submitted integration history…' });
            const inspection = await retirement.inspect(plan);
            if(!inspection.canDelete)
            {
                if(inspection.workspaceBlockers?.length)
                {
                    progress.enableForceDelete(() => this.forceDeleteFeature(plan, progress));
                }

                throw new Error(inspection.blockers.join('\n\n'));
            }

            const choice = await this.chooseDeleteAction(plan);
            if(!choice)
            {
                progress.finish(undefined, 'Deletion canceled.');
                return;
            }

            let confirmUnintegrated = false;
            if(choice.deleteBranch && inspection.unintegrated.length)
            {
                const confirm = await vscode.window.showWarningMessage(`Feature ${plan.name} has submitted work not integrated back into ${plan.sourceMain}. Delete its branch anyway? Depot history will remain available.`, { modal: true }, 'Delete unintegrated feature');
                if(confirm !== 'Delete unintegrated feature')
                {
                    progress.finish(undefined, 'Deletion canceled.');
                    return;
                }

                confirmUnintegrated = true;
            }
            else
            {
                const confirm = await vscode.window.showWarningMessage(`Delete ${plan.root} and client ${plan.client}? Ignored local files will also be removed.`, { modal: true }, 'Delete feature');
                if(confirm !== 'Delete feature')
                {
                    progress.finish(undefined, 'Deletion canceled.');
                    return;
                }
            }

            await retirement.retire(plan, { deleteBranch: choice.deleteBranch, confirmUnintegrated });
            progress.finish(undefined, 'Feature deleted and removed from the saved feature list. Depot history was preserved.');
        }
        catch(error)
        {
            progress.finish(error);
            throw error;
        }
        finally
        {
            this.service.onProgress = previousReporter;
            this.busy = false;
        }
    }

    /**
     * @description Offers the local-only or branch deletion scope for a retirement attempt.
     * @param {FeatureWorkspaceSetup} plan Selected feature.
     * @param {boolean} [force] Whether the action bypasses local workspace file checks.
     * @returns {Promise<object|undefined>} Selected deletion scope or cancellation.
     */
    chooseDeleteAction(plan, force = false)
    {
        const title = force ? `Force delete ${plan.name}` : `Delete ${plan.name}`;
        const description = force ? 'Ignore modified, missing and untracked local files; Perforce safety checks still apply' : 'Keep the Perforce branch and its history';
        return vscode.window.showQuickPick([
            { label: force ? 'Force delete local checkout and client' : 'Delete local checkout and client', description, deleteBranch: false },
            { label: force ? 'Force delete checkout, client and Perforce branch' : 'Delete checkout, client and Perforce branch', description: 'Submit branch deletion; preserve depot history', deleteBranch: true }
        ], { title, placeHolder: plan.root });
    }

    /**
     * @description Force-cleans a blocked retirement after server-side safety checks and explicit warnings.
     * @param {FeatureWorkspaceSetup} plan Selected feature.
     * @param {FeatureWorkspaceProgress} progress Existing retirement progress view.
     * @returns {Promise<void>} Force deletion completed, canceled or failed.
     */
    async forceDeleteFeature(plan, progress)
    {
        if(!vscode.workspace.isTrusted || this.busy)
        {
            throw new Error('Force deletion requires a trusted workspace and no running feature operation.');
        }

        const choice = await this.chooseDeleteAction(plan, true);
        if(!choice)
        {
            return;
        }

        this.busy = true;
        const retirement = new FeatureRetirement(this.service);
        const previousReporter = this.service.onProgress;
        try
        {
            const inspection = await retirement.inspect(plan, undefined, { checkWorkspaceFiles: false });
            if(!inspection.canDelete)
            {
                throw new Error(inspection.blockers.join('\n\n'));
            }

            if(choice.deleteBranch && inspection.unintegrated.length)
            {
                const confirm = await vscode.window.showWarningMessage(`Feature ${plan.name} has submitted work not integrated back into ${plan.sourceMain}. Force delete its branch anyway? Depot history will remain available.`, { modal: true }, 'Force delete unintegrated feature');
                if(confirm !== 'Force delete unintegrated feature')
                {
                    return;
                }
            }

            const message = choice.deleteBranch ? `Force delete ${plan.root}, client ${plan.client} and branch ${plan.destination}? All local files will be removed.` : `Force delete ${plan.root} and client ${plan.client}? All local files will be removed.`;
            const confirm = await vscode.window.showWarningMessage(message, { modal: true }, 'Force delete feature');
            if(confirm !== 'Force delete feature')
            {
                return;
            }

            this.service.onProgress = event => progress.report(event);
            progress.restart('Force deleting feature');
            await retirement.retire(plan, { deleteBranch: choice.deleteBranch, confirmUnintegrated: true, force: true });
            progress.finish(undefined, 'Feature force-deleted and removed from the saved feature list. Depot history was preserved.');
        }
        catch(error)
        {
            progress.finish(error);
            throw error;
        }
        finally
        {
            this.service.onProgress = previousReporter;
            this.busy = false;
        }
    }

    /**
     * @description Explicitly retries unfinished saved setup commands with the shared progress form.
     * @param {FeatureWorkspaceSetup} plan Selected feature.
     * @returns {Promise<void>} Task execution and saved state updated.
     */
    async runSavedTasks(plan)
    {
        if(!vscode.workspace.isTrusted || this.busy || !plan.steps.includes('write-workspace') || plan.state === 'retired')
        {
            throw new Error('Setup tasks require a trusted, created feature and no active operation.');
        }

        const summary = (plan.setupTasks || []).map(task => `${task.folder}: ${task.command}`).join('\n');
        const accepted = await vscode.window.showWarningMessage(`Run unfinished setup commands in ${plan.root}?\n${summary}`, { modal: true }, 'Run tasks');
        if(accepted !== 'Run tasks')
        {
            return;
        }

        this.busy = true;
        const progress = new FeatureWorkspaceProgress(plan, false, 'tasks');
        const previousReporter = this.service.onProgress;
        this.service.onProgress = event => progress.report(event);
        try
        {
            await withFeatureLock(this.service.storage, () => FeatureTasks.run(plan, this.service));
            Object.assign(plan, { state: 'ready' });
            delete plan.error;
            delete plan.failedStage;
            await this.service.save(plan);
            progress.finish(undefined, 'Setup commands completed.');
            await this.startPendingCodex('Setup completed, but Codex could not start');
        }
        catch(error)
        {
            plan.failedStage = plan.state;
            plan.state = 'failed';
            plan.error = error.message;
            await this.service.save(plan);
            progress.finish(error);
            throw error;
        }
        finally
        {
            this.service.onProgress = previousReporter;
            this.busy = false;
        }
    }

    /**
     * @description Opens a saved feature in a native VS Code window with its requested profile.
     * @param {FeatureWorkspaceSetup} featureWorkspace Saved feature workspace ready to open.
     * @returns {Promise<void>} Completes after dispatching the window open request.
     */
    async open(featureWorkspace)
    {
        if(featureWorkspace.state !== 'ready' || !featureWorkspace.workspaceFile)
        {
            throw new Error('This feature workspace is incomplete. Use Inspect Feature Workspace to review its setup progress before resuming.');
        }

        if(this.developmentPath)
        {
            const developmentPath = await ensureDevelopmentLink(this.service.storage, this.developmentPath, featureWorkspace.workspaceFile);
            const args = [ '--new-window', '--extensionDevelopmentPath', developmentPath ];
            if(featureWorkspace.profile)
            {
                args.push('--profile', featureWorkspace.profile);
            }

            args.push(featureWorkspace.workspaceFile);
            await this.runEditorCommand(args);
            return;
        }

        const options = { forceNewWindow: true };
        if(featureWorkspace.profile)
        {
            options.forceProfile = featureWorkspace.profile;
        }

        await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(featureWorkspace.workspaceFile), options);
    }

    /**
     * @description Reuses the text and image composer for a selected completed feature.
     * @param {FeatureWorkspaceSetup} plan Selected feature.
     * @returns {Promise<void>} Prompt queued and feature opened.
     */
    async promptFeature(plan)
    {
        if(!vscode.workspace.isTrusted || plan.state !== 'ready')
        {
            throw new Error('Prompts require a trusted, completed feature workspace.');
        }

        const validate = (current, values) => ({ ...current,
            codexPrompt: this.service.validateCodexPrompt(values.codexPrompt),
            codexApprovalMode: validateCodexApprovalMode(values.codexApprovalMode),
            codexImages: validateImageAttachments(values.codexImages) });

        const updated = await showFeatureWorkspaceForm({ ...plan, codexPrompt: '', codexImages: [] }, validate, { promptOnly: true });
        if(updated)
        {
            await this.dispatchPrompt(updated);
        }
    }

    /**
     * @description Queues a prompt for the selected feature window without changing other feature fields.
     * @param {FeatureWorkspaceSetup} plan Selected feature and prompt.
     * @returns {Promise<void>} Interactive Codex launch requested.
     */
    async dispatchPrompt(plan)
    {
        if(!vscode.workspace.isTrusted || !plan.codexPrompt?.trim())
        {
            throw new Error('Use Prompt with Codex to enter a prompt for this feature first.');
        }

        const progress = new FeatureWorkspaceProgress(plan, false, 'codex');
        try
        {
            progress.report({ message: 'Saving the prompt for this feature…' });
            await withFeatureLock(this.service.storage, async () =>
            {
                const current = (await this.service.listFeatureWorkspaces()).find(record => record.identifier === plan.identifier);
                if(current?.state !== 'ready')
                {
                    throw new Error('The feature must finish setup before starting Codex.');
                }

                current.codexPrompt = plan.codexPrompt;
                current.codexApprovalMode = validateCodexApprovalMode(plan.codexApprovalMode);
                current.codexImages = plan.codexImages || [];
                delete current.codexStartedAt;
                await this.service.save(current);
            });

            const currentWindow = await this.promptRunner.current();
            if(currentWindow?.identifier === plan.identifier)
            {
                await this.promptRunner.start(false, progress);
            }
            else
            {
                progress.report({ message: 'Opening the feature workspace to start Codex…', completed: true });
                await this.open(plan);
                progress.finish(undefined, 'Prompt saved. Codex startup progress will appear in the feature window.');
            }
        }
        catch(error)
        {
            progress.finish(error);
            throw error;
        }
    }

    /**
     * @description Selects a saved feature workspace to open or inspect without modifying server data.
     * @param {string} action Whether to open, inspect or resume a feature workspace.
     * @param {FeatureWorkspaceSetup} [item] Feature row supplied by sidebar actions.
     * @returns {Promise<void>} Completes after selection or cancellation.
     */
    async select(action, item)
    {
        const selection = await pickFeatureWorkspace(this.service, action, item);
        if(!selection)
        {
            return;
        }

        if(action === 'prompt')
        {
            await this.promptFeature(selection.featureWorkspace);
        }
        else if(action === 'codex')
        {
            await this.dispatchPrompt(selection.featureWorkspace);
        }
        else if(action === 'delete')
        {
            await this.deleteFeature(selection.featureWorkspace);
        }
        else if(action === 'setup')
        {
            await this.runSavedTasks(selection.featureWorkspace);
        }
        else if(action === 'inspect')
        {
            const document = await vscode.workspace.openTextDocument(path.join(this.service.storage, `${selection.featureWorkspace.identifier}.json`));
            await vscode.window.showTextDocument(document);
        }
        else if(action === 'resume')
        {
            if(!vscode.workspace.isTrusted || this.busy)
            {
                throw new Error('Recovery requires a trusted workspace and no running feature creation.');
            }

            this.busy = true;
            try
            {
                // The service records setup failures under the feature lock; opening errors must not mark a resumed feature as failed.
                await this.runFeatureSetup(selection.featureWorkspace, () => this.service.resume(selection.featureWorkspace), true);
            }
            finally
            {
                this.busy = false;
            }
        }
        else
        {
            await this.open(selection.featureWorkspace);
        }
    }
}
