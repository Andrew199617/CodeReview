import * as vscode from 'vscode';
import path from 'node:path';
import { withFeatureLock } from '#SRC/Features/FeatureRegistry.js';
import { FeatureFiles } from '#SRC/Features/FeatureFiles.js';

/** @import { FeatureWorkspaceService } from '#SRC/Features/FeatureWorkspaceService.js' */
/** @import { FeatureWorkspaceProgress } from '#SRC/Features/FeatureWorkspaceProgress.js' */

/** @typedef {{text: string, startedAt?: string}} FeaturePromptState */
/** @typedef {{cwd: string, progress: FeatureWorkspaceProgress}} FeaturePromptContext */
/**
 * @typedef {object} FeaturePromptAdapter
 * @property {string} name Provider name shown when a saved prompt is missing.
 * @property {function(object): FeaturePromptState} getPrompt Reads the provider's saved prompt and launch marker.
 * @property {function(object): FeatureWorkspaceProgress} createProgress Opens the provider's startup progress view.
 * @property {function(object, FeaturePromptContext): Promise<void>} start Prepares attachments, persists launch state, and starts the provider with progress reporting and startup rollback.
 */

/** @description Starts the saved prompt once, in the window displaying its completed feature workspace. */
export class FeaturePromptRunner
{
    /**
     * @description Binds the prompt handoff to the shared feature registry.
     * @param {FeatureWorkspaceService} service Shared feature service.
     * @param {FeaturePromptAdapter} adapter Provider-specific prompt preparation and startup.
     */
    constructor(service, adapter)
    {
        /** @type {FeatureWorkspaceService} */
        this.service = service;

        /** @type {FeaturePromptAdapter} */
        this.adapter = adapter;
    }

    /**
     * @description Finds only the ready feature represented by this window's exact workspace file.
     * @returns {Promise<object|undefined>} Matching record.
     */
    async current()
    {
        if(!vscode.workspace.isTrusted || vscode.workspace.workspaceFile?.scheme !== 'file')
        {
            return undefined;
        }

        const workspace = path.resolve(vscode.workspace.workspaceFile.fsPath);
        const records = await this.service.listFeatureWorkspaces();

        return records.find(plan => plan.state === 'ready' && plan.workspaceFile && path.relative(path.resolve(plan.workspaceFile), workspace) === '');
    }

    /**
     * @description Launches automatically once after setup, or explicitly retries the current feature prompt.
     * @param {boolean} [retry] Whether the user explicitly requested another launch.
     * @param {FeatureWorkspaceProgress} [progress] Prompt dispatch progress view.
     * @returns {Promise<void>} Provider started when a prompt is pending.
     */
    async start(retry = false, progress)
    {
        const current = await this.current();
        const prompt = current && this.adapter.getPrompt(current);
        if(!prompt?.text?.trim())
        {
            if(retry)
            {
                throw new Error(`Open a completed feature workspace with a saved ${this.adapter.name} prompt first.`);
            }

            return;
        }

        if(prompt.startedAt && !retry)
        {
            return;
        }

        progress ??= this.adapter.createProgress(current);
        try
        {
            await withFeatureLock(this.service.storage, async () =>
            {
                const plan = await this.current();
                if(!plan || this.adapter.getPrompt(plan).startedAt && !retry)
                {
                    return;
                }

                let cwd = plan.root;
                if(plan.scopes.length === 1)
                {
                    cwd = plan.scopes[0].local;
                }

                if(path.resolve(cwd) !== path.resolve(plan.root))
                {
                    FeatureFiles.contained(plan.root, path.relative(plan.root, cwd));
                }

                await FeatureFiles.assertOrdinaryPath(cwd);
                await this.adapter.start(plan, { cwd, progress });
            });
        }
        catch(error)
        {
            progress.finish(error);
            throw error;
        }
    }
}
