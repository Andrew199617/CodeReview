import * as vscode from 'vscode';

/** @import { PerforceConnection } from '#SRC/Shared/PerforceService.js' */

/** @typedef {'client' | 'user' | 'port'} ConnectionField */
/**
 * @typedef {Object} ActiveConnectionSetting
 * @property {string} value Effective field value.
 * @property {string} key Setting that supplies the value, or the LGD key when un-configured.
 * @property {vscode.ConfigurationTarget} target Project scope for writes; user defaults get a workspace override.
 */


/** @description Provides settings for the Perforce extension. */
export class ConfigService
{
    constructor() { }

    /** Get the list of review users from configuration or environment variables. @returns {string[]} An array of trimmed review user strings. */
    getReviewUsers()
    {
        const config = vscode.workspace.getConfiguration();
        const reviewUsers = config.get('lgd.options.reviewUsers') || config.get('perforce.reviewUsers');
        if(Array.isArray(reviewUsers))
        {
            return reviewUsers
                .filter(user => !!user)
                .map(user => String(user).trim())
                .filter(user => user.length > 0);
        }

        const envUsers = (process.env.REVIEW_USERS || process.env.P4_REVIEW_USERS || '').split(',');
        const users = envUsers.map(user => String(user || '').trim()).filter(user => user);
        return users;
    }

    /** Get the Swarm URL from configuration. @returns {string | undefined} */
    getSwarmUrl()
    {
        const config = vscode.workspace.getConfiguration();
        const swarmUrl = config.get('lgd.options.swarmUrl') || config.get('perforce.swarmUrl');
        return swarmUrl && typeof swarmUrl === 'string' ? swarmUrl.trim().replace(/\/$/, '') : undefined;
    }

    /** Get the OpenAI API key from configuration. @returns {string | undefined} The OpenAI API key if set. */
    getOpenAIKey()
    {
        const config = vscode.workspace.getConfiguration();
        const nested = config.get('lgd.options.openAI.apiKey') || config.get('perforce.openAI.apiKey');
        if(nested)
        {
            return nested;
        }

        const openAI = config.get('lgd.options.openAI') || config.get('perforce.openAI');
        if(openAI && typeof openAI === 'string')
        {
            return openAI;
        }

        if(openAI && typeof openAI === 'object' && openAI.apiKey)
        {
            return openAI.apiKey;
        }

        return undefined;
    }

    /**
     * Set the OpenAI API key in configuration.
     * @param {string} apiKey - The OpenAI API key to set.
     * @returns {Promise<boolean>} Resolves to true when the key is successfully set.
     */
    async setOpenAIKey(apiKey)
    {
        try
        {
            const config = vscode.workspace.getConfiguration();
            await config.update('lgd.options.openAI.apiKey', apiKey, vscode.ConfigurationTarget.Global);

            const existing = config.get('lgd.options.openAI');
            if(!existing || typeof existing !== 'object')
            {
                await config.update('lgd.options.openAI', { apiKey }, vscode.ConfigurationTarget.Global);
            }

            vscode.window.showInformationMessage('OpenAI API Key saved to settings.');
            return true;
        }
        catch(error)
        {
            vscode.window.showErrorMessage(`Failed to save OpenAI API Key: ${error && error.message ? error.message : String(error)}`);
            return false;
        }
    }

    /** Get the OpenAI model from configuration. @returns {string | undefined} The OpenAI model if set. */
    getOpenAIModel()
    {
        const config = vscode.workspace.getConfiguration();
        const nested = config.get('lgd.options.openAI.model') || config.get('perforce.openAI.model');
        if(nested)
        {
            return nested;
        }

        const openAI = config.get('lgd.options.openAI') || config.get('perforce.openAI');
        if(openAI && typeof openAI === 'object' && openAI.model)
        {
            return openAI.model;
        }

        return undefined;
    }

