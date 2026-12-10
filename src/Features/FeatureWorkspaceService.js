import { FeatureWorkspacePlan } from '#SRC/Features/FeatureWorkspacePlan.js';
import { ignoreFailure, ignoreMissingFile } from '#SRC/Shared/AsyncUtils.js';
import { createHash } from 'node:crypto';
import { parse, modify, applyEdits } from 'jsonc-parser';
import path from 'node:path';
import * as filesystem from 'node:fs/promises';
import os from 'node:os';
import { withFeatureLock, replaceFeatureRecord } from '#SRC/Features/FeatureRegistry.js';
import { FeatureFiles } from '#SRC/Features/FeatureFiles.js';
import { FeatureTasks } from '#SRC/Features/FeatureTasks.js';
import { PerforceService, getNumberedFields, serializePerforceForm } from '#SRC/Shared/PerforceService.js';

/** @import { PerforceConnection } from '#SRC/Shared/PerforceService.js' */
/** @import { TaggedRecord } from '#SRC/Shared/PerforceService.js' */
/** @import { FeatureTask } from '#SRC/Features/FeatureTasks.js' */
/** @import { ImageAttachment } from '#SRC/Features/Images/ImageValidation.js' */

/** @description Number of feature identifier characters included in generated configuration filenames. */
const FEATURE_IDENTIFIER_PREFIX_LENGTH = 8;

/** @description First character code that is not a control character. */
const FIRST_PRINTABLE_CHARACTER_CODE = 32;

/**
 * @description Checks that a name can be used as a Windows, macOS and Linux filename.
 * @param {string} name Candidate filename without directories.
 * @returns {boolean} Whether the name has no reserved characters, reserved device name or trailing dot or space.
 */
