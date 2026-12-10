import { ignoreMissingFile } from '#SRC/Shared/AsyncUtils.js';
import * as filesystem from 'node:fs/promises';
import path from 'node:path';
import { parse } from 'jsonc-parser';
import { execa } from 'execa';
import { FeatureFiles } from '#SRC/Features/FeatureFiles.js';

/** @import { FeatureWorkspaceSetup } from '#SRC/Features/FeatureWorkspaceService.js' */
/** @import { FeatureWorkspaceService } from '#SRC/Features/FeatureWorkspaceService.js' */
/** @import { SourceFolder } from '#SRC/Features/FeatureWorkspaceService.js' */
/** @import { FeatureScope } from '#SRC/Features/FeatureWorkspaceService.js' */

/** @typedef {{folder: string, command: string, label?: string}} FeatureTask */

/** @description Discovers project scripts and runs explicitly selected commands inside feature folders. */
export class FeatureTasks
{
    /**
     * @description Finds package scripts and simple VS Code shell/process tasks without executing them.
     * @param {SourceFolder[]} folders Source project folders.
     * @returns {Promise<FeatureTask[]>} Named command suggestions.
     */
    static async discover(folders)
    {
        const tasks = [];
        for(const folder of folders)
        {
            const manifest = await this.readJson(path.join(folder.path, 'package.json'));
            for(const name of Object.keys(manifest?.scripts || {}))
            {
                if(!(/^[a-zA-Z0-9:_-]+$/).test(name))
                {
                    continue;
                }

                tasks.push({ label: `${folder.name}: npm ${name}`, folder: folder.name, command: `npm run ${name}` });
            }

            const configuration = await this.readJson(path.join(folder.path, '.vscode', 'tasks.json'));
            for(const task of configuration?.tasks || [])
            {
                if(typeof task.command !== 'string' || task.dependsOn || task.options || task.args?.length || ![ 'shell', 'process' ].includes(task.type))
                {
                    continue;
                }

                tasks.push({ label: `${folder.name}: ${task.label}`, folder: folder.name, command: task.command });
            }
        }

        return tasks;
    }

    /**
     * @description Reads optional project JSON with comments.
     * @param {string} file Project file.
     * @returns {Promise<object|undefined>} Parsed configuration when valid.
     */
    static async readJson(file)
    {
        const text = await ignoreMissingFile(filesystem.readFile(file, 'utf8'), undefined);
        if(text === undefined)
        {
            return undefined;
        }

        const errors = [];
        const result = parse(text, errors, { allowTrailingComma: true });
        if(errors.length)
        {
            throw new Error(`Fix invalid JSON in ${file} before selecting setup tasks.`);
        }

        return result;
    }

    /**
     * @description Validates saved setup commands and their mapped working folders.
     * @param {unknown} tasks Requested tasks.
     * @param {FeatureScope[]} scopes Feature folder mappings.
     * @returns {FeatureTask[]} Explicit command definitions.
     */
    static validate(tasks, scopes)
    {
        if(!Array.isArray(tasks))
        {
            throw new Error('Setup tasks must be a list.');
        }

        return tasks.map(task =>
        {
            if(typeof task.command !== 'string' || !task.command.trim() || (/[\r\n\0]/).test(task.command) || !scopes.some(scope => scope.name === task.folder))
            {
                throw new Error('Each setup task needs a command and a selected project folder.');
            }

            return { label: task.label || task.command, command: task.command.trim(), folder: task.folder };
        });
    }

    /**
     * @description Executes selected commands sequentially, recording completion and streaming output.
     * @param {FeatureWorkspaceSetup} plan Feature with reviewed setup commands.
     * @param {FeatureWorkspaceService} service Durable progress service.
     * @returns {Promise<void>} Resolves after every command succeeds.
     */
    static async run(plan, service)
    {
        const tasks = this.validate(plan.setupTasks || [], plan.scopes);
        for(let i = 0; i < tasks.length; i++)
        {
            const task = tasks[i];
            const stage = `setup-task:${i}`;
            if(plan.steps.includes(stage))
            {
                continue;
            }

            const setupStep = { name: stage, async run()
            {
                const scope = plan.scopes.find(folder => folder.name === task.folder);
                if(path.resolve(scope.local) !== path.resolve(plan.root))
                {
                    FeatureFiles.contained(plan.root, path.relative(plan.root, scope.local));
                }

                await FeatureFiles.assertNoLinkBelow(path.dirname(plan.root), scope.local);
                const command = task.command.replaceAll(`\${workspaceFolder}`, scope.local);
                if(command.includes('${'))
                {
                    throw new Error('Replace unresolved task variables before running setup.');
                }

                service.reportProgress(`Run ${task.label} in ${scope.local}: ${command}`);
                const subprocess = execa(command, { shell: true, cwd: scope.local, windowsHide: true,
                    env: { P4PORT: plan.connection.port, P4USER: plan.connection.user, P4CLIENT: plan.client,
                        P4CHARSET: plan.connection.charset || '', P4CONFIG: plan.configName || '.p4config' } });
                subprocess.stdout?.on('data', payload => service.reportProgress(payload.toString()));
                subprocess.stderr?.on('data', payload => service.reportProgress(payload.toString()));
                await subprocess;
            } };

            await service.runSetupStep(plan, setupStep);
        }
    }
}
