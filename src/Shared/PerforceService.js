import { execa } from 'execa';
import path from 'node:path';
import { ChangeListInfo, SubmitStates } from '#SRC/Shared/ChangeListInfo.js';
import { SwarmService } from '#SRC/Shared/SwarmService.js';
import { parseTaggedOutput, runTaggedStream } from '#SRC/Shared/PerforceOutput.js';

/** @import { Options as ExecaOptions } from 'execa' */
/** @import { FeatureWorkspaceSetup } from '#SRC/Features/FeatureWorkspaceService.js' */

/** @description Maximum time in milliseconds allowed for a Perforce command to finish. */
const PERFORCE_COMMAND_TIMEOUT_MS = 1_800_000;

/** @description Maximum buffered output size in bytes for a Perforce command without record streaming, such as `have` over a large root. */
const PERFORCE_MAX_OUTPUT_BYTES = 536_870_912;

/** @description Perforce generic error code treated as an empty result when missing records are allowed. */
const PERFORCE_EMPTY_RESULT_CODE = 17;

/** @description Minimum Perforce record severity treated as an error. */
const PERFORCE_ERROR_SEVERITY = 3;

/** @description Maximum time in milliseconds to resolve Perforce credentials. */
const PERFORCE_CREDENTIAL_TIMEOUT_MS = 15_000;

/** @description File arguments processed per server batch when supplied through standard input. */
const PERFORCE_FILE_BATCH_SIZE = 1024;

/** @description Characters of file arguments per `p4 ignores` call, below the 32,767-character Windows command-line limit. */
const IGNORES_COMMAND_LINE_LENGTH = 24_000;

/**
 * @description Removes the transport prefix and case from a server address so ticket entries match P4PORT values.
 * @param {string} address Server address such as ssl:Host:1666.
 * @returns {string} Comparable address such as host:1666.
 */
function normalizeServerAddress(address)
{
    return address.replace(/^(?:ssl|tcp)[46]?:/i, '').toLowerCase();
}

/**
 * @typedef {Object} PerforceConnection
 * @property {string} [port] Server address passed as P4PORT.
 * @property {string} [user] Perforce login name.
 * @property {string} [client] Perforce client name.
 * @property {string} [charset] Character encoding for Unicode servers.
 * @property {string} [cwd] Local directory used by isolated commands.
 */

/**
 * @typedef {Object} PerforceCommandOptions
 * @property {string} [input] Plain-text form written to standard input.
 * @property {boolean} [allowMissing] Accept Perforce's empty-result error (generic 17).
 * @property {function(TaggedRecord): void} [onRecord] Receives tagged records as command output arrives.
 * @property {string[]} [fileList] Exact file specifications passed through standard input instead of the command line.
 */

/**
 * @typedef {Record<string, string | number>} TaggedRecord
 * @description Raw CLI fields, including numbered view entries and numeric error metadata.
 */

/**
 * @typedef {Record<string, string | number | string[]>} PerforceForm
 * @description Form field values; arrays are serialized as indented multiline fields.
 */

/**
 * @description Extracts numbered fields from a tagged Perforce form.
 * @param {TaggedRecord} record Tagged form.
 * @param {string} prefix Field prefix.
 * @returns {string[]} Values in numeric order.
 */
export function getNumberedFields(record, prefix)
{
    return Object.keys(record)
        .filter(key => new RegExp(`^${prefix}\\d+$`).test(key))
        .sort((left, right) => Number(left.slice(prefix.length)) - Number(right.slice(prefix.length)))
        .map(key => record[key]);
}

/**
 * @description Serializes a Perforce form, rejecting embedded control characters.
 * @param {PerforceForm} values Form fields; arrays represent multiline fields.
 * @returns {string} Form suitable for standard input.
 */
export function serializePerforceForm(values)
{
    return `${Object.entries(values)
        .map(([ key, value ]) =>
        {
            const entries = Array.isArray(value) ? value : [value];
            if(entries.some(entry => (/[\r\n\0]/).test(String(entry))))
            {
                throw new Error(`Invalid control character in ${key}.`);
            }

            return Array.isArray(value) ? `${key}:\n${value.map(entry => `\t${entry}`).join('\n')}` : `${key}: ${value}`;
        })
        .join('\n')}\n`;
}

