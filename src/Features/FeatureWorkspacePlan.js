import { validateCodexApprovalMode } from '#SRC/Features/CodexPermissions.js';
import { validateImageAttachments } from '#SRC/Features/Images/ImageValidation.js';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import * as filesystem from 'node:fs/promises';
import os from 'node:os';
import { FeatureTasks } from '#SRC/Features/FeatureTasks.js';
import { getNumberedFields, parseViewMapping } from '#SRC/Shared/PerforceService.js';

/** @import { TaggedRecord } from '#SRC/Shared/PerforceService.js' */
/** @import { FeatureFormValues } from '#SRC/Features/FeatureWorkspaceForm.js' */
/** @import { SourceMappingInput } from '#SRC/Features/FeatureWorkspaceService.js' */
/** @import { SourceMapping } from '#SRC/Features/FeatureWorkspaceService.js' */
/** @import { FeatureWorkspaceSetupInput } from '#SRC/Features/FeatureWorkspaceService.js' */
/** @import { FeatureWorkspaceSetup } from '#SRC/Features/FeatureWorkspaceService.js' */
/** @import { DestinationContext } from '#SRC/Features/FeatureWorkspaceService.js' */
/** @import { DestinationInput } from '#SRC/Features/FeatureWorkspaceService.js' */
/** @import { PerforceService } from '#SRC/Shared/PerforceService.js' */

/** @description Number of slash-separated segments covering the leading depot path prefix. */
const DEPOT_PATH_PREFIX_SEGMENTS = 3;

/** @description Perforce path suffix selecting every file below a directory. */
const RECURSIVE_PATH_SUFFIX = '/...';

/** @description Validates and prepares isolated feature workspace plans. */
export class FeatureWorkspacePlan
{
    /**
     * @description Validates feature identifiers used in local and depot paths.
     * @param {string} name Proposed feature name.
     * @returns {string} Validated name.
     */
    validateFeatureName(name)
    {
        if(!(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,47}$/).test(name) || (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i).test(name))
        {
            throw new Error('Use 1–48 letters, digits, underscores or hyphens; start with a letter or digit.');
        }