    /**
     * @description Resolves the active review connection, using project settings precedence.
     * @param {vscode.Uri} [resource] Optional workspace folder context.
     * @returns {PerforceConnection} Perforce port, user, client and optional charset.
     */
    getPerforceConnection(resource)
    {
        return this.resolvePerforceConnection(this.getProjectConfiguration(resource));
    }

    /**
     * @description Resolves connection values with explicit LGD overrides and standard Perforce defaults.
     * @param {vscode.WorkspaceConfiguration} configuration VS Code configuration supporting inspect and get.
     * @returns {PerforceConnection} Effective port, user, client and charset.
     */
    resolvePerforceConnection(configuration)
    {
        const connection = {
            client: this.resolveConnectionField(configuration, 'client').value,
            user: this.resolveConnectionField(configuration, 'user').value,
            port: this.resolveConnectionField(configuration, 'port').value,
            charset: configuration.get('lgd.options.features.charset') || ''
        };

        return connection;
    }

    /**
     * @description Finds the effective value and project write location for one connection field.
     * @param {vscode.WorkspaceConfiguration} configuration Resource-scoped settings.
     * @param {ConnectionField} field Connection field to resolve.
     * @returns {ActiveConnectionSetting} Value, setting key and project write scope.
     */
    resolveConnectionField(configuration, field)
    {
        const overrideKey = `lgd.options.perforce${field[0].toUpperCase() + field.slice(1)}`;
        const standardKey = `perforce.${field}`;
        const override = configuration.inspect(overrideKey);
        const standard = configuration.inspect(standardKey);
        for(const scope of [ 'workspaceFolderValue', 'workspaceValue', 'globalValue' ])
        {
            let key = overrideKey;
            let setting = override?.[scope];
            if(setting === undefined || setting === null)
            {
                key = standardKey;
                setting = standard?.[scope];
            }

            if(setting !== undefined && setting !== null)
            {
                let target = vscode.ConfigurationTarget.Workspace;
                if(scope === 'workspaceFolderValue')
                {
                    target = vscode.ConfigurationTarget.WorkspaceFolder;
                }

                const value = typeof setting === 'string' ? setting.trim() : '';
                return { value, key, target };
            }
        }

        return { value: standard?.defaultValue || '', key: overrideKey, target: vscode.ConfigurationTarget.Workspace };
    }

    /**
     * @description Gets the configuration for the requested project or first workspace folder.
     * @param {vscode.Uri} [resource] Optional project context.
     * @returns {vscode.WorkspaceConfiguration} Active project configuration.
     */
    getProjectConfiguration(resource)
    {
        const context = resource || vscode.workspace.workspaceFolders?.[0]?.uri;
        return vscode.workspace.getConfiguration(undefined, context);
    }

    /**
     * @description Reads one effective connection field without resolving the others.
     * @param {ConnectionField} field Requested field.
     * @param {vscode.Uri} [resource] Optional project context.
     * @returns {string | undefined} Effective value, or undefined when empty.
     */
    getConnectionField(field, resource)
    {
        const configuration = this.getProjectConfiguration(resource);
        return this.resolveConnectionField(configuration, field).value || undefined;
    }

    /**
     * @description Gets the active client name.
     * @param {vscode.Uri} [resource] Optional project context.
     * @returns {string | undefined} Perforce client name.
     */
    getPerforceClient(resource)
    {
        return this.getConnectionField('client', resource);
    }

    /**
     * @description Gets the active login name.
     * @param {vscode.Uri} [resource] Optional project context.
     * @returns {string | undefined} Perforce user name.
     */
    getPerforceUser(resource)
    {
        return this.getConnectionField('user', resource);
    }

    /**
     * @description Gets the active server address.
     * @param {vscode.Uri} [resource] Optional project context.
     * @returns {string | undefined} Perforce server address.
     */
    getPerforcePort(resource)
    {
        return this.getConnectionField('port', resource);
    }

