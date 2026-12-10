import * as vscode from 'vscode';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';

/** @import { FeatureWorkspaceSetup } from '#SRC/Features/FeatureWorkspaceService.js' */

/** @typedef {Partial<Pick<FeatureWorkspaceSetup, 'name' | 'destination' | 'client' | 'root' | 'profile' | 'seedLocal' | 'seedDirectory' | 'excludeUnsubmitted' | 'setupTasks' | 'codexPrompt' | 'codexImages' | 'codexApprovalMode'>>} FeatureFormValues */
/** @typedef {{action: 'cancel' | 'prepare' | 'review' | 'create' | 'save' | 'prompt', values?: FeatureFormValues}} FeatureFormMessage */


/**
 * @description Renders the React webview with an escaped initial model and a nonce-protected local bundle.
 * @param {FeatureWorkspaceSetup} plan Reviewed setup, or undefined for name entry.
 * @param {string} [notice] Previous action result.
 * @returns {string} Self-contained themed form.
 */
export function featureFormHtml(plan, notice = '')
{
    const nonce = randomUUID();
    const script = readFileSync(new URL('../../dist/feature-form.js', import.meta.url), 'utf8');
    const styles = readFileSync(new URL('../../dist/feature-form.css', import.meta.url), 'utf8');
    const initial = JSON.stringify({ plan: plan || null, notice }).replaceAll('<', '\\u003c');

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Feature workspace</title>
<style nonce="${nonce}">${styles}</style>
</head>
<body>
<div id="feature-form"></div>
<script id="initial-model" type="application/json" nonce="${nonce}">${initial}</script>
<script nonce="${nonce}">${script}</script>
</body>
</html>`;
}

/**
 * @description Opens an editable setup and returns only the explicitly accepted reviewed plan.
 * @param {FeatureWorkspaceSetup|undefined} initial Prepared setup, or a name-only entry form.
 * @param {function(FeatureWorkspaceSetup, FeatureFormValues): Promise<FeatureWorkspaceSetup>} revise Validates edited fields.
 * @param {{prepare?: function(string): Promise<FeatureWorkspaceSetup>, save?: function(FeatureWorkspaceSetup): Promise<void>}} actions Preparation and project-default persistence.
 * @returns {Promise<FeatureWorkspaceSetup|undefined>} Accepted setup, or undefined on cancellation.
 */
export function showFeatureWorkspaceForm(initial, revise, actions = {})
{
    const panelOptions = { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [] };
    const panel = vscode.window.createWebviewPanel('perforce.featureSetup', actions.promptOnly ? 'Prompt with Codex' : 'Create Feature Workspace', vscode.ViewColumn.Active, panelOptions);
    let plan = initial;
    let reviewed = Boolean(initial);
    let busy = false;
    let closed = false;
    function render(current, notice = '')
    {
        return featureFormHtml(actions.promptOnly ? { ...current, promptOnly: true } : current, notice);
    }

    /** @description Stores a freshly prepared plan before displaying its fields. */
    function acceptPrepared(prepared)
    {
        plan = prepared;
    }

    /** @description Commits reviewed values while the form request owns the busy guard. */
    async function acceptReviewed(updated, notice)
    {
        plan = updated;
        reviewed = true;
        await panel.webview.postMessage({ reviewed: plan, notice });
    }

    /** @description Releases the form request guard after success or failure. */
    function finishRequest()
    {
        busy = false;
    }

    panel.webview.html = render(plan);

    return new Promise(resolve =>
    {
        const subscriptions = [];

        /** @description Disposes handlers and resolves a canceled or closed form. */
        function close()
        {
            closed = true;
            for(const subscription of subscriptions)
            {
                subscription.dispose();
            }

            resolve(undefined);
        }

        /**
         * @description Handles edits without creating server resources.
         * @param {FeatureFormMessage} message Form action and editable fields.
         * @returns {Promise<void>} Updated form or accepted setup.
         */
        async function receive(message)
        {
            if(message?.action === 'cancel')
            {
                panel.dispose();

                return;
            }

            if(busy || closed || ![ 'prepare', 'review', 'create', 'save', 'prompt' ].includes(message?.action))
            {
                return;
            }

            busy = true;
            try
            {
                if(actions.promptOnly)
                {
                    if(message.action !== 'prompt')
                    {
                        return;
                    }

                    const updated = await revise(plan, message.values || {});
                    if(!updated.codexPrompt?.trim())
                    {
                        throw new Error('Enter a prompt for Codex.');
                    }

                    if(!closed)
                    {
                        resolve(updated);
                        panel.dispose();
                    }

                    return;
                }

                let status = 'Checking setup values and Perforce destination availability…';
                if(message.action === 'prepare')
                {
                    status = 'Loading feature setup from Perforce…';
                }

                if(message.action === 'save')
                {
                    status = 'Validating setup before saving defaults…';
                }

                if(message.action === 'create')
                {
                    status = 'Checking reviewed values before starting workspace creation…';
                }

                await panel.webview.postMessage({ status });
                console.info(`[Feature setup] Received ${message.action} request.`);
                const values = message.values;
                if(message.action === 'prepare' && !plan)
                {
                    const prepared = await actions.prepare(values?.name);
                    if(!closed)
                    {
                        acceptPrepared(prepared);
                        await panel.webview.postMessage({ prepared: plan });
                    }

                    return;
                }

                if(!plan)
                {
                    throw new Error('Enter the feature name first.');
                }

                const fields = [ 'name', 'destination', 'client', 'root', 'profile' ];
                if(!values || fields.some(key => typeof values[key] !== 'string'))
                {
                    throw new Error('Complete all setup fields.');
                }

                const optionFields = [ 'seedLocal', 'seedDirectory', 'excludeUnsubmitted', 'setupTasks', 'codexPrompt', 'codexImages', 'codexApprovalMode' ];
                const fieldChanged = fields.some(key => values[key] !== plan[key]);
                const optionChanged = optionFields.some(key => values[key] !== undefined && !isDeepStrictEqual(values[key], plan[key]));
                const changed = fieldChanged || optionChanged;
                if(message.action === 'create' && reviewed && !changed)
                {
                    resolve(plan);
                    panel.dispose();

                    return;
                }

                await panel.webview.postMessage({ status: 'Validating setup and checking Perforce destination availability…' });
                const updated = await revise(plan, values);
                let notice = 'Setup reviewed. Select Create and Open to create the feature workspace.';
                if(message.action === 'save' && !closed)
                {
                    await actions.save(updated);
                    notice = 'Defaults saved for this project.';
                }

                if(!closed)
                {
                    await acceptReviewed(updated, notice);
                }
            }
            catch(error)
            {
                if(!closed)
                {
                    const detail = error?.message || String(error) || 'Unknown error';
                    const description = `Feature setup (${message.action}) failed: ${detail}`;
                    console.error(description, error);
                    try
                    {
                        await panel.webview.postMessage({ error: description });
                    }
                    finally
                    {
                        await vscode.window.showErrorMessage(description);
                    }
                }
            }
            finally
            {
                finishRequest();
                console.info(`[Feature setup] Finished ${message.action} request.`);
            }
        }

        subscriptions.push(panel.onDidDispose(close));
        subscriptions.push(panel.webview.onDidReceiveMessage(receive));
    });
}