function isSafeFileName(name)
{
    const hasControlCharacter = [...name].some(character => character.charCodeAt(0) < FIRST_PRINTABLE_CHARACTER_CODE);
    const hasReservedCharacter = (/[<>:"/\\|?*]/).test(name);
    const isDeviceName = (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i).test(name);
    const hasTrailingDotOrSpace = (/[. ]$/).test(name);
    return !hasControlCharacter && !hasReservedCharacter && !isDeviceName && !hasTrailingDotOrSpace;
}

/** @description Saved states that mean no setup or retirement step is running. */
const SETTLED_STATES = new Set([ 'ready', 'failed', 'retire-failed', 'retired' ]);

/** @description Steps that belong to retirement, so an interruption there is a retirement failure. */
const RETIREMENT_STAGES = new Set([ 'unlock-stream', 'delete-branch', 'delete-directory', 'delete-client', 'delete-stream' ]);

/** @typedef {'classic' | 'stream' | 'tasks'} FeatureMode */

/**
 * @typedef {Object} FeatureSettings
 * @property {FeatureMode | 'auto'} [mode] Requested branch implementation.
 * @property {string[]} [source] Selected open folder names or absolute paths.
 * @property {string} [sourceMain] Integration destination.
 * @property {string} [destination] Feature directory or stream template.
 * @property {string} [localDirectory] Parent directory for isolated checkouts.
 * @property {string} [profile] VS Code profile for the feature window.
 * @property {string} [charset] Explicit Perforce character encoding.
 * @property {PerforceConnection} [connection] Effective source connection.
 * @property {boolean} [seedLocal] Copy verified local content before syncing.
 * @property {string} [seedDirectory] Optional alternate source client root.
 * @property {boolean} [excludeUnsubmitted] Exclude source pending and offline changes by default.
 * @property {FeatureTask[]} [setupTasks] Explicit setup commands.
 * @property {string} [codexApprovalMode] Codex approval mode selected for this feature.
 * @property {string} [codexPrompt] Optional prompt to start after opening the ready feature.
 */

/**
 * @typedef {Object} SourceFolder
 * @property {string} name Display name in the open workspace.
 * @property {string} path Absolute local source directory.
 */

/**
 * @typedef {SourceFolder & {source: string, relative: string}} SourceMapping
 * @description Local folder mapped to a depot directory and client-relative path.
 */

/**
 * @typedef {SourceMapping & {target: string, local: string, streamPath: string}} FeatureScope
 * @description Source mapping with destination depot path, checkout directory and stream share pattern.
 */

/**
 * @typedef {Object} FeatureSource
 * @property {FeatureSettings} settings Effective settings for the selected folders.
 * @property {SourceFolder[]} folders Disjoint source directories.
 */

/**
 * @typedef {Object} SourceMappingInput
 * @property {TaggedRecord} client Tagged source client specification.
 * @property {string} relative Directory relative to the source client root.
 * @property {SourceFolder} folder Open local folder to map.
 */

/**
 * @typedef {FeatureSource & {name: string, perforce: PerforceService, destinationOverride?: string}} FeatureWorkspaceSetupInput
 * @description Read-only setup inputs, including an optional concrete picker destination.
 */

/**
 * @typedef {Object} FeatureWorkspaceSetup
 * @property {string} identifier Unique feature workspace identifier.
 * @property {string} name Validated feature name.
 * @property {FeatureMode} mode Selected branch implementation.
 * @property {string} destination New depot branch or stream path.
 * @property {string} root Absolute isolated checkout root.
 * @property {number} baseline Fixed submitted changelist number.
 * @property {string} client New client name.
 * @property {string} sourceMain Integration destination.
 * @property {FeatureScope[]} scopes Files selected for branching and sync.
 * @property {boolean} [inheritParentPaths] Sparse transfers include the complete inherited parent view.
 * @property {string} sourceClient Original client name.
 * @property {string} sourceRoot Original client root.
 * @property {string} [parent] Parent stream, absent for classic branches.
 * @property {string} profile Requested editor profile, or empty.
 * @property {string[]} [profileOptions] Existing VS Code profiles available in the setup form.
 * @property {PerforceConnection} connection Isolated feature connection.
 * @property {string} lineEnd Source client line-ending policy.
 * @property {string} state Planned, ready, failed, or the current setup step name.
 * @property {string[]} steps Completed setup steps.
 * @property {string} createdAt ISO timestamp of plan creation.
 * @property {FeatureSettings} [settings] Settings carried into the new workspace.
 * @property {Record<string, unknown>} [editorSettings] Project-specific VS Code settings copied without secrets.
 * @property {{tasks?: unknown, launch?: unknown, extensions?: unknown}} [editorWorkspace] Opaque editor sections preserved from the source workspace.
 * @property {string} [configName] Generated P4CONFIG filename.
 * @property {string} [workspaceFile] Generated workspace file path.
 * @property {string} [error] Last failure message.
 * @property {string} [failedStage] Stage active when creation failed.
 * @property {boolean} [seedLocal] Whether verified local seeding is enabled.
 * @property {string} [seedDirectory] Optional alternate source client root.
 * @property {boolean} [excludeUnsubmitted] Whether source pending work is excluded.
 * @property {FeatureTask[]} [setupTasks] Ordered setup commands.
 * @property {FeatureTask[]} [taskOptions] Discovered command suggestions.
 * @property {Record<string, string>} [generatedFiles] Generated relative paths and SHA-256 digests.
 * @property {string} [codexApprovalMode] Codex approval mode selected for this feature.
 * @property {string} [codexPrompt] Prompt handed to Codex in the feature window.
 * @property {ImageAttachment[]} [codexImages] Images attached to this feature prompt.
 * @property {string} [codexStartedAt] Timestamp preventing repeated automatic starts.
 */


/**
 * @typedef {Object} DepotMetadata
 * @property {string} name Depot name without slashes.
 * @property {string} type Server depot type, such as local, stream or spec.
 * @property {string | number} [depth] Stream path depth returned by the server.
 */

/**
 * @typedef {Object} DestinationContext
 * @property {FeatureMode} mode Resolved branch implementation.
 * @property {string} name Feature name entered before choosing a location.
 * @property {string} [parent] Source stream path for stream and task modes.
 * @property {DepotMetadata[]} depots Server depots available for validation.
 * @property {string} value Example complete destination for guidance.
 * @property {string[]} locations Suggested parent depot locations.
 * @property {string} title Picker title describing the feature setup.
 */

/**
 * @typedef {Object} DestinationInput
 * @property {PerforceService} perforce Explicit source connection.
 * @property {FeatureSource} source Selected project folders and settings.
 * @property {string} name Validated feature name.
 */

/**
 * @typedef {Object} DestinationSelection
 * @property {string} location Selected parent depot location.
 * @property {string} destination Complete feature branch or stream path.
 */

/**
 * @typedef {Object} FeatureSetupStep
 * @property {string} name Setup step name.
 * @property {() => Promise<unknown>} run Asynchronous setup action recorded before execution.
 */

/** @description Creates isolated feature workspaces and records progress before each mutation. */
export class FeatureWorkspaceService extends FeatureWorkspacePlan
{
    /**
     * @description Configures durable recovery storage.
     * @param {string} storage Extension-owned storage directory.
     */
    constructor(storage)
    {
        super();

        /**
         * @description Directory containing feature workspace records and workspace files.
         * @type {string}
         */
        this.storage = storage;

        /**
         * @description Receives activity and completed setup steps for the active progress form.
         * @type {function({message: string, completed: boolean}): void | undefined}
         */
        this.onProgress = undefined;

        /**
         * @description Waits at safe boundaries when the progress view requests a pause.
         * @type {function(): Promise<void> | undefined}
         */
        this.beforeSetupStep = undefined;
    }

    /**
     * @description Reports setup activity without adding UI state to saved workspace records.
     * @param {string} message Current operation or result.
     * @param {boolean} [completed] Whether a setup step has completed.
     * @returns {void} Notifies the active progress view.
     */
    reportProgress(message, completed = false)
    {
        this.onProgress?.({ message, completed });
    }

    /**
     * @description Formats a setup step as a user-facing operation.
     * @param {FeatureWorkspaceSetup} plan Active workspace.
     * @param {string} stage Saved setup step identifier.
     * @returns {string} Operation description.
     */
    describeSetupStep(plan, stage)
    {
        if(stage === 'reserve-directory')
        {
            return `Create local folder: ${plan.root}`;
        }

        if(stage === 'create-stream')
        {
            return `Create ${plan.mode === 'stream' ? 'sparse development' : 'task'} stream: ${plan.destination}`;
        }

        if(stage === 'create-client')
        {
            return `Create Perforce client: ${plan.client}`;
        }

        if(stage === 'write-workspace')
        {
            return `Write workspace: ${this.getWorkspacePath(plan)}`;
        }

        if(stage.startsWith('populate:'))
        {
            return `Branch submitted files into ${stage.slice('populate:'.length)}`;
        }

        if(stage.startsWith('sync:'))
        {
            return `Download files from ${stage.slice('sync:'.length)}`;
        }

        if(stage.startsWith('recover-sync:'))
        {
            return `Recover download from ${stage.slice('recover-sync:'.length)}`;
        }

        if(stage === 'seed-local')
        {
            return 'Copy and verify matching local files';
        }

        if(stage === 'include-local')
        {
            return 'Copy unsubmitted changes into pending feature work';
        }

        if(stage === 'delete-branch')
        {
            return 'Delete feature files in Perforce, preserving history';
        }

        if(stage === 'delete-client')
        {
            return `Remove Perforce client: ${plan.client}`;
        }

        if(stage === 'delete-stream')
        {
            return `Remove feature stream: ${plan.destination}`;
        }

        if(stage === 'delete-directory')
        {
            return `Remove local checkout: ${plan.root}`;
        }

        return stage;
    }

    /**
     * @description Locates the editor workspace beside the feature checkout using its stream name.
     * @param {FeatureWorkspaceSetup} plan Feature workspace.
     * @returns {string} Absolute workspace file path.
     */
    getWorkspacePath(plan)
    {
        const name = plan.destination?.split('/').at(-1) || plan.name || plan.client;
        if(!name || !isSafeFileName(name))
        {
            throw new Error('The stream name cannot be used as a local workspace filename. Choose a filesystem-safe destination name.');
        }

        return path.join(plan.root, `${name}.code-workspace`);
    }

    /**
     * @description Atomically saves a feature workspace record.
     * @param {FeatureWorkspaceSetup} plan Current feature workspace setup progress.
     * @returns {Promise<void>} Completes after durable file replacement.
     */
    async save(plan)
    {
        await filesystem.mkdir(this.storage, { recursive: true });
        const file = path.join(this.storage, `${plan.identifier}.json`);
        await filesystem.writeFile(`${file}.tmp`, `${JSON.stringify(plan, null, 2).replaceAll('\n', '\r\n')}\r\n`);
        await replaceFeatureRecord(`${file}.tmp`, file);
    }

    /**
     * @description Lists previously attempted feature workspace setups.
     * @returns {Promise<FeatureWorkspaceSetup[]>} Saved feature workspaces, newest first.
     */
    async listFeatureWorkspaces()
    {
        await filesystem.mkdir(this.storage, { recursive: true });
        const names = (await filesystem.readdir(this.storage)).filter(name => (/^[a-f0-9-]+\.json$/).test(name));
        const records = await Promise.all(names.map(async name => JSON.parse(await filesystem.readFile(path.join(this.storage, name), 'utf8'))));
        return records.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
    }

    /**
     * @description Reads the latest saved copy of a feature and marks it failed if a closed window or crash interrupted it.
     * Call only while holding the feature lock.
     * @param {FeatureWorkspaceSetup} plan Feature selected by the caller.
     * @returns {Promise<FeatureWorkspaceSetup>} Settled saved record, or the given record when none is saved.
     */
    async loadSettled(plan)
    {
        const record = path.join(this.storage, `${plan.identifier}.json`);
        const saved = await ignoreMissingFile(filesystem.readFile(record, 'utf8'), undefined);
        if(saved === undefined)
        {
            return plan;
        }

        return this.settleInterrupted(JSON.parse(saved));
    }

    /**
     * @description Marks a record left mid-step by a closed window or crash as failed. Call only while holding the feature lock.
     * @param {FeatureWorkspaceSetup} plan Saved feature.
     * @returns {Promise<FeatureWorkspaceSetup>} The same record, failed when it was interrupted.
     */
    async settleInterrupted(plan)
    {
        if(SETTLED_STATES.has(plan.state))
        {
            return plan;
        }

        const interruptedStage = plan.state;
        plan.failedStage = interruptedStage;
        plan.state = 'failed';
        if(RETIREMENT_STAGES.has(interruptedStage))
        {
            plan.state = 'retire-failed';
        }

        plan.error = `Interrupted during: ${this.describeSetupStep(plan, interruptedStage)}`;
        await this.save(plan);
        return plan;
    }

    /**
     * @description Marks interrupted records as failed when no live operation holds the feature lock.
     * @returns {Promise<void>} Completes after recovery, or immediately when another operation is running.
     */
    async recoverInterrupted()
    {
        const records = await this.listFeatureWorkspaces();
        if(records.every(plan => SETTLED_STATES.has(plan.state)))
        {
            return;
        }

        const settleAll = async () =>
        {
            for(const plan of await this.listFeatureWorkspaces())
            {
                await this.settleInterrupted(plan);
            }
        };

        try
        {
            await withFeatureLock(this.storage, settleAll);
        }
        catch
        {
            // A live operation holds the lock, so its records are still running rather than interrupted.
        }
    }

    /**
     * @description Saves a failed setup attempt, keeping the stage that was running when it stopped.
     * @param {FeatureWorkspaceSetup} plan Feature being set up.
     * @param {Error} error Failure to record.
     * @returns {Promise<void>} Completes after the failure is saved.
     */
    async saveFailure(plan, error)
    {
        if(plan.state === 'ready' || plan.state === 'retired')
        {
            return;
        }

        if(!SETTLED_STATES.has(plan.state))
        {
            plan.failedStage = plan.state;
            plan.state = 'failed';
        }

        plan.error = error.message;
        await this.save(plan);
    }

    /**
     * @description Saves progress before and after running a setup step.
     * @param {FeatureWorkspaceSetup} plan Feature workspace setup progress.
     * @param {FeatureSetupStep} stage Name and asynchronous action.
     * @returns {Promise<void>} Completes after saving the successful stage.
     */
    async runSetupStep(plan, stage)
    {
        await this.beforeSetupStep?.();
        plan.state = stage.name;
        const description = this.describeSetupStep(plan, stage.name);
        this.reportProgress(description);
        await this.save(plan);
        await stage.run();
        plan.steps.push(stage.name);
        await this.save(plan);
        this.reportProgress(`Completed: ${description}`, true);
    }

    /**
     * @description Creates the classic branch or scoped stream without modifying the source client.
     * @param {FeatureWorkspaceSetup} plan Reviewed workspace setup.
     * @param {PerforceService} perforce Transport using the source working directory.
     * @returns {Promise<void>} Completes after branch population or sparse specification creation.
     */
    async createBranch(plan, perforce)
    {
        if(plan.mode !== 'classic')
        {
            const createStreamStep = {
                name: 'create-stream',
                run: () => perforce.createFeatureStream(plan)
            };

            await this.runSetupStep(plan, createStreamStep);
            this.reportProgress(`Verify stream mappings: ${plan.destination}`);
            const [stream] = await perforce.runPerforceCommand([ 'stream', '-ov', plan.destination ]);
            perforce.validateStream(plan, stream);
        }

        if(plan.mode === 'stream')
        {
            return;
        }

        for(const scope of plan.scopes)
        {
            await this.runSetupStep(plan, { name: `populate:${scope.target}`, run: () => perforce.runPerforceCommand([
                'populate',
                '-d',
                `Initialize ${plan.name} from submitted change ${plan.baseline}; CodeReview ${plan.identifier}`,
                `${scope.source}/...@${plan.baseline}`,
                `${scope.target}/...`
            ]) });
        }
    }

    /**
     * @description Creates the new client with an exact view or a validated stream.
     * @param {FeatureWorkspaceSetup} plan Reviewed workspace setup.
     * @param {PerforceService} perforce Source transport.
     * @returns {Promise<void>} Completes after server client creation and validation.
     */
    async createClient(plan, perforce)
    {
        const values = { Client: plan.client, Owner: plan.connection.user, Host: os.hostname(), Root: plan.root,
            Description: `CodeReview feature ${plan.identifier}; source ${plan.sourceClient}; integrate to ${plan.sourceMain}`,
            Options: 'noallwrite noclobber nocompress unlocked nomodtime rmdir', SubmitOptions: 'revertunchanged', LineEnd: plan.lineEnd };
        if(plan.mode === 'classic')
        {
            values.View = plan.scopes.map(scope =>
            {
                const relative = path.relative(plan.root, scope.local)
                    .split(path.sep)
                    .join('/');
                return `"${scope.target}/..." "//${plan.client}/${relative ? `${relative}/` : ''}..."`;
            });
        }
        else
        {
            values.Stream = plan.destination;
        }

        await this.runSetupStep(plan, { name: 'create-client', run: () => perforce.runPerforceCommand([ 'client', '-i' ], { input: serializePerforceForm(values) }) });
        this.reportProgress(`Verify client root and ownership: ${plan.client}`);
        const [client] = await perforce.runPerforceCommand([ 'client', '-o', plan.client ]);
        const sameRoot = path.resolve(client.Root).toLowerCase() === path.resolve(plan.root).toLowerCase();
        const sameStream = plan.mode === 'classic' || client.Stream === plan.destination;
        if(!sameRoot || client.Owner !== plan.connection.user || !sameStream)
        {
            throw new Error('New client verification failed. Nothing has been synced.');
        }
    }

    /**
     * @description Updates copied folder connection settings using normal keys, preserving other settings and comments.
     * @param {FeatureWorkspaceSetup} plan Feature workspace whose synced folders are being configured.
     * @param {PerforceService} perforce Feature client used to open tracked settings for edit.
     * @returns {Promise<void>} Resolves after updating any existing folder connection settings.
     */
    async updateFolderConnections(plan, perforce)
    {
        for(const scope of plan.scopes)
        {
            const file = path.join(scope.local, '.vscode', 'settings.json');
            this.reportProgress(`Check folder settings: ${file}`);
            let original;
            try
            {
                original = await filesystem.readFile(file, 'utf8');
            }
            catch(error)
            {
                if(error.code === 'ENOENT')
                {
                    continue;
                }

                throw error;
            }

            const errors = [];
            const settings = parse(original, errors, { allowTrailingComma: true });
            if(errors.length || !settings || Array.isArray(settings) || typeof settings !== 'object')
            {
                throw new Error(`Fix invalid JSON in ${file} before configuring this feature workspace.`);
            }

            const replacements = {
                'perforce.client': plan.connection.client,
                'perforce.user': plan.connection.user,
                'perforce.port': plan.connection.port,
                'lgd.options.perforceClient': plan.connection.client,
                'lgd.options.perforceUser': plan.connection.user,
                'lgd.options.perforcePort': plan.connection.port,
                'lgd.options.features.charset': plan.connection.charset || '',
                'lgd.options.features.connection': undefined
            };

            let updated = original;
            for(const [ key, value ] of Object.entries(replacements))
            {
                if(Object.hasOwn(settings, key))
                {
                    updated = applyEdits(updated, modify(updated, [key], value, {}));
                }
            }

            if(updated !== original)
            {
                const tracked = await perforce.runPerforceCommand([ 'have', file ], { allowMissing: true });
                if(tracked.length)
                {
                    await perforce.runPerforceCommand([ 'edit', file ]);
                }

                if(await filesystem.readFile(file, 'utf8') !== original)
                {
                    throw new Error(`Settings changed during setup: ${file}. Preserve those edits and inspect the feature workspace.`);
                }

                await filesystem.writeFile(file, updated);
                this.reportProgress(`Updated connection settings: ${file}`);
            }
        }
    }

    /**
     * @description Writes new connection and editor files without overwriting tracked content.
     * @param {FeatureWorkspaceSetup} plan Reviewed workspace setup.
     * @returns {Promise<void>} Completes after creating the editor workspace.
     */
    async writeWorkspace(plan)
    {
        const workspacePath = this.getWorkspacePath(plan);
        const config = `${[ [ 'P4PORT', plan.connection.port ], [ 'P4USER', plan.connection.user ], [ 'P4CLIENT', plan.client ], [ 'P4CHARSET', plan.connection.charset ] ]
            .filter(entry => entry[1])
            .map(entry => `${entry[0]}=${entry[1]}`)
            .join('\r\n')}\r\n`;

        const existingConfig = await ignoreFailure(filesystem.stat(path.join(plan.root, '.p4config')), undefined);
        const featureConfigName = `.p4config-feature-${plan.identifier.slice(0, FEATURE_IDENTIFIER_PREFIX_LENGTH)}`;
        const configName = existingConfig ? featureConfigName : '.p4config';
        plan.configName = configName;
        await filesystem.writeFile(path.join(plan.root, configName), config, { flag: 'wx' });
        this.reportProgress(`Saved Perforce configuration: ${path.join(plan.root, configName)}`);
        const settings = {
            ...plan.editorSettings,
            'perforce.port': plan.connection.port,
            'perforce.user': plan.connection.user,
            'perforce.client': plan.client,
            'lgd.options.features.sourceMain': plan.sourceMain,
            'lgd.options.features.mode': plan.mode,
            'lgd.options.features.charset': plan.connection.charset || '',
            'lgd.options.features.profile': plan.profile,
            'lgd.options.features.source': [],
            'lgd.options.features.destination': plan.settings?.destination || '',
            'lgd.options.features.localDirectory': plan.settings?.localDirectory || ''
        };

        for(const key of [ 'lgd.options.perforceClient', 'lgd.options.perforceUser', 'lgd.options.perforcePort' ])
        {
            delete settings[key];
        }

        for(const platform of [ 'windows', 'linux', 'osx' ])
        {
            const key = `terminal.integrated.env.${platform}`;
            settings[key] = { ...settings[key], P4CONFIG: configName, P4CLIENT: plan.client, P4PORT: plan.connection.port, P4USER: plan.connection.user,
                ...plan.connection.charset ? { P4CHARSET: plan.connection.charset } : {} };
        }

        delete settings['lgd.options.features.connection'];
        await this.updateFolderConnections(plan, new PerforceService(plan.connection));

        const folders = plan.scopes.map(scope =>
        {
            const relative = path.relative(plan.root, scope.local)
                .split(path.sep)
                .join('/');
            return { name: scope.name, path: relative || '.' };
        });

        const workspace = { ...plan.editorWorkspace, folders, settings };
        const workspaceText = JSON.stringify(workspace, null, 2).replaceAll('\n', '\r\n');
        await filesystem.writeFile(workspacePath, `${workspaceText}\r\n`, { flag: 'wx' });

        Object.assign(plan, { workspaceFile: workspacePath, generatedFiles: {} });
        for(const file of [ workspacePath, path.join(plan.root, configName) ])
        {
            const bytes = await filesystem.readFile(file);
            plan.generatedFiles[path.relative(plan.root, file)] = createHash('sha256')
                .update(bytes)
                .digest('hex');
        }

        this.reportProgress(`Saved workspace: ${workspacePath}`);
    }

    /**
     * @description Syncs the pinned feature content and verifies local files against Perforce.
     * @param {FeatureWorkspaceSetup} plan Saved feature workspace.
     * @param {PerforceService} perforce Feature client connection.
     * @param {string} prefix Setup step prefix for creation or recovery.
     * @returns {Promise<void>} Resolves after sync and content verification.
     */
    async syncAndVerify(plan, perforce, prefix = 'sync')
    {
        let revision = '#1';
        if(plan.mode === 'stream')
        {
            revision = '';
        }

        for(const scope of FeatureFiles.transferScopes(plan))
        {
            const onRecord = record =>
            {
                const file = record.clientFile || record.depotFile;
                if(file)
                {
                    this.reportProgress(`${record.action || 'Downloaded'}: ${file}`);
                }
            };

            const stage = {
                name: `${prefix}:${scope.target}`,
                run: () => perforce.runPerforceCommand([ 'sync', `${scope.local}/...${revision}` ], { onRecord })
            };

            await this.runSetupStep(plan, stage);
        }

        for(const option of [ '-se', '-sd' ])
        {
            this.reportProgress(`Verify downloaded files (${option}): ${plan.root}`);
            const differences = await perforce.runPerforceCommand([ 'diff', option, `${plan.root}/...` ], { allowMissing: true });
            if(differences.length)
            {
                throw new Error('Synced files did not match the submitted baseline. See the feature workspace record; no source files were modified.');
            }
        }
    }

    /**
     * @description Creates a reviewed feature and preserves incomplete feature workspaces for inspection.
     * @param {FeatureWorkspaceSetup} plan Reviewed plan.
     * @param {PerforceService} source Source connection transport.
     * @returns {Promise<FeatureWorkspaceSetup>} Verified feature workspace record.
     */
    create(plan, source)
    {
        return withFeatureLock(this.storage, () => this.createUnlocked(plan, source));
    }

    /**
     * @description Performs create while the caller holds the shared operation lock.
     * @param {FeatureWorkspaceSetup} plan Saved or reviewed feature.
     * @param {PerforceService} source Source transport.
     * @returns {Promise<FeatureWorkspaceSetup>} Updated feature.
     */
    async createUnlocked(plan, source)
    {
        this.getWorkspacePath(plan);
        await this.save(plan);
        try
        {
            this.reportProgress(`Check destination availability: ${plan.destination}`);
            const existing = await source.runPerforceCommand([ 'files', '-m', '1', `${plan.destination}/...` ], { allowMissing: true });
            const pending = await source.runPerforceCommand([ 'opened', '-a', `${plan.destination}/...` ], { allowMissing: true });
            const clients = await source.runPerforceCommand([ 'clients', '-e', plan.client ]);
            const streams = plan.mode === 'classic' ? [] : await source.runPerforceCommand([ 'streams', '-F', `Stream=${plan.destination}` ]);
            if(existing.length || this.hasOpenedDestination(pending, plan.destination) || clients.length || streams.length)
            {
                throw new Error('The destination, client or stream already exists. Existing data will not be reused or overwritten.');
            }

            await filesystem.mkdir(path.dirname(plan.root), { recursive: true });
            await this.runSetupStep(plan, { name: 'reserve-directory', run: () => filesystem.mkdir(plan.root) });
            await this.createBranch(plan, source);
            await this.createClient(plan, source);
            const target = new PerforceService(plan.connection);
            if(plan.seedLocal)
            {
                const seedStep = { name: 'seed-local', run: () => FeatureFiles.seed(plan, target, this.reportProgress.bind(this)) };
                await this.runSetupStep(plan, seedStep);
            }

            await this.syncAndVerify(plan, target);

            if(plan.excludeUnsubmitted === false)
            {
                const includeStep = { name: 'include-local', run: () => FeatureFiles.includeLocal(plan, { source, target }, this.reportProgress.bind(this)) };
                await this.runSetupStep(plan, includeStep);
            }

            await this.runSetupStep(plan, { name: 'write-workspace', run: () => this.writeWorkspace(plan) });
            await FeatureTasks.run(plan, this);
            const readyWorkspace = { ...plan, state: 'ready' };
            await this.save(readyWorkspace);
            return readyWorkspace;
        }
        catch(error)
        {
            plan.failedStage = plan.state;
            plan.state = 'failed';
            plan.error = error.message;
            await this.save(plan);
            throw new Error(`${error.message}\nSetup progress for feature ${plan.name} was saved. Use Perforce: Inspect Feature Workspace… to see completed setup steps and paths. Do not rerun against an existing destination.`, { cause: error });
        }
    }

    /**
     * @description Resumes a completed branch/client setup after an interrupted sync, preserving edits.
     * @param {FeatureWorkspaceSetup} plan Saved feature workspace record.
     * @returns {Promise<FeatureWorkspaceSetup>} Ready feature workspace after verified recovery.
     */
    resume(plan)
    {
        const resumeSavedSetup = async () =>
        {
            const current = await this.loadSettled(plan);
            try
            {
                return await this.resumeUnlocked(current);
            }
            catch(error)
            {
                await this.saveFailure(current, error);
                throw error;
            }
        };

        return withFeatureLock(this.storage, resumeSavedSetup);
    }

    /**
     * @description Retries using saved progress, preserving completed resources and setup commands.
     * @param {FeatureWorkspaceSetup} plan Feature shown in the failed progress view.
     * @returns {Promise<FeatureWorkspaceSetup>} Ready workspace, or an actionable recovery error.
     */
    retry(plan)
    {
        const retrySavedSetup = async () =>
        {
            const current = await this.loadSettled(plan);
            if(current.state === 'ready')
            {
                return current;
            }

            if(current.state === 'retired')
            {
                throw new Error('This feature has been retired. Create a new feature workspace.');
            }

            if(!current.steps.length)
            {
                current.state = 'planned';
                delete current.error;
                delete current.failedStage;
                const source = new PerforceService({ ...current.connection, client: current.sourceClient, cwd: current.sourceRoot });
                return this.createUnlocked(current, source);
            }

            try
            {
                if(current.steps.includes('write-workspace') && current.failedStage?.startsWith('setup-task:'))
                {
                    await FeatureTasks.run(current, this);
                    current.state = 'ready';
                    delete current.error;
                    delete current.failedStage;
                    await this.save(current);
                    return current;
                }

                return await this.resumeUnlocked(current);
            }
            catch(error)
            {
                await this.saveFailure(current, error);
                throw error;
            }
        };

        return withFeatureLock(this.storage, retrySavedSetup);
    }

    /**
     * @description Performs resume while the caller holds the shared operation lock.
     * @param {FeatureWorkspaceSetup} plan Saved or reviewed feature.
     * @returns {Promise<FeatureWorkspaceSetup>} Updated feature.
     */
    async resumeUnlocked(plan)
    {
        if(plan.failedStage === 'include-local')
        {
            throw new Error('Copying pending source work was interrupted. Preserve and reconcile the partially copied feature manually before continuing.');
        }

        if(plan.state === 'failed' && plan.steps.includes('write-workspace') && plan.failedStage?.startsWith('setup-task:'))
        {
            throw new Error('A setup task failed. Inspect its output and use Run Feature Setup Tasks to explicitly retry unfinished tasks.');
        }

        if(plan.state !== 'failed' || !plan.steps.includes('create-client'))
        {
            throw new Error('Automatic recovery is available after client creation. For an earlier failure, inspect the feature workspace details and repair or retire only the recorded feature resources before creating a fresh feature.');
        }

        const perforce = new PerforceService(plan.connection);
        const [client] = await perforce.runPerforceCommand([ 'client', '-o', plan.client ]);
        const hasFeatureIdentifier = client.Description?.includes(plan.identifier);
        const hasExpectedRoot = hasFeatureIdentifier && path.resolve(client.Root).toLowerCase() === path.resolve(plan.root).toLowerCase();
        const hasExpectedOwner = client.Owner === plan.connection.user;
        if(!hasExpectedRoot || !hasExpectedOwner)
        {
            throw new Error('Client ownership or root changed. Automatic recovery stopped.');
        }

        if(plan.mode !== 'classic')
        {
            const [stream] = await perforce.runPerforceCommand([ 'stream', '-ov', plan.destination ]);
            if(client.Stream !== plan.destination || !stream.Description?.includes(plan.identifier))
            {
                throw new Error('Stream ownership changed. Automatic recovery stopped.');
            }

            perforce.validateStream(plan, stream);
        }
        else
        {
            const expected = plan.scopes.map(scope =>
            {
                const relative = path.relative(plan.root, scope.local)
                    .split(path.sep)
                    .join('/');
                return `${scope.target}/... //${plan.client}/${relative ? `${relative}/` : ''}...`;
            });

            if(JSON.stringify(getNumberedFields(client, 'View').map(line => line.replaceAll('"', ''))) !== JSON.stringify(expected))
            {
                throw new Error('Client mapping changed. Automatic recovery stopped.');
            }
        }

        const opened = await perforce.runPerforceCommand([ 'opened', `${plan.root}/...` ], { allowMissing: true });
        const modified = await perforce.runPerforceCommand([ 'diff', '-se', `${plan.root}/...` ], { allowMissing: true });
        if(opened.length || modified.length)
        {
            throw new Error('The incomplete feature contains pending edits. Preserve that work and recover manually; automatic recovery will not overwrite it.');
        }

        const configName = plan.configName || `.p4config-feature-${plan.identifier.slice(0, FEATURE_IDENTIFIER_PREFIX_LENGTH)}`;
        const configPath = path.join(plan.root, configName);
        const workspacePath = plan.workspaceFile || this.getWorkspacePath(plan);
        if(await ignoreFailure(filesystem.stat(configPath), undefined) || await ignoreFailure(filesystem.stat(workspacePath), undefined))
        {
            throw new Error('Editor setup files already exist. Inspect the feature workspace and open the saved workspace manually; automatic recovery will not replace files.');
        }

        await this.syncAndVerify(plan, perforce, 'recover-sync');
        if(plan.excludeUnsubmitted === false)
        {
            const source = new PerforceService({ ...plan.connection, client: plan.sourceClient, cwd: plan.sourceRoot });
            const includeStep = { name: 'include-local', run: () => FeatureFiles.includeLocal(plan, { source, target: perforce }, this.reportProgress.bind(this)) };
            await this.runSetupStep(plan, includeStep);
        }

        await this.runSetupStep(plan, { name: 'write-workspace', run: () => this.writeWorkspace(plan) });
        await FeatureTasks.run(plan, this);
        const readyWorkspace = { ...plan, state: 'ready' };
        delete readyWorkspace.error;
        delete readyWorkspace.failedStage;
        await this.save(readyWorkspace);
        return readyWorkspace;
    }
}