    /**
     * @description Saves the feature destination to its active project scope.
     * @param {string} destination Reusable depot directory or stream template.
     * @param {vscode.Uri} resource Source workspace folder.
     * @returns {Promise<void>} Resolves after saving without changing user settings.
     */
    async setFeatureDestination(destination, resource)
    {
        const configuration = vscode.workspace.getConfiguration(undefined, resource);
        const existing = configuration.inspect('lgd.options.features.destination');
        let target = vscode.ConfigurationTarget.Workspace;
        if(existing?.workspaceFolderValue !== undefined)
        {
            target = vscode.ConfigurationTarget.WorkspaceFolder;
        }

        await configuration.update('lgd.options.features.destination', destination, target);
    }

    /**
     * @description Writes the active connection setting in project scope, preserving user defaults.
     * @param {ConnectionField} field Field to change.
     * @param {string} value New connection value.
     * @param {vscode.Uri} [resource] Optional project context.
     * @returns {Promise<void>} Resolves after the active setting has been updated.
     */
    async setConnectionField(field, value, resource)
    {
        const configuration = this.getProjectConfiguration(resource);
        const active = this.resolveConnectionField(configuration, field);
        await configuration.update(active.key, value, active.target);
    }

    /**
     * @description Persists the active client setting.
     * @param {string} client New client name.
     * @param {vscode.Uri} [resource] Optional project context.
     * @returns {Promise<void>} Resolves after saving.
     */
    async setPerforceClient(client, resource)
    {
        await this.setConnectionField('client', client, resource);
    }

    /**
     * @description Persists the active user setting.
     * @param {string} user New login name.
     * @param {vscode.Uri} [resource] Optional project context.
     * @returns {Promise<void>} Resolves after saving.
     */
    async setPerforceUser(user, resource)
    {
        await this.setConnectionField('user', user, resource);
    }

    /**
     * @description Persists the active server setting.
     * @param {string} port New server address.
     * @param {vscode.Uri} [resource] Optional project context.
     * @returns {Promise<void>} Resolves after saving.
     */
    async setPerforcePort(port, resource)
    {
        await this.setConnectionField('port', port, resource);
    }

    /**
     * Set the OpenAI model in configuration.
     * @param {string} model - The OpenAI model to set.
     * @returns {Promise<boolean>} Resolves to true when the model is successfully set.
     */
    async setOpenAIModel(model)
    {
        try
        {
            const config = vscode.workspace.getConfiguration();
            await config.update('lgd.options.openAI.model', model, vscode.ConfigurationTarget.Global);

            const existing = config.get('lgd.options.openAI');
            if(!existing || typeof existing !== 'object')
            {
                await config.update('lgd.options.openAI', { model }, vscode.ConfigurationTarget.Global);
            }

            vscode.window.showInformationMessage('OpenAI model saved to settings.');
            return true;
        }
        catch(error)
        {
            vscode.window.showErrorMessage(`Failed to save OpenAI model: ${error && error.message ? error.message : String(error)}`);
            return false;
        }
    }

    /** Prompt the user for the OpenAI API key and model if not set. @returns {Promise<boolean>} Resolves to true if both values are set, false otherwise. */
    async ensureOpenAIConfig()
    {
        let apiKey = this.getOpenAIKey();
        if(!apiKey)
        {
            apiKey = await vscode.window.showInputBox({
                prompt: 'Enter your OpenAI API Key',
                ignoreFocusOut: true,
                password: true
            });

            if(apiKey)
            {
                const saved = await this.setOpenAIKey(apiKey);
                if(!saved)
                {
                    return false;
                }
            }
            else
            {
                vscode.window.showErrorMessage('OpenAI API Key is required for AI commands.');
                return false;
            }
        }

        let model = this.getOpenAIModel();
        if(!model)
        {
            model = await vscode.window.showInputBox({
                prompt: 'Enter the OpenAI Model to use (e.g., gpt-4)',
                ignoreFocusOut: true
            });

            if(model)
            {
                const saved = await this.setOpenAIModel(model);
                if(!saved)
                {
                    return false;
                }
            }
            else
            {
                vscode.window.showErrorMessage('OpenAI Model is required for AI commands.');
                return false;
            }
        }

        return true;
    }
}