/**
 * @description Splits a quoted Perforce mapping into its two paths.
 * @param {string} line Mapping line.
 * @returns {string[]} Mapping operands.
 */
export function parseViewMapping(line)
{
    return (line.match(/"[^"]*"|\S+/g) || []).map(part => part.replace(/^"|"$/g, ''));
}

/** @description Wraps the Perforce CLI for availability checks, changelist descriptions, and diffs in the tools and VS Code extension. */
export class PerforceService
{
    /**
     * @description Creates the Perforce command service with an optional connection.
     * @param {PerforceConnection} [connection] Initial connection settings.
     * @param {(message: string) => void} [reportSwarmError] Reports Swarm failures; defaults to stderr.
     */
    constructor(connection = {}, reportSwarmError = console.error)
    {
        /**
         * @description Swarm review client using this connection's Perforce credentials.
         * @type {SwarmService}
         */
        this._swarm = new SwarmService(this, reportSwarmError);

        /**
         * @description Revision used to invalidate work after connection changes.
         * @type {number}
         */
        this._connectionVersion = 0;
        this.updateConnection(connection);
    }

    /**
     * @description Replaces connection values; omitted fields clear previous values.
     * @param {PerforceConnection} connection New connection settings.
     * @returns {void} Updates the connection used by subsequent commands.
     */
    updateConnection(connection)
    {
        if(!connection || typeof connection !== 'object')
        {
            return;
        }

        const previousConnection = JSON.stringify(this.getConnection());

        /**
         * @description Perforce character encoding.
         * @type {string | undefined}
         */
        this._charset = this.normalizeConnectionValue(connection.charset);

        /**
         * @description Working directory for isolated commands.
         * @type {string | undefined}
         */
        this._cwd = this.normalizeConnectionValue(connection.cwd);

        /**
         * @description Active client name.
         * @type {string | undefined}
         */
        this._client = this.normalizeConnectionValue(connection.client);

        /**
         * @description Active login name.
         * @type {string | undefined}
         */
        this._user = this.normalizeConnectionValue(connection.user);

        /**
         * @description Active server address.
         * @type {string | undefined}
         */
        this._port = this.normalizeConnectionValue(connection.port);
        if(previousConnection !== JSON.stringify(this.getConnection()))
        {
            this._connectionVersion += 1;
        }
    }

    /**
     * @description Identifies the current connection, including changes away and back.
     * @returns {number} Connection revision.
     */
    getConnectionVersion()
    {
        return this._connectionVersion;
    }

    /**
     * @description Trims a connection value and treats empty or non-string values as unset.
     * @param {string | undefined} value Connection field value.
     * @returns {string | undefined} Trimmed value, or undefined when unset.
     */
    normalizeConnectionValue(value)
    {
        if(typeof value !== 'string')
        {
            return undefined;
        }

        return value.trim() || undefined;
    }

    /**
     * @description Build p4 command arguments including -c <client> if a client is configured.
     * @param {string[]} baseArgs Base p4 subcommand + args.
     * @returns {string[]} Fully constructed args array.
     */
    _buildArgs(baseArgs)
    {
        if(this.settingIsValid(this._client))
        {
            baseArgs = [ '-c', this._client, ...baseArgs ];
        }

        if(this.settingIsValid(this._user))
        {
            baseArgs = [ '-u', this._user, ...baseArgs ];
        }

        if(this.settingIsValid(this._port))
        {
            baseArgs = [ '-p', this._port, ...baseArgs ];
        }

        if(this.settingIsValid(this._charset))
        {
            baseArgs = [ '-C', this._charset, ...baseArgs ];
        }

        return baseArgs.slice();
    }

    /**
     * @description Executes a command and returns its standard output, rejecting process failures.
     * @param {string} executable Program to run without a shell.
     * @param {string[]} args Command arguments.
     * @param {ExecaOptions} [options] Optional working directory, input and execution limits.
     * @returns {Promise<string>} Standard output from a successful command.
     */
    async run(executable, args, options = {})
    {
        const result = await execa(executable, args, options);

        return result.stdout;
    }

    /**
     * @description Returns the current connection and feature working directory.
     * @returns {PerforceConnection} Connection snapshot for a saved feature operation.
     */
    getConnection()
    {
        return {
            port: this._port,
            user: this._user,
            client: this._client,
            charset: this._charset,
            cwd: this._cwd
        };
    }

    /**
     * @description Checks P4IGNORE for many files through the local-only ignores command, a command-line-sized batch per process.
     * @param {string[]} files Absolute local filenames.
     * @returns {Promise<Set<string>>} Resolved, lowercased paths that Perforce ignore rules match.
     */
    async findIgnoredFiles(files)
    {
        const batches = [[]];
        let batchLength = 0;
        for(const file of files)
        {
            if(batches.at(-1).length && batchLength + file.length > IGNORES_COMMAND_LINE_LENGTH)
            {
                batches.push([]);
                batchLength = 0;
            }

            batches.at(-1).push(file);
            batchLength += file.length + 1;
        }

        const ignored = new Set();
        const options = { cwd: this._cwd, timeout: PERFORCE_CREDENTIAL_TIMEOUT_MS, maxBuffer: PERFORCE_MAX_OUTPUT_BYTES };
        for(const batch of batches.filter(entry => entry.length))
        {
            const output = await this.run('p4', this._buildArgs([ 'ignores', '-i', ...batch ]), options);
            for(const line of output.split(/\r?\n/))
            {
                const file = line.match(/^(?<file>.+) ignored$/)?.groups.file;
                if(file)
                {
                    ignored.add(path.resolve(this._cwd || '', file).toLowerCase());
                }
            }
        }

        return ignored;
    }

    /**
     * @description Executes Perforce through the shared runner and interprets its structured response.
     * @param {string[]} args Perforce command arguments.
     * @param {PerforceCommandOptions} options Optional form input and empty-result handling.
     * @returns {Promise<TaggedRecord[]>} Data records, or an empty array after form submission.
     */
    async runPerforceCommand(args, options = {})
    {
        const commandArgs = [ '-v', 'net.maxwait=60' ];
        const executionOptions = {
            cwd: this._cwd,
            input: options.input,
            timeout: PERFORCE_COMMAND_TIMEOUT_MS,
            maxBuffer: PERFORCE_MAX_OUTPUT_BYTES
        };

        if(options.fileList !== undefined)
        {
            if(options.input !== undefined || !options.fileList.length || options.fileList.some(file => typeof file !== 'string' || !file || (/[\r\n\0]/).test(file)))
            {
                throw new Error('A bulk Perforce request requires a nonempty list of single-line file specifications and no form input.');
            }

            commandArgs.push('-b', String(PERFORCE_FILE_BATCH_SIZE), '-x', '-');
            executionOptions.input = `${options.fileList.join('\n')}\n`;
        }

        if(options.input !== undefined)
        {
            commandArgs.push(...args);
            await this.run('p4', this._buildArgs(commandArgs), executionOptions);

            return [];
        }

        commandArgs.push('-Mj', '-ztag', ...args);
        let records;
        let failure;
        try
        {
            if(options.onRecord)
            {
                records = await runTaggedStream(this._buildArgs(commandArgs), executionOptions, options.onRecord);
            }
            else
            {
                records = parseTaggedOutput(await this.run('p4', this._buildArgs(commandArgs), executionOptions));
            }
        }
        catch(error)
        {
            if(error.timedOut || error.isCanceled || error.signal || !Number.isInteger(error.exitCode))
            {
                throw error;
            }

            records = error.records ?? parseTaggedOutput(error.stdout || '');
            failure = error;
        }

        const errors = [];
        let allowedMissing = false;
        for(const record of records)
        {
            if(options.allowMissing && Number(record.generic) === PERFORCE_EMPTY_RESULT_CODE)
            {
                allowedMissing = true;
            }
            else if(Number(record.severity) >= PERFORCE_ERROR_SEVERITY)
            {
                errors.push(record.data);
            }
        }

        if(errors.length)
        {
            throw new Error(errors.join('\n'));
        }

        if(failure && !allowedMissing)
        {
            throw failure;
        }

        return records.filter(record => !record.severity);
    }

    /**
     * @description Creates a scoped task or sparse development stream on the active server.
     * @param {FeatureWorkspaceSetup} setup Reviewed feature destination, parent and selected paths.
     * @returns {Promise<void>} Resolves after saving the stream specification.
     */
    async createFeatureStream(setup)
    {
        if(setup.mode !== 'stream' && setup.mode !== 'tasks')
        {
            throw new Error('Stream creation requires sparse development or task mode.');
        }

        let streamType = 'task';
        let revision = '';
        if(setup.mode === 'stream')
        {
            streamType = 'sparsedev';
            revision = ` @${setup.baseline}`;
        }

        let paths = setup.scopes.map(scope => `share ${scope.streamPath}${revision}`);
        if(setup.mode === 'stream' && setup.inheritParentPaths)
        {
            paths = [`share ...${revision}`];
        }

        const streamFields = {
            Stream: setup.destination,
            Owner: setup.connection.user,
            Name: setup.name,
            Parent: setup.parent,
            ParentView: 'inherit',
            Type: streamType,
            Options: 'ownersubmit locked toparent fromparent mergedown',
            Description: `CodeReview feature ${setup.identifier}; integrate to ${setup.sourceMain}`,
            Paths: paths
        };

        const input = serializePerforceForm(streamFields);
        await this.runPerforceCommand([ 'stream', '-i' ], { input });
    }

    /**
     * @description Unlocks only an owned CodeReview stream immediately before its requested deletion.
     * @param {FeatureWorkspaceSetup} plan Recorded feature stream.
     * @returns {Promise<void>} Preserves every other stream specification field.
     */
    async unlockFeatureStream(plan)
    {
        const [stream] = await this.runPerforceCommand([ 'stream', '-o', plan.destination ]);
        if(stream.Owner !== plan.connection.user || !stream.Description?.includes(plan.identifier))
        {
            throw new Error('Stream ownership changed before deletion.');
        }

        if(!stream.Options.split(/\s+/).includes('locked'))
        {
            return;
        }

        const original = await this.run('p4', this._buildArgs([ 'stream', '-o', plan.destination ]), { cwd: this._cwd, timeout: PERFORCE_CREDENTIAL_TIMEOUT_MS });
        const input = original.replace(/^Options:[\t ]*(?<options>[^\r\n]*)/m, (...args) =>
        {
            const groups = args.at(-1);
            const options = groups.options.split(/\s+/)
                .map(option =>
                {
                    if(option === 'locked')
                    {
                        return 'unlocked';
                    }

                    return option;
                });

            return `Options: ${options.join(' ')}`;
        });

        if(input === original)
        {
            throw new Error('Could not locate the owned stream lock setting.');
        }

        await this.runPerforceCommand([ 'stream', '-i' ], { input });
    }

    /**
     * @description Checks generated stream mappings against the selected source scope.
     * @param {FeatureWorkspaceSetup} plan Reviewed plan.
     * @param {TaggedRecord} stream Server-generated stream form.
     * @returns {void} Throws if inheritance broadens or redirects the scope.
     */
    validateStream(plan, stream)
    {
        if(plan.mode === 'stream' && plan.inheritParentPaths)
        {
            this.validateInheritedStream(plan, stream);

            return;
        }

        const views = getNumberedFields(stream, 'View');
        if(!views.length)
        {
            throw new Error('The server generated an empty stream view.');
        }

        for(const line of views)
        {
            const [ depot, relative ] = parseViewMapping(line);
            const normalized = depot.replace(/^\+/, '').replace(/\/\.\.\.$/, '');
            const allowed = plan.scopes.some(scope => (normalized === scope.target || plan.mode === 'stream' && normalized === scope.source) && relative === scope.streamPath);
            if(!allowed)
            {
                throw new Error(`The generated stream view contains an unselected or remapped path: ${line}. No population or sync was performed. Inspect the saved feature workspace record and stream spec.`);
            }
        }

        if(plan.mode === 'stream')
        {
            const changes = getNumberedFields(stream, 'ChangeView');
            if(changes.length !== plan.scopes.length || changes.some(line => !line.endsWith(`@${plan.baseline}`)))
            {
                throw new Error('The server did not preserve the reviewed sparse baseline. No files were synced. Inspect the saved stream before retrying.');
            }
        }
    }

    /**
     * @description Verifies sparse inheritance without restricting the parent's generated view to editor folders.
     * @param {FeatureWorkspaceSetup} plan Reviewed feature plan.
     * @param {TaggedRecord} stream Server-generated stream form.
     * @returns {void} Throws when the saved stream changes the reviewed parent or baseline.
     */
    validateInheritedStream(plan, stream)
    {
        const paths = getNumberedFields(stream, 'Paths');
        const sameStream = stream.Stream === plan.destination && stream.Parent === plan.parent;
        const inheritsParent = stream.Type === 'sparsedev' && stream.ParentView === 'inherit';
        const sharesBaseline = paths.length === 1 && paths[0] === `share ... @${plan.baseline}`;
        const hasOverrides = getNumberedFields(stream, 'Remapped').length > 0 || getNumberedFields(stream, 'Ignored').length > 0;
        if(!sameStream || !inheritsParent || !sharesBaseline || hasOverrides)
        {
            throw new Error('The sparse stream no longer inherits the reviewed parent paths. No files were synced.');
        }

        if(!getNumberedFields(stream, 'View').length)
        {
            throw new Error('The server generated an empty stream view.');
        }

        const changes = getNumberedFields(stream, 'ChangeView').filter(line => line.startsWith(`${plan.parent}/`));
        if(!changes.length || changes.some(line => !line.endsWith(`@${plan.baseline}`)))
        {
            throw new Error('The server did not preserve the reviewed sparse baseline. No files were synced.');
        }
    }

    /**
     * @description Checks if a setting value is valid (non-empty and not the string "none").
     * @param {string|undefined} settingValue Value to validate.
     * @returns {boolean} True if valid, otherwise false.
     */
    settingIsValid(settingValue)
    {
        if(typeof settingValue !== 'string')
        {
            return false;
        }

        const trimmed = settingValue.trim();

        return trimmed.length > 0 && trimmed.toLowerCase() !== 'none';
    }

    /** Ensures `p4` is available by executing `p4 -V`. */
    async _ensureAvailable()
    {
        const p4Available = await this.run('p4', ['-V']);

        return p4Available.includes('Perforce - The Fast Software Configuration Management System');
    }

    /** Returns a list of depot files from `p4 describe -s <cl>`. */
    async getChangelistFiles(changelistNumber)
    {
        if(!await this._ensureAvailable())
        {
            return [];
        }

        const strOut = await this.run('p4', this._buildArgs([ 'describe', '-s', String(changelistNumber) ]));
        const arrLines = strOut.split(/\r?\n/);
        const arrFiles = [];
        let bInFiles = false;

        for(const strLine of arrLines)
        {
            if(strLine.startsWith('Affected files ...'))
            {
                bInFiles = true;
                continue;
            }

            if(!bInFiles)
            {
                continue;
            }

            if(!strLine.trim())
            {
                break;
            }

            const match = strLine.match(/^\.\.\.\s+(?<depotPath>[^#\s]+)#\d+\s+\w+/);
            if(match)
            {
                arrFiles.push(this.sanitizeDepotPath(match.groups.depotPath));
            }
        }

        return arrFiles;
    }

    /** Returns full `p4 describe -du [-S] <cl>` output for diffs. */
    async getDescribeOutput(changelistNumber, bShelved)
    {
        if(!await this._ensureAvailable())
        {
            return '';
        }

        const arrArgs = [ 'describe', '-du' ];
        if(bShelved)
        {
            arrArgs.push('-S');
        }

        arrArgs.push(String(changelistNumber));

        return await this.run('p4', this._buildArgs(arrArgs));
    }

    /** Returns summary `p4 describe -s [-S] <cl>` output for parsing files and revs. */
    async getDescribeSummaryOutput(changelistNumber, bShelved = false)
    {
        if(!await this._ensureAvailable())
        {
            return '';
        }

        const arrArgs = [ 'describe', '-s' ];
        if(bShelved)
        {
            arrArgs.push('-S');
        }

        arrArgs.push(String(changelistNumber));

        return await this.run('p4', this._buildArgs(arrArgs));
    }

    /** Returns a unique list of depot file paths for shelved files in the changelist. Internally runs `p4 describe -s -S` and parses the result. */
    async getShelvedFilesFromChangelist(changelistNumber)
    {
        if(!await this._ensureAvailable())
        {
            return [];
        }

        const strOut = await this.getDescribeSummaryOutput(changelistNumber, true);
        const arrFiles = [];
        const setSeen = new Set();
        const fileSummaryPattern = /^\.\.\.\s+(?<depotPath>\/\/\S+?)#(?<revision>\d+)\s+(?<action>\w+)/;

        for(const strLine of String(strOut || '').split(/\r?\n/))
        {
            const matches = strLine.match(fileSummaryPattern);
            if(matches)
            {
                const strFile = this.sanitizeDepotPath(matches.groups.depotPath);
                if(!setSeen.has(strFile))
                {
                    setSeen.add(strFile);
                    arrFiles.push(strFile);
                }
            }
        }

        return arrFiles;
    }

    /**
     * @description Returns a map of changelist number -> unique shelved file list using a single `p4 describe -s -S` call for all provided changelists.
     * @param {number[]} changelistNumbers Array of changelist numbers.
     * @returns {Promise<Map<number, string[]>>}
     */
    async getShelvedFilesFromChangelists(changelistNumbers)
    {
        const result = new Map();
        if(!Array.isArray(changelistNumbers) || changelistNumbers.length === 0)
        {
            return result;
        }

        if(!await this._ensureAvailable())
        {
            return result;
        }

        const arrArgs = [ 'describe', '-s', '-S', ...changelistNumbers.map(changelistNumber => String(changelistNumber)) ];
        const out = await this.run('p4', this._buildArgs(arrArgs));
        const reHeader = /^Change\s+(?<changelistNumber>\d+)\b/;
        const reFile = /^\.\.\.\s+(?<depotPath>\/\/\S+?)#(?<revision>\d+)\s+\w+/;
        let currentCl = undefined;
        let currentSet = undefined;

        for(const line of String(out || '').split(/\r?\n/))
        {
            const mHead = line.match(reHeader);
            if(mHead)
            {
                currentCl = Number(mHead.groups.changelistNumber);
                currentSet = new Set();
                result.set(currentCl, []);
                continue;
            }

            if(!currentCl)
            {
                continue;
            }

            const mFile = line.match(reFile);
            if(mFile)
            {
                const depotPath = this.sanitizeDepotPath(mFile.groups.depotPath);
                if(!currentSet.has(depotPath))
                {
                    currentSet.add(depotPath);
                    const arr = result.get(currentCl);
                    arr.push(depotPath);
                }
            }
        }

        return result;
    }

    /** Returns unified diff between two revisions via `p4 diff2 -du`. */
    async getUnifiedDiffBetweenRevs(strDepotFile, nFromRev, nToRev)
    {
        const lhs = `${strDepotFile}#${nFromRev}`;
        const rhs = `${strDepotFile}#${nToRev}`;
        const out = await this.run('p4', this._buildArgs([ 'diff2', '-du', lhs, rhs ]));

        return out;
    }

    /** Returns file contents for a specific depot revision via `p4 print -q`. Useful for constructing a proper side-by-side diff in the editor. */
    async getFileContentAtRevision(strDepotFile, nRev)
    {
        const target = `${strDepotFile}#${nRev}`;
        const out = await this.run('p4', this._buildArgs([ 'print', '-q', target ]));

        return out;
    }

    /**
     * @description Normalizes or sanitizes depot paths. Currently passthrough for potential future logic.
     * @param {string} strPath Raw depot path.
     * @returns {string} Sanitized depot path.
     */
    sanitizeDepotPath(strPath)
    {
        return strPath;
    }

    /** Returns a list of shelved changelist numbers for the given user. */
    async getPendingChangelistsForUser(strUser)
    {
        if(!await this._ensureAvailable())
        {
            return [];
        }

        const out = await this.run('p4', this._buildArgs([ 'changes', '-u', String(strUser) ]));
        const arr = [];

        for(const line of String(out || '').split(/\r?\n/))
        {
            const matches = line.match(/^Change\s+(?<changelistNumber>\d+)\b/);
            if(matches)
            {
                arr.push(Number(matches.groups.changelistNumber));
            }
        }

        return arr;
    }

    /**
     * @description Returns fully populated ChangeListInfo objects for a user using a single `p4 changes -l -u <user>` call.
     * Parses changelist number, date, submit state (*pending*), and multi-line description.
     * @param {string} strUser Perforce user.
     * @param {string} [swarmUrl] Optional Swarm URL to fetch review status.
     * @param {Function} [onUpdate] Optional callback to notify when background fetching updates a changelist.
     * @returns {Promise<ChangeListInfo[]>}
     */
    async getChangeListInfoForUser(strUser, swarmUrl, onUpdate)
    {
        if(!await this._ensureAvailable())
        {
            return [];
        }

        const out = await this.run('p4', this._buildArgs([ 'changes', '-l', '-u', String(strUser) ]));
        const result = [];
        let current = undefined;
        const headerRegex = /^Change\s+(?<changelistNumber>\d+)\s+on\s+(?<date>\d{4}\/\d{2}\/\d{2})\s+by\s+(?<userClient>\S+)(?:\s+\*pending\*)?/;

        for(const rawLine of String(out || '').split(/\r?\n/))
        {
            const line = rawLine;
            const headerMatch = line.match(headerRegex);

            if(headerMatch)
            {
                if(current)
                {
                    result.push(current);
                }

                const number = Number(headerMatch.groups.changelistNumber);
                const date = headerMatch.groups.date;
                const pending = line.includes('*pending*') ? SubmitStates.PENDING : SubmitStates.SUBMITTED;
                current = new ChangeListInfo({ changelistNumber: number, submitState: pending, date });
                continue;
            }

            if(!current || line.trim().length === 0)
            {
                continue;
            }

            if((/^[\t ]+/).test(line))
            {
                current.description += line.replace(/^\s+/, '');
            }
        }

        if(current)
        {
            result.push(current);
        }

        await this._swarm.populateReviews(result, swarmUrl, onUpdate);

        return result;
    }

    /**
     * @description Returns a map of changelist -> submitted file list using a single `p4 describe -s` call.
     * @param {number[]} changelistNumbers Changelist numbers.
     * @returns {Promise<Map<number, string[]>>}
     */
    async getSubmittedFilesFromChangelists(changelistNumbers)
    {
        const result = new Map();
        if(!Array.isArray(changelistNumbers) || changelistNumbers.length === 0)
        {
            return result;
        }

        if(!await this._ensureAvailable())
        {
            return result;
        }

        const arrArgs = [ 'describe', '-s', ...changelistNumbers.map(changelistNumber => String(changelistNumber)) ];
        const out = await this.run('p4', this._buildArgs(arrArgs));
        const reHeader = /^Change\s+(?<changelistNumber>\d+)\b/;
        const reFile = /^\.\.\.\s+(?<depotPath>\/\/\S+?)#(?<revision>\d+)\s+\w+/;
        let currentCl = undefined;
        let currentSet = undefined;

        for(const line of String(out || '').split(/\r?\n/))
        {
            const mHead = line.match(reHeader);
            if(mHead)
            {
                currentCl = Number(mHead.groups.changelistNumber);
                currentSet = new Set();
                result.set(currentCl, []);
                continue;
            }

            if(!currentCl)
            {
                continue;
            }

            const mFile = line.match(reFile);
            if(mFile)
            {
                const depotPath = this.sanitizeDepotPath(mFile.groups.depotPath);
                if(!currentSet.has(depotPath))
                {
                    currentSet.add(depotPath);
                    const arr = result.get(currentCl);
                    arr.push(depotPath);
                }
            }
        }

        return result;
    }

    /**
     * @description Prints one file from a reviewed shelf or its base revision.
     * @param {string} spec Depot path with a revision or shelf selector.
     * @returns {Promise<string>} Unmodified file text.
     */
    async reviewText(spec)
    {
        const maxBuffer = 4194304;
        return await this.run('p4', this._buildArgs([ 'print', '-q', spec ]), {
            cwd: this._cwd, stripFinalNewline: false, maxBuffer: maxBuffer, timeout: PERFORCE_COMMAND_TIMEOUT_MS
        });
    }

    /**
     * @description Attempts to resolve the Swarm URL via `p4 property`.
     * @returns {Promise<string|undefined>}
     */
    async getSwarmUrlFromProperty()
    {
        try
        {
            const [property] = await this.runPerforceCommand([ 'property', '-l', '-n', 'P4.Swarm.URL' ]);
            return property?.value?.trim().replace(/\/$/, '');
        }
        catch
        {
            return undefined;
        }
    }

    /**
     * @description Reads the saved ticket for the active Perforce server and user without starting a login.
     * @returns {Promise<{user: string, loginTicket: string}>} Active username and saved login ticket.
     */
    async getLoginCredentials()
    {
        const options = { cwd: this._cwd, stdin: 'ignore', timeout: PERFORCE_CREDENTIAL_TIMEOUT_MS };
        const infoArgs = this._buildArgs([ '-ztag', 'info' ]);
        const ticketArgs = this._buildArgs(['tickets']);
        let info;
        try
        {
            info = await this.run('p4', infoArgs, options);
        }
        catch
        {
            throw new Error('Cannot resolve the Perforce connection. Check the configured server, user, and workspace connection.');
        }

        let tickets;
        try
        {
            tickets = await this.run('p4', ticketArgs, options);
        }
        catch
        {
            throw new Error('Cannot read saved Perforce tickets. Check access to the P4TICKETS file.');
        }

        const user = info.match(/^\.\.\. userName (?<user>.+)\r?$/m)?.groups.user.trim();
        const server = info.match(/^\.\.\. serverAddress (?<server>.+)\r?$/m)?.groups.server.trim();
        let loginTicket = this._findSavedLoginTicket(tickets, { user: user, port: server });
        if(!loginTicket && !this._port)
        {
            // Tickets are saved under the P4PORT the user logged in with, which may be an alias set through p4 set or P4CONFIG.
            const environmentPort = await this._readEnvironmentPort(options);
            loginTicket = this._findSavedLoginTicket(tickets, { user: user, port: environmentPort });
        }

        if(user && !loginTicket)
        {
            try
            {
                const status = await this.run('p4', this._buildArgs([ 'login', '-s' ]), options);
                if(status.trim() === "'login' not necessary, no password set for this user.")
                {
                    return { user: user, loginTicket: '' };
                }
            }
            catch
            {
                // An expired login requires the same guidance as a missing ticket.
            }
        }

        if(!user || !loginTicket)
        {
            throw new Error('No saved Perforce ticket matches the active server and user. Run p4 login for that connection, then refresh the review view.');
        }

        return { user: user, loginTicket: loginTicket };
    }

    /**
     * @description Reads the effective P4PORT from the environment, registry or P4CONFIG for the working directory.
     * @param {ExecaOptions} options Process settings for the lookup.
     * @returns {Promise<string | undefined>} Effective P4PORT, if one is set.
     */
    async _readEnvironmentPort(options)
    {
        let output;
        try
        {
            output = await this.run('p4', [ 'set', '-q', 'P4PORT' ], options);
        }
        catch
        {
            return undefined;
        }

        return output.match(/^P4PORT=(?<port>\S+)/m)?.groups.port;
    }

    /**
     * @description Selects a saved ticket by exact user and server identity, allowing Perforce transport prefixes.
     * @param {string} output Output of p4 tickets.
     * @param {PerforceConnection} connection Resolved server and user.
     * @returns {string | undefined} Matching ticket, if present.
     */
    _findSavedLoginTicket(output, connection)
    {
        const serverAddresses = [ connection.port, this._port ].filter(Boolean)
            .map(address => normalizeServerAddress(address));
        for(const line of output.split(/\r?\n/))
        {
            const match = line.match(/^(?<server>\S+)\s+\((?<user>[^)]+)\)\s+(?<loginTicket>[a-f0-9]{32})\s*$/i);
            if(!match || match.groups.user !== connection.user)
            {
                continue;
            }

            const address = normalizeServerAddress(match.groups.server);
            if(serverAddresses.includes(address))
            {
                return match.groups.loginTicket;
            }
        }

        return undefined;
    }
}