        return name;
    }

    /**
     * @description Validates a depot directory, excluding revisions and mapping operators.
     * @param {string} value Depot path.
     * @param {boolean} [allowDepotRoot] Whether the depot root itself is valid.
     * @returns {string} Normalized directory.
     */
    validateDepotDirectory(value, allowDepotRoot = false)
    {
        const normalized = value.replace(/\/\.\.\.$/, '').replace(/\/$/, '');
        const isDepotDirectory = (/^\/\/[^/]+\/.+/).test(normalized);
        const isDepotRoot = allowDepotRoot && (/^\/\/[^/]+$/).test(normalized);
        if(!isDepotDirectory && !isDepotRoot || (/[\s@#%*"\\\0]/).test(normalized) || normalized.split('/').some(part => part === '.' || part === '..' || part.includes('...')))
        {
            throw new Error(`Use an absolute depot directory without wildcards or revision specifiers: ${value}`);
        }

        return normalized;
    }

    /**
     * @description Tests whether a path is contained in a directory with separator boundaries.
     * @param {string} candidate Candidate path.
     * @param {string} directory Container path.
     * @returns {boolean} True for equal or descendant paths.
     */
    isPathWithinDirectory(candidate, directory)
    {
        return candidate.toLowerCase() === directory.toLowerCase() || candidate.toLowerCase().startsWith(`${directory.toLowerCase()}/`);
    }

    /**
     * @description Tests whether either directory contains the other.
     * @param {string} firstDirectory First directory path.
     * @param {string} secondDirectory Second directory path.
     * @returns {boolean} True for equal or overlapping directories.
     */
    doDirectoriesOverlap(firstDirectory, secondDirectory)
    {
        return this.isPathWithinDirectory(firstDirectory, secondDirectory) || this.isPathWithinDirectory(secondDirectory, firstDirectory);
    }

    /**
     * @description Checks that a client view line maps one plain recursive directory without overlay, exclusion or wildcards.
     * @param {string[]} mapping Depot and client sides of one view line.
     * @returns {boolean} Whether the mapping can be branched as a whole directory.
     */
    isPlainRecursiveMapping(mapping)
    {
        if((/^[+&-]/).test(mapping[0]))
        {
            return false;
        }

        return mapping.every(part =>
        {
            const directory = part.slice(0, -RECURSIVE_PATH_SUFFIX.length);
            return part.endsWith(RECURSIVE_PATH_SUFFIX) && !directory.includes('*');
        });
    }

    /**
     * @description Resolves a directory through a simple client view, rejecting overlaps and exclusions.
     * @param {SourceMappingInput} input Client specification, client-relative directory and local folder.
     * @returns {SourceMapping} Scoped source mapping.
     */
    resolveSourceMapping(input)
    {
        const clientPath = `//${input.client.Client}/${input.relative}`.replace(/\/$/, '');
        const matches = getNumberedFields(input.client, 'View')
            .map(parseViewMapping)
            .filter(parts =>
            {
                const right = parts[1]?.replace(/\/\.\.\.$/, '');
                return right && this.doDirectoriesOverlap(clientPath, right);
            });

        const hasSingleMapping = matches.length === 1;
        if(!hasSingleMapping || !this.isPlainRecursiveMapping(matches[0]))
        {
            throw new Error(`The mapping for ${input.folder.name} is split, overlaid, excluded, or remapped. Open a narrower folder or select an explicit source workspace before creating a feature.`);
        }

        const [ left, right ] = matches[0].map(part => part.slice(0, -RECURSIVE_PATH_SUFFIX.length));
        if(!this.isPathWithinDirectory(clientPath, right))
        {
            throw new Error(`Open the mapped project folder inside ${input.folder.path}, rather than its unmapped parent.`);
        }

        return { ...input.folder, source: this.validateDepotDirectory(left + clientPath.slice(right.length), true), relative: input.relative };
    }

    /**
     * @description Validates and prepares feature workspace setup from selected source folders.
     * @param {FeatureWorkspaceSetupInput} input Settings, folder list and explicit connection transport.
     * @returns {Promise<FeatureWorkspaceSetup>} Validated setup without server or local mutations.
     */
    async prepareFeatureWorkspace(input)
    {
        let name = this.validateFeatureName(input.name);
        const [ infoRecords, clientRecords ] = await Promise.all([
            input.perforce.runPerforceCommand(['info']),
            input.perforce.runPerforceCommand([ 'client', '-o' ])
        ]);

        const [info] = infoRecords;
        const [client] = clientRecords;
        if(!client.Access || !client.Root || client.Root === 'null')
        {
            throw new Error('Select an existing Perforce client with a single local root.');
        }

        const folders = input.folders.map(folder =>
        {
            const relative = path.relative(client.Root, folder.path)
                .split(path.sep)
                .join('/');
            if(relative.startsWith('..') || path.isAbsolute(relative))
            {
                throw new Error(`${folder.name} is outside client ${client.Client}. Select folders belonging to one Perforce workspace.`);
            }

            return this.resolveSourceMapping({ client, relative, folder });
        });

        for(const folder of folders)
        {
            if(folders.some(other => other !== folder && (this.isPathWithinDirectory(folder.source, other.source) || folder.name.toLowerCase() === other.name.toLowerCase())))
            {
                throw new Error('Source folders overlap or have duplicate names. Select disjoint folders with unique names.');
            }
        }

        const [ streamRecords, depots, changes ] = await Promise.all([
            client.Stream ? input.perforce.runPerforceCommand([ 'stream', '-o', client.Stream ]) : [],
            input.perforce.runPerforceCommand(['depots']),
            Promise.all(folders.map(folder => input.perforce.runPerforceCommand([ 'changes', '-s', 'submitted', '-m', '1', `${folder.source}/...` ])))
        ]);

        const [stream] = streamRecords;
        let mode = input.settings.mode || 'auto';
        if(mode === 'auto')
        {
            mode = 'classic';
            if(stream)
            {
                mode = 'stream';
                if(stream.Type === 'task')
                {
                    mode = 'tasks';
                }
            }
        }

        if(![ 'classic', 'stream', 'tasks' ].includes(mode))
        {
            throw new Error('Branch mode must be auto, classic, stream or tasks.');
        }

        if(mode !== 'classic' && !stream)
        {
            throw new Error('This workspace uses a classic view. Use classic mode; stream migration is a separate setup decision.');
        }

        const sourceMain = input.settings.sourceMain || stream?.Stream || (folders.length === 1 ? folders[0].source : '');
        if(!sourceMain)
        {
            throw new Error('Set lgd.options.features.sourceMain for this multi-folder project to identify its integration destination.');
        }

        this.validateDepotDirectory(sourceMain, true);
        if(mode !== 'classic' && sourceMain !== stream.Stream)
        {
            throw new Error('For stream creation, open a workspace on Source Main first. This keeps the feature directly parented to its integration target.');
        }

        if(mode !== 'classic' && ![ 'mainline', 'development', 'release' ].includes(stream.Type))
        {
            throw new Error(`Create the feature from a workspace on the parent mainline/development/release stream, not ${stream.Type}. Select tasks mode there to retain a task workflow.`);
        }

        if(!input.settings.destination && !input.destinationOverride)
        {
            throw new Error(`Set lgd.options.features.destination to a classic feature directory or a stream path template containing \${feature}. No depot is created automatically.`);
        }

        let destinationSetting = input.settings.destination || '';
        if(stream && stream.Stream.split('/').length - DEPOT_PATH_PREFIX_SEGMENTS > 1)
        {
            const oldSuffix = `${stream.Stream.split('/').at(-1)}-\${feature}`;
            if(destinationSetting.endsWith(`/${oldSuffix}`))
            {
                destinationSetting = `${destinationSetting.slice(0, -oldSuffix.length)}\${feature}`;
            }
        }

        let templateDestination = `${destinationSetting}/${name}`;
        if(destinationSetting.includes(`\${feature}`))
        {
            templateDestination = destinationSetting.replaceAll(`\${feature}`, name);
        }

        const requestedDestination = this.validateDepotDirectory(input.destinationOverride || templateDestination);
        const overlapsSourceFolder = folders.some(folder => this.doDirectoriesOverlap(requestedDestination, folder.source));
        const overlapsSourceMain = this.doDirectoriesOverlap(requestedDestination, sourceMain);
        if(overlapsSourceFolder || overlapsSourceMain)
        {
            throw new Error('Feature destination must not overlap Source Main or any source folder.');
        }

        const destinationDepot = depots.find(depot => depot.name.toLowerCase() === requestedDestination.split('/')[2].toLowerCase());
        if(!destinationDepot || destinationDepot.type !== (mode === 'classic' ? 'local' : 'stream'))
        {
            throw new Error(`Choose an existing ${mode === 'classic' ? 'classic' : 'stream'} depot for the destination.`);
        }

        if(mode !== 'classic' && requestedDestination.split('/').length - DEPOT_PATH_PREFIX_SEGMENTS !== Number(destinationDepot.depth))
        {
            throw new Error(`The destination stream must be ${destinationDepot.depth} path level(s) below //${destinationDepot.name}. Use a name template such as feature-\${feature} for a depth-one depot.`);
        }

        if(mode === 'stream' && requestedDestination.split('/')[2].toLowerCase() !== stream.Stream.split('/')[2].toLowerCase())
        {
            throw new Error('Sparse development streams must be created in the parent stream depot. Use task mode for a supported cross-depot workflow.');
        }

        const base = input.settings.localDirectory || path.join(os.homedir(), 'p4-features');
        if(!path.isAbsolute(base))
        {
            throw new Error('lgd.options.features.localDirectory must be an absolute local directory.');
        }

        const available = await this.findAvailableFeature({ name, destination: requestedDestination, mode, base }, input.perforce);
        name = available.name;
        const destination = available.destination;
        if(this.doDirectoriesOverlap(destination, sourceMain) || folders.some(folder => this.doDirectoriesOverlap(destination, folder.source)))
        {
            throw new Error('The numbered feature destination overlaps a source directory. Choose a different feature name.');
        }

        const root = path.join(base, name);
        const normalizedRoot = root.replaceAll('\\', '/');
        const normalizedSourceRoot = client.Root.replaceAll('\\', '/').replace(/\/$/, '');
        if(this.doDirectoriesOverlap(normalizedRoot, normalizedSourceRoot))
        {
            throw new Error('Local feature directory must be separate from the source client root.');
        }

        if(changes.some(records => !records.length))
        {
            throw new Error('Every selected source folder must have submitted content. Remove untracked folders from the source selection.');
        }

        let baselineChanges = changes.flat();
        if(mode === 'stream')
        {
            baselineChanges = await input.perforce.runPerforceCommand([ 'changes', '-s', 'submitted', '-m', '1', `${stream.Stream}/...` ]);
        }

        const baseline = Math.max(...baselineChanges.map(record => Number(record.change) || 0));
        if(!Number.isSafeInteger(baseline) || baseline < 1)
        {
            throw new Error('Selected sources have no submitted files. Submit the project baseline before creating a feature.');
        }

        const identifier = randomUUID();
        let project = folders[0].name;
        if(stream)
        {
            const streamParts = stream.Stream.split('/');
            project = streamParts.at(-1);
            if(streamParts.length - DEPOT_PATH_PREFIX_SEGMENTS > 1)
            {
                project = streamParts[streamParts.length - 2];
            }
        }

        const projectName = project.replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'project';
        const [ clientName, charsetRecords ] = await Promise.all([
            this.findAvailableClient(`${projectName}-${name}`, input.perforce),
            input.perforce.runPerforceCommand([ 'set', '-q', 'P4CHARSET' ])
        ]);

        const scopes = folders.map(folder =>
        {
            let relative = '';
            if(mode !== 'classic')
            {
                relative = folder.source.slice(stream.Stream.length + 1);
            }
            else if(folders.length > 1)
            {
                relative = folder.relative;
            }

            if(mode !== 'classic' && !this.isPathWithinDirectory(folder.source, stream.Stream))
            {
                throw new Error('Imported or remapped source folders need an explicit dependency mapping; automatic creation cannot branch them safely.');
            }

            return { ...folder, target: `${destination}${relative ? `/${relative}` : ''}`, local: path.join(root, relative), streamPath: relative ? `${relative}/...` : '...' };
        });

        const configuredCharset = charsetRecords.map(record => record.data || '')
            .join('\n')
            .match(/P4CHARSET=(?<charset>[^\s]+)/)?.groups.charset;
        const connection = input.perforce.getConnection();
        const setupTasks = FeatureTasks.validate(input.settings.setupTasks || [], scopes);
        const codexPrompt = this.validateCodexPrompt(input.settings.codexPrompt);
        const codexApprovalMode = validateCodexApprovalMode(input.settings.codexApprovalMode);
        if(input.settings.seedDirectory && !path.isAbsolute(input.settings.seedDirectory))
        {
            throw new Error('The seed directory must be an absolute source client root.');
        }

        return { identifier, name, mode, destination, root, baseline, client: clientName, sourceMain, scopes, inheritParentPaths: mode === 'stream',
            seedLocal: input.settings.seedLocal === true, seedDirectory: input.settings.seedDirectory || '',
            excludeUnsubmitted: input.settings.excludeUnsubmitted !== false, setupTasks, codexPrompt, codexApprovalMode,
            sourceClient: client.Client, sourceRoot: client.Root, parent: stream?.Stream, profile: input.settings.profile || '',
            connection: { ...connection, port: connection.port || info.serverAddress,
                charset: connection.charset || configuredCharset || (info.unicode === 'enabled' ? 'utf8' : ''),
                client: clientName, cwd: root, user: info.userName === '*unknown*' ? connection.user : info.userName },
            lineEnd: client.LineEnd || 'local', state: 'planned', steps: [], createdAt: new Date().toISOString() };
    }

    /**
     * @description Validates editable setup fields and rebuilds the reviewed file mappings.
     * @param {FeatureWorkspaceSetup} plan Current prepared setup.
     * @param {FeatureFormValues & {name: string, destination: string, client: string, root: string, profile: string}} values Edited form values.
     * @param {PerforceService} perforce Source connection.
     * @returns {Promise<FeatureWorkspaceSetup>} Updated setup for review before creation.
     */
    async reviseFeatureWorkspace(plan, values, perforce)
    {
        if(values.profile && plan.profileOptions && !plan.profileOptions.includes(values.profile))
        {
            throw new Error('Choose an existing VS Code profile from the list.');
        }

        const name = this.validateFeatureName(values.name.trim());
        let destination = values.destination.trim();
        let root = values.root.trim();
        let client = values.client.trim();
        if(name !== plan.name)
        {
            if(destination === plan.destination && destination.endsWith(`/${plan.name}`))
            {
                destination = `${destination.slice(0, -plan.name.length)}${name}`;
            }

            if(root === plan.root && path.basename(root) === plan.name)
            {
                root = path.join(path.dirname(root), name);
            }

            if(client === plan.client && client.endsWith(`-${plan.name}`))
            {
                client = `${client.slice(0, -plan.name.length)}${name}`;
            }
        }

        destination = this.validateDepotDirectory(destination);
        if(this.doDirectoriesOverlap(destination, plan.sourceMain) || plan.scopes.some(scope => this.doDirectoriesOverlap(destination, scope.source)))
        {
            throw new Error('Feature destination must not overlap the source.');
        }

        if(!path.isAbsolute(root) || this.doDirectoriesOverlap(root.replaceAll('\\', '/'), plan.sourceRoot.replaceAll('\\', '/')))
        {
            throw new Error('Choose an absolute local folder outside the source workspace.');
        }

        if(!(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/).test(client))
        {
            throw new Error('Client names must start with a letter or digit and contain only letters, digits, underscores or hyphens.');
        }

        const depots = await perforce.runPerforceCommand(['depots']);
        const destinationError = this.validateDestination(destination, { mode: plan.mode, parent: plan.parent, name, depots, value: plan.destination, locations: [], title: '' });
        if(destinationError)
        {
            throw new Error(destinationError);
        }

        const [ files, opened, clients, streams ] = await Promise.all([
            perforce.runPerforceCommand([ 'files', '-m', '1', `${destination}/...` ], { allowMissing: true }),
            perforce.runPerforceCommand([ 'opened', '-a', `${destination}/...` ], { allowMissing: true }),
            perforce.runPerforceCommand([ 'clients', '-e', client ]),
            plan.mode === 'classic' ? [] : perforce.runPerforceCommand([ 'streams', '-F', `Stream=${destination}` ])
        ]);

        if(files.length || this.hasOpenedDestination(opened, destination) || clients.length || streams.length)
        {
            throw new Error('The destination or client is already occupied. Choose another name.');
        }

        try
        {
            await filesystem.lstat(root);
            throw new Error('The local folder already exists. Choose a new folder.');
        }
        catch(error)
        {
            if(error.code !== 'ENOENT')
            {
                throw error;
            }
        }

        const scopes = plan.scopes.map(scope => ({
            ...scope,
            target: destination + scope.target.slice(plan.destination.length),
            local: path.join(root, path.relative(plan.root, scope.local))
        }));

        const seedDirectory = values.seedDirectory ?? plan.seedDirectory ?? '';
        if(values.seedLocal !== undefined && typeof values.seedLocal !== 'boolean' || values.excludeUnsubmitted !== undefined && typeof values.excludeUnsubmitted !== 'boolean')
        {
            throw new Error('Seeding and unsubmitted-change choices must be enabled or disabled.');
        }

        if(seedDirectory && !path.isAbsolute(seedDirectory))
        {
            throw new Error('The seed directory must be an absolute source client root.');
        }

        const setupTasks = FeatureTasks.validate(values.setupTasks ?? plan.setupTasks ?? [], scopes);
        const codexPrompt = this.validateCodexPrompt(values.codexPrompt ?? plan.codexPrompt);
        const codexImages = validateImageAttachments(values.codexImages ?? plan.codexImages);
        const codexApprovalMode = validateCodexApprovalMode(values.codexApprovalMode ?? plan.codexApprovalMode);
        return { ...plan, name, destination, root, client, profile: values.profile.trim(), scopes, seedDirectory, setupTasks, codexPrompt, codexImages, codexApprovalMode,
            seedLocal: values.seedLocal ?? plan.seedLocal ?? false,
            excludeUnsubmitted: values.excludeUnsubmitted ?? plan.excludeUnsubmitted ?? true,
            connection: { ...plan.connection, client, cwd: root } };
    }

    /**
     * @description Preserves a multiline prompt as data and rejects invalid terminal arguments.
     * @param {unknown} prompt Optional prompt text.
     * @returns {string} Valid prompt or empty text.
     */
    validateCodexPrompt(prompt)
    {
        if(prompt === undefined)
        {
            return '';
        }

        if(typeof prompt !== 'string' || prompt.includes('\0'))
        {
            throw new Error('The Codex prompt must be text without null characters.');
        }

        return prompt;
    }

    /**
     * @description Selects a free feature destination and local directory before confirmation.
     * @param {{name: string, destination: string, mode: string, base: string}} requested Requested feature paths.
     * @param {PerforceService} perforce Source connection.
     * @returns {Promise<{name: string, destination: string}>} Available feature name and destination.
     */
    async findAvailableFeature(requested, perforce)
    {
        const maximumAttempts = 1000;
        for(let i = 1; i <= maximumAttempts; i++)
        {
            let name = requested.name;
            let destination = requested.destination;
            if(i > 1)
            {
                name = `${requested.name}-${i}`;
                destination = `${requested.destination}-${i}`;
            }

            const [ streams, files, opened ] = await Promise.all([
                requested.mode === 'classic' ? [] : perforce.runPerforceCommand([ 'streams', '-F', `Stream=${destination}` ]),
                perforce.runPerforceCommand([ 'files', '-m', '1', `${destination}/...` ], { allowMissing: true }),
                perforce.runPerforceCommand([ 'opened', '-a', `${destination}/...` ], { allowMissing: true })
            ]);

            let localExists = true;
            try
            {
                await filesystem.lstat(path.join(requested.base, name));
            }
            catch(error)
            {
                if(error.code !== 'ENOENT')
                {
                    throw error;
                }

                localExists = false;
            }

            if(!streams.length && !files.length && !this.hasOpenedDestination(opened, destination) && !localExists)
            {
                return { name, destination };
            }
        }

        throw new Error('No available feature name found. Choose a different feature name.');
    }

    /**
     * @description Identifies pending files or stream edits belonging to the requested destination.
     * @param {TaggedRecord[]} records Opened command results, including stream specifications.
     * @param {string} destination Candidate branch or stream path.
     * @returns {boolean} Whether pending work occupies this destination.
     */
    hasOpenedDestination(records, destination)
    {
        return records.some(record =>
        {
            if(record.depotFile)
            {
                return this.isPathWithinDirectory(String(record.depotFile), destination);
            }

            return typeof record.stream === 'string' && record.stream.toLowerCase() === destination.toLowerCase();
        });
    }

    /**
     * @description Selects a readable client name, numbering only when already taken.
     * @param {string} requested Project and feature name.
     * @param {PerforceService} perforce Source connection.
     * @returns {Promise<string>} Available client name.
     */
    async findAvailableClient(requested, perforce)
    {
        const clients = await perforce.runPerforceCommand([ 'clients', '-e', `${requested}*` ]);
        const occupied = new Set(clients.map(client => client.client.toLowerCase()));
        const maximumAttempts = 1000;
        for(let i = 1; i <= maximumAttempts; i++)
        {
            let candidate = requested;
            if(i > 1)
            {
                candidate = `${requested}-${i}`;
            }

            if(!occupied.has(candidate.toLowerCase()))
            {
                return candidate;
            }
        }

        throw new Error('No available client name found. Choose a different feature name.');
    }

    /**
     * @description Checks a concrete destination against the detected mode and depot layout.
     * @param {string} value Entered folder or complete stream path.
     * @param {DestinationContext} context Source mode, name, parent and depot metadata.
     * @returns {string|undefined} Input validation message, or undefined when valid.
     */
    validateDestination(value, context)
    {
        const depotName = value.trim().split('/')[2];
        const depot = context.depots.find(entry => entry.name.toLowerCase() === depotName?.toLowerCase());
        if(context.mode === 'classic' && depot?.type === 'stream')
        {
            return `//${depot.name} is a streams depot. A parent stream must be selected or set up for this project before creating a stream feature. Choosing this depot does not migrate the current classic project.`;
        }

        if(context.mode !== 'classic' && (/^\/\/[^/]+\/?$/).test(value.trim()))
        {
            return `That is only a depot. Enter the full new stream path, for example ${context.value}.`;
        }

        try
        {
            this.validateDepotDirectory(value.trim());
        }
        catch(error)
        {
            return error.message;
        }

        if(!depot || depot.type !== (context.mode === 'classic' ? 'local' : 'stream'))
        {
            return `Choose an existing ${context.mode === 'classic' ? 'classic' : 'stream'} depot. Available: ${context.depots.filter(entry => entry.type === (context.mode === 'classic' ? 'local' : 'stream'))
                .map(entry => `//${entry.name}`)
                .join(', ')}.`;
        }

        const streamDepth = value.trim()
            .replace(/\/$/, '')
            .split('/').length - DEPOT_PATH_PREFIX_SEGMENTS;
        if(context.mode !== 'classic' && streamDepth !== Number(depot.depth))
        {
            return `//${depot.name} requires stream paths ${depot.depth} level(s) below the depot. Example: ${context.value}.`;
        }

        if(context.mode === 'stream' && depot.name.toLowerCase() !== context.parent.split('/')[2].toLowerCase())
        {
            return `Create this sparse stream in its parent's depot: //${context.parent.split('/')[2]}.`;
        }

        return undefined;
    }

    /**
     * @description Builds mode-specific input guidance from actual server metadata.
     * @param {DestinationInput} input Perforce transport, source selection and feature name.
     * @returns {Promise<DestinationContext>} Input title, prompt, default value and validation context.
     */
    async buildDestinationContext(input)
    {
        const [client] = await input.perforce.runPerforceCommand([ 'client', '-o' ]);
        const stream = client.Stream ? (await input.perforce.runPerforceCommand([ 'stream', '-o', client.Stream ]))[0] : undefined;
        let mode = input.source.settings.mode || 'auto';
        if(mode === 'auto')
        {
            mode = 'classic';
            if(stream)
            {
                mode = stream.Type === 'task' ? 'tasks' : 'stream';
            }
        }

        if(mode !== 'classic' && !stream)
        {
            throw new Error('The current source is a classic workspace. Use classic mode, or open a workspace on an existing mainline stream before creating a stream feature.');
        }

        const depots = await input.perforce.runPerforceCommand(['depots']);
        if(mode !== 'classic')
        {
            let location = stream.Stream.slice(0, stream.Stream.lastIndexOf('/'));
            if(stream.Stream.split('/').length - DEPOT_PATH_PREFIX_SEGMENTS > 1)
            {
                location = `${location}-Features`;
            }

            const locations = depots.filter(depot => depot.type === 'stream')
                .filter(depot => Number(depot.depth) === stream.Stream.split('/').length - DEPOT_PATH_PREFIX_SEGMENTS)
                .map(depot => location.replace(/^\/\/[^/]+/, `//${depot.name}`));
            const value = this.buildFeatureDestination(location, { mode, name: input.name, parent: stream.Stream });
            return { mode, depots, name: input.name, parent: stream.Stream, value, locations,
                title: `Location for ${input.name} (${mode === 'tasks' ? 'task stream' : 'sparse development'})` };
        }

        const folder = input.source.folders[0];
        const relative = path.relative(client.Root, folder.path)
            .split(path.sep)
            .join('/');
        const mapped = this.resolveSourceMapping({ client, relative, folder });
        return { mode, depots, name: input.name, value: `${mapped.source}-features/${input.name}`,
            locations: [ `${mapped.source}-features`, ...depots.filter(depot => depot.type === 'local' || depot.type === 'stream').map(depot => `//${depot.name}`) ],
            title: `Location for ${input.name} (classic branch)` };
    }

    /**
     * @description Adds the already-entered feature name to a selected parent location.
     * @param {string} location Parent depot location entered or selected by the user.
     * @param {Pick<DestinationContext, 'mode' | 'name' | 'parent'>} context Detected source mode and feature name.
     * @returns {string} Concrete branch or stream destination.
     */
    buildFeatureDestination(location, context)
    {
        const parent = location.trim().replace(/\/+$/, '');
        const setting = this.buildDestinationSetting(parent, context);
        if(context.mode === 'classic')
        {
            return `${setting}/${context.name}`;
        }

        return setting.replaceAll(`\${feature}`, context.name);
    }

    /**
     * @description Converts a selected parent location into a reusable destination setting.
     * @param {string} location Selected depot location.
     * @param {Pick<DestinationContext, 'mode' | 'parent'>} context Source mode and parent stream.
     * @returns {string} Classic parent directory or stream template.
     */
    buildDestinationSetting(location, context)
    {
        const parent = location.trim().replace(/\/+$/, '');
        if(context.mode === 'classic')
        {
            return parent;
        }

        if(context.parent.split('/').length - DEPOT_PATH_PREFIX_SEGMENTS > 1)
        {
            return `${parent}/\${feature}`;
        }

        const streamName = context.parent.split('/').at(-1);
        return `${parent}/${streamName}-\${feature}`;
    }
}
