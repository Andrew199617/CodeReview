import * as vscode from 'vscode';
import * as filesystem from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { validateCodexApprovalMode } from '#SRC/Features/CodexPermissions.js';
import { saveImageAttachments } from '#SRC/Features/Images/ImageAttachments.js';
import { FeatureWorkspaceProgress } from '#SRC/Features/FeatureWorkspaceProgress.js';
import { watchPromptProgress } from '#SRC/Features/FeaturePromptProgress.js';
import { findNodeRuntime } from '#SRC/Shared/LgdEnvironment.js';

/** @import { FeatureWorkspaceService } from '#SRC/Features/FeatureWorkspaceService.js' */
/** @import { FeaturePromptAdapter, FeaturePromptContext, FeaturePromptState } from '#SRC/Features/FeaturePromptRunner.js' */

/**
 * @description Adapts saved Codex prompts to the interactive CLI and its startup progress.
 * @implements {FeaturePromptAdapter}
 */
export class CodexPromptAdapter
{
    /**
     * @description Binds Codex request files and launch state to the feature registry.
     * @param {FeatureWorkspaceService} service Shared feature service.
     */
    constructor(service)
    {
        /** @type {FeatureWorkspaceService} */
        this.service = service;

        /** @type {string} */
        this.name = 'Codex';
    }

    /**
     * @description Reads the saved Codex prompt and automatic-start marker.
     * @param {object} plan Saved feature record.
     * @returns {FeaturePromptState} Provider-independent prompt state.
     */
    getPrompt(plan)
    {
        return { text: plan.codexPrompt || '', startedAt: plan.codexStartedAt };
    }

    /**
     * @description Opens the existing Codex startup progress view.
     * @param {object} plan Saved feature record.
     * @returns {FeatureWorkspaceProgress} Prompt dispatch progress view.
     */
    createProgress(plan)
    {
        return new FeatureWorkspaceProgress(plan, false, 'codex');
    }

    /**
     * @description Persists the launch marker, or clears it when startup fails.
     * @param {object} plan Saved feature record.
     * @param {string} [startedAt] Launch timestamp, omitted when restoring retry state.
     * @returns {Promise<void>} Updated feature record saved.
     */
    saveStartedAt(plan, startedAt)
    {
        if(startedAt)
        {
            plan.codexStartedAt = startedAt;
        }
        else
        {
            delete plan.codexStartedAt;
        }

        return this.service.save(plan);
    }

    /**
     * @description Prepares saved attachments and starts Codex, restoring retry state if terminal startup fails.
     * @param {object} plan Saved feature record.
     * @param {FeaturePromptContext} context Validated working directory and startup progress.
     * @returns {Promise<void>} Interactive terminal opened with retained lifecycle diagnostics.
     */
    async start(plan, context)
    {
        const { progress } = context;
        const { requestPath, statusPath } = await this._prepareRequest(plan, context);

        await this.saveStartedAt(plan, new Date().toISOString());
        const monitor = watchPromptProgress(statusPath, progress, this.name);

        try
        {
            const terminal = await this._createTerminal(plan, context, requestPath);
            monitor.attach(terminal);

            progress.report({ message: 'Opening Codex terminal. Waiting for launcher status.', completed: true });
            terminal.show(true);
        }
        catch(error)
        {
            monitor.dispose();
            await this.saveStartedAt(plan);

            if(error.code === 'NODE_RUNTIME_NOT_FOUND')
            {
                throw new Error('Node.js was not found on PATH. Install Node.js and restart VS Code, then send the Codex prompt again. Interactive Codex requires the console Node.js runtime.', { cause: error });
            }

            throw error;
        }
    }

    /**
     * @description Saves prompt attachments and initializes the request and launch-specific status files.
     * @param {object} plan Saved feature record.
     * @param {FeaturePromptContext} context Validated working directory and startup progress.
     * @returns {Promise<{requestPath: string, statusPath: string}>} Prepared launcher file paths.
     */
    async _prepareRequest(plan, context)
    {
        const { cwd, progress } = context;
        const codexApprovalMode = validateCodexApprovalMode(plan.codexApprovalMode);
        const requestPath = path.join(this.service.storage, `${plan.identifier}.codex-request.json`);
        const statusPath = path.join(this.service.storage, `${plan.identifier}.${randomUUID()}.codex-status.jsonl`);

        progress.report({ message: 'Preparing Codex prompt and attachments.', completed: true });
        const imageDirectory = path.join(cwd, 'artifacts', 'codex', plan.identifier);
        const images = await saveImageAttachments(plan.codexImages, plan, imageDirectory);
        await this.service.save(plan);

        await filesystem.writeFile(statusPath, '');
        const request = { cwd, prompt: plan.codexPrompt, codexApprovalMode, images, statusPath };
        const content = JSON.stringify(request, null, 2).replaceAll('\n', '\r\n');
        await filesystem.writeFile(requestPath, `${content}\r\n`);

        return { requestPath, statusPath };
    }

    /**
     * @description Locates the console runtime and creates the terminal with the feature's Perforce settings.
     * @param {object} plan Saved feature record.
     * @param {FeaturePromptContext} context Validated working directory and startup progress.
     * @param {string} requestPath Prepared Codex launcher request file.
     * @returns {Promise<vscode.Terminal>} Terminal ready for lifecycle tracking and display.
     */
    async _createTerminal(plan, context, requestPath)
    {
        const { cwd, progress } = context;
        progress.report({ message: 'Locating the Node.js console runtime.', completed: true });
        const runtime = await findNodeRuntime();

        const options = {
            name: `Codex: ${plan.name}`,
            cwd,
            shellPath: runtime,
            shellArgs: [ fileURLToPath(new URL('./CodexCli.js', import.meta.url)), requestPath ],
            env: {
                ELECTRON_RUN_AS_NODE: null,
                P4CLIENT: plan.client,
                P4PORT: plan.connection.port,
                P4USER: plan.connection.user,
                P4CHARSET: plan.connection.charset || '',
                P4CONFIG: plan.configName || '.p4config'
            },
            isTransient: true
        };

        return vscode.window.createTerminal(options);
    }
}
