import { ignoreMissingFile } from '#SRC/Shared/AsyncUtils.js';
import * as filesystem from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';

/** @import { FeatureWorkspaceSetup } from '#SRC/Features/FeatureWorkspaceService.js' */
/** @import { PerforceService } from '#SRC/Shared/PerforceService.js' */
/** @import { TaggedRecord } from '#SRC/Shared/PerforceService.js' */

/** @typedef {{name: string, path: string, local: string, target: string}} TransferScope */
/** @typedef {{depotFile: string, clientFile: string, rev: string | number, action: string}} SeedCandidate */
/** @typedef {{depotFile: string, digest?: string, headType?: string, headModTime?: string | number}} SeedMetadata */
/** @typedef {{plan: FeatureWorkspaceSetup, scope: TransferScope, candidates: SeedCandidate[], metadataByFile: Map<string, SeedMetadata>}} SeedCopyInput */
/** @typedef {{copied: number, missing: number, changed: number, unsupported: number}} SeedTotals */

/** @description Maximum simultaneous file verification and copy operations. */
const SEED_COPY_WORKERS = 4;

/** @description File count between seeding progress updates. */
const SEED_PROGRESS_INTERVAL = 100;

/** @description Perforce file type modifier that preserves the submitted modification time. */
const PRESERVE_MODIFICATION_TIME_MODIFIER = 'm';

/** @description Permission bit that grants write access to the file owner. */
const OWNER_WRITE_BIT = 0o200;

/** @description Milliseconds in one second, for elapsed-time messages. */
const MILLISECONDS_PER_SECOND = 1000;

/** @description Validates filesystem boundaries and copies feature content without following links. */
export class FeatureFiles
{
    /**
     * @description Uses the inherited stream view for sparse transfers and selected folders for scoped branches.
     * @param {FeatureWorkspaceSetup} plan Feature plan.
     * @returns {TransferScope[]} Transfer roots independent of editor folders.
     */
    static transferScopes(plan)
    {
        if(plan.mode === 'stream' && plan.inheritParentPaths)
        {
            return [{ name: plan.parent, path: plan.sourceRoot, local: plan.root, target: plan.destination }];
        }

        return plan.scopes;
    }

    /**
     * @description Resolves a relative file strictly beneath its configured directory.
     * @param {string} root Allowed directory.
     * @param {string} relative Relative file path.
     * @returns {string} Contained absolute path.
     */
    static contained(root, relative)
    {
        const file = path.resolve(root, relative);
        const difference = path.relative(path.resolve(root), file);
        if(!difference || difference.startsWith('..') || path.isAbsolute(difference))
        {
            throw new Error(`File escapes its feature directory: ${file}`);
        }

        return file;
    }

    /**
     * @description Rejects links in every existing path component, including parent directories.
     * @param {string} file Absolute path to inspect.
     * @returns {Promise<void>} Resolves for ordinary filesystem paths.
     */
    static async assertOrdinaryPath(file)
    {
        let current = path.resolve(file);
        while(current)
        {
            const info = await ignoreMissingFile(filesystem.lstat(current), undefined);
            if(info?.isSymbolicLink())
            {
                throw new Error(`Linked paths are not supported: ${current}`);
            }

            const parent = path.dirname(current);
            if(parent === current)
            {
                return;
            }

            current = parent;
        }
    }

    /**
     * @description Finds a linked path component between a root and a file inside it. The root and its parents may be links,
     * such as a junctioned drive folder or macOS /tmp, because only paths below the root are created or copied.
     * @param {string} root Directory the file must stay inside.
     * @param {string} file Path inside root.
     * @returns {Promise<string | undefined>} First linked component, or undefined when every component below root is ordinary.
     */
    static async findLinkBelow(root, file)
    {
        const resolvedRoot = path.resolve(root);
        let current = path.resolve(file);
        let relative = path.relative(resolvedRoot, current);
        while(relative && !relative.startsWith('..') && !path.isAbsolute(relative))
        {
            const info = await ignoreMissingFile(filesystem.lstat(current), undefined);
            if(info?.isSymbolicLink())
            {
                return current;
            }

            current = path.dirname(current);
            relative = path.relative(resolvedRoot, current);
        }

        return undefined;
    }

    /**
     * @description Rejects a path when it, or any component between it and root, is a link.
     * @param {string} root Directory the file must stay inside.
     * @param {string} file Path inside root.
     * @returns {Promise<void>} Resolves when no link is found below root.
     */
    static async assertNoLinkBelow(root, file)
    {
        const linked = await this.findLinkBelow(root, file);
        if(linked)
        {
            throw new Error(`Linked paths are not supported: ${linked}`);
        }
    }

    /**
     * @description Converts supported text to Perforce's canonical digest representation.
     * @param {Buffer} bytes Local file bytes.
     * @param {string} type Perforce base type.
     * @returns {Buffer} Canonical bytes.
     */
    static canonical(bytes, type)
    {
        if(type === 'text')
        {
            return Buffer.from(bytes.toString('latin1').replaceAll('\r\n', '\n'), 'latin1');
        }

        return bytes;
    }

    /**
     * @description Makes an existing feature file writable while preserving its executable permissions.
     * @param {string} file Destination file.
     * @returns {Promise<void>} Missing files need no permission change.
     */
    static async makeWritable(file)
    {
        try
        {
            const info = await filesystem.stat(file);
            await filesystem.chmod(file, info.mode | OWNER_WRITE_BIT);
        }
        catch(error)
        {
            if(error.code !== 'ENOENT')
            {
                throw error;
            }
        }
    }

    /**
     * @description Copies only files matching the exact destination revision and flushes verified copies.
     * @param {FeatureWorkspaceSetup} plan Reviewed feature.
     * @param {PerforceService} perforce Destination connection.
     * @param {function(string): void} report Activity receiver.
     * @returns {Promise<void>} Unmatched files remain for normal sync.
     */
    static async seed(plan, perforce, report)
    {
        const started = Date.now();
        const totals = { copied: 0, missing: 0, changed: 0, unsupported: 0 };
        const initialBranchRevision = '#1';
        let revision = initialBranchRevision;
        if(plan.mode === 'stream')
        {
            revision = '';
        }

        for(const scope of this.transferScopes(plan))
        {
            const candidates = await this.scanSeedCandidates({ scope, revision }, perforce, report);
            if(!candidates.length)
            {
                report(`No files need seeding in ${scope.name}.`);
                continue;
            }

            const metadataByFile = await this.readSeedMetadata({ scope, candidates }, perforce, report);
            const copyInput = { plan, scope, candidates, metadataByFile };
            const verified = await this.copySeedCandidates(copyInput, totals, report);
            if(verified.length)
            {
                report(`Registering ${verified.length} verified local copies with Perforce…`);
                const updateHaveListOnlyFlag = '-k';
                await perforce.runPerforceCommand([ 'sync', updateHaveListOnlyFlag ], { fileList: verified });
                report(`Registered ${verified.length} files; they will not be downloaded.`);
            }
        }

        const seconds = ((Date.now() - started) / MILLISECONDS_PER_SECOND).toFixed(1);
        report(`Local seeding finished in ${seconds}s: ${totals.copied} reused; ${totals.missing} missing locally, ${totals.changed} different, ${totals.unsupported} unsupported. Remaining files will use normal sync.`);
    }

    /**
     * @description Finds pending submitted files and reports scan progress.
     * @param {{scope: TransferScope, revision: string}} input Transfer scope and revision selector.
     * @param {PerforceService} perforce Destination connection.
     * @param {function(string): void} report Activity receiver.
     * @returns {Promise<SeedCandidate[]>} Files eligible for checksum verification.
     */
    static async scanSeedCandidates({ scope, revision }, perforce, report)
    {
        report(`Scanning submitted files to seed: ${scope.local}`);
        let discovered = 0;

        /**
         * @description Reports progress for submitted file records.
         * @param {TaggedRecord} record Perforce output record.
         * @returns {void} Updates the received file count.
         */
        function onScanRecord(record)
        {
            if(!record.depotFile)
            {
                return;
            }

            discovered++;
            if(discovered === 1 || discovered % SEED_PROGRESS_INTERVAL === 0)
            {
                report(`Found ${discovered} files to check in ${scope.name}`);
            }
        }

        const scanOptions = { allowMissing: true, onRecord: onScanRecord };
        const previewOnlyFlag = '-n';
        const recursiveRevisionSpec = `${scope.local}/...${revision}`;
        const pending = await perforce.runPerforceCommand([ 'sync', previewOnlyFlag, recursiveRevisionSpec ], scanOptions);
        return pending.filter(file => file.depotFile && file.rev && file.clientFile && file.action !== 'deleted');
    }

    /**
     * @description Reads exact submitted revision checksums and reports lookup progress.
     * @param {{scope: TransferScope, candidates: SeedCandidate[]}} input Transfer scope and candidate files.
     * @param {PerforceService} perforce Destination connection.
     * @param {function(string): void} report Activity receiver.
     * @returns {Promise<Map<string, SeedMetadata>>} Submitted metadata by depot file.
     */
    static async readSeedMetadata({ scope, candidates }, perforce, report)
    {
        report(`Reading submitted checksums for ${candidates.length} files in ${scope.name}…`);
        let received = 0;

        /**
         * @description Reports progress for submitted file records.
         * @param {TaggedRecord} record Perforce output record.
         * @returns {void} Updates the received file count.
         */
        function onMetadataRecord(record)
        {
            if(!record.depotFile)
            {
                return;
            }

            received++;
            if(received === 1 || received % SEED_PROGRESS_INTERVAL === 0)
            {
                report(`Read checksums: ${received} / ${candidates.length}`);
            }
        }

        const specifications = candidates.map(file => `${file.depotFile}#${file.rev}`);
        const metadataOptions = { fileList: specifications, onRecord: onMetadataRecord };
        const includeDigestFlag = '-Ol';
        const records = await perforce.runPerforceCommand([ 'fstat', includeDigestFlag ], metadataOptions);
        return new Map(records.map(record => [ record.depotFile, record ]));
    }

    /**
     * @description Verifies and copies candidates with bounded workers, waiting for every worker before propagating failures.
     * @param {SeedCopyInput} input Feature plan, scope, candidates and submitted metadata.
     * @param {SeedTotals} totals Running counts of copy and fallback results.
     * @param {function(string): void} report Activity receiver.
     * @returns {Promise<string[]>} Verified revisions ready for Perforce registration.
     */
    static async copySeedCandidates({ plan, scope, candidates, metadataByFile }, totals, report)
    {
        const verified = [];
        let next = 0;
        let checked = 0;
        const failures = [];
        report(`Checking and copying local files in ${scope.name} (${SEED_COPY_WORKERS} workers)…`);

        /** @description Copies queued files until the queue is exhausted or a worker fails. */
        const copyNext = async () =>
        {
            while(next < candidates.length && !failures.length)
            {
                const file = candidates[next++];
                try
                {
                    const metadata = metadataByFile.get(file.depotFile);
                    const result = await this.copySeedFile({ plan, scope, file, metadata });
                    totals[result.status]++;
                    checked++;
                    if(result.status === 'copied')
                    {
                        verified.push(`${file.depotFile}#${file.rev}`);
                        report(`Copied and verified: ${file.clientFile}`);
                    }
                    else
                    {
                        const type = metadata?.headType || 'unknown';
                        report(`Normal sync required: ${file.clientFile} (type: ${type}; ${result.reason})`);
                    }

                    if(checked === 1 || checked % SEED_PROGRESS_INTERVAL === 0 || checked === candidates.length)
                    {
                        report(`Checked ${checked} / ${candidates.length}; copied ${verified.length} locally`);
                    }
                }
                catch(error) { failures.push(error); }
            }
        };

        const workers = [];
        for(let i = 0; i < SEED_COPY_WORKERS; i++)
        {
            workers.push(copyNext());
        }

        await Promise.all(workers);
        if(failures.length)
        {
            throw failures[0];
        }

        return verified;
    }

    /**
     * @description Determines whether a submitted type can be reproduced by local seeding.
     * @param {SeedMetadata | undefined} metadata Submitted revision metadata.
     * @returns {{ baseType?: string, modifiers?: string, reason?: string }} Supported type or fallback reason.
     */
    static seedType(metadata)
    {
        if(!metadata?.digest)
        {
            return { reason: 'submitted checksum is unavailable' };
        }

        const match = (/^(?<baseType>text|binary)(?:\+(?<modifiers>.+))?$/).exec(metadata.headType || '');
        if(!match)
        {
            return { reason: 'file type requires normal Perforce sync' };
        }

        const baseType = match.groups.baseType;
        const modifiers = match.groups.modifiers || '';
        const keywordExpansionModifier = 'k';
        if(modifiers.includes(keywordExpansionModifier))
        {
            return { reason: 'keyword expansion requires normal Perforce sync' };
        }

        const archiveTriggerModifier = 'X';
        if(modifiers.includes(archiveTriggerModifier))
        {
            return { reason: 'archive trigger requires normal Perforce sync' };
        }

        const seedableModifiersPattern = /^(?:[wxmClDF]|S\d*)*$/;
        if(!seedableModifiersPattern.test(modifiers))
        {
            return { reason: 'file type contains an unsupported modifier' };
        }

        if(modifiers.includes(PRESERVE_MODIFICATION_TIME_MODIFIER) && (!(/^\d+$/).test(String(metadata.headModTime)) || !Number.isSafeInteger(Number(metadata.headModTime))))
        {
            return { reason: 'preserved modification time is unavailable or invalid' };
        }

        return { baseType, modifiers };
    }

    /**
     * @description Applies submitted writable, executable and timestamp modifiers to a verified copy.
     * @param {string} destination Copied file.
     * @param {SeedMetadata} metadata Submitted revision metadata.
     * @param {string} modifiers Supported Perforce modifiers.
     * @returns {Promise<void>} Resolves after attributes are applied.
     */
    static async applySeedAttributes(destination, metadata, modifiers)
    {
        if(modifiers.includes(PRESERVE_MODIFICATION_TIME_MODIFIER))
        {
            const modified = Number(metadata.headModTime);
            await filesystem.utimes(destination, modified, modified);
        }

        const readOnlyFileMode = 0o444;
        let mode = readOnlyFileMode;
        const writableModifier = 'w';
        if(modifiers.includes(writableModifier))
        {
            mode |= OWNER_WRITE_BIT;
        }

        const executableModifier = 'x';
        if(modifiers.includes(executableModifier))
        {
            const allExecuteBits = 0o111;
            mode |= allExecuteBits;
        }

        await filesystem.chmod(destination, mode);
    }

    /**
     * @description Copies one exact matching revision, preserving all verification before have-list registration.
     * @param {{plan: FeatureWorkspaceSetup, scope: TransferScope, file: SeedCandidate, metadata?: SeedMetadata}} input Feature, scope, candidate and submitted metadata.
     * @returns {Promise<{ status: 'copied' | 'missing' | 'changed' | 'unsupported', reason?: string }>} Copied or the reason normal sync is required.
     */
    static async copySeedFile({ plan, scope, file, metadata })
    {
        const type = this.seedType(metadata);
        if(type.reason)
        {
            return { status: 'unsupported', reason: type.reason };
        }

        if(type.baseType === 'text' && ![ 'win', 'unix', 'local' ].includes(plan.lineEnd))
        {
            return { status: 'unsupported', reason: `line-ending setting "${plan.lineEnd}" requires normal Perforce sync` };
        }

        const relative = path.relative(scope.local, file.clientFile);
        const destination = this.contained(scope.local, relative);
        let sourceDirectory = scope.path;
        if(plan.seedDirectory)
        {
            sourceDirectory = path.resolve(plan.seedDirectory, path.relative(plan.sourceRoot, scope.path));
        }

        const source = this.contained(sourceDirectory, relative);
        const linkedSource = await this.findLinkBelow(sourceDirectory, source);
        if(linkedSource)
        {
            return { status: 'unsupported', reason: `linked path ${linkedSource} requires normal Perforce sync` };
        }

        const info = await ignoreMissingFile(filesystem.stat(source), undefined);
        if(!info?.isFile())
        {
            return { status: 'missing', reason: 'local source file is missing' };
        }

        const canonical = this.canonical(await filesystem.readFile(source), type.baseType);
        const perforceDigestAlgorithm = 'md5';
        const digest = createHash(perforceDigestAlgorithm)
            .update(canonical)
            .digest('hex');
        if(digest.toLowerCase() !== metadata.digest.toLowerCase())
        {
            return { status: 'changed', reason: 'local content differs from the submitted checksum' };
        }

        let bytes = canonical;
        const windowsLines = plan.lineEnd === 'win' || plan.lineEnd === 'local' && os.platform() === 'win32';
        if(type.baseType === 'text' && windowsLines)
        {
            bytes = Buffer.from(canonical.toString('latin1').replaceAll('\n', '\r\n'), 'latin1');
        }

        await this.assertNoLinkBelow(scope.local, destination);
        await filesystem.mkdir(path.dirname(destination), { recursive: true });
        const exclusiveCreateFlag = 'wx';
        await filesystem.writeFile(destination, bytes, { flag: exclusiveCreateFlag });
        const copied = this.canonical(await filesystem.readFile(destination), type.baseType);
        if(createHash(perforceDigestAlgorithm)
            .update(copied)
            .digest('hex') !== digest)
        {
            throw new Error(`Copy verification failed: ${destination}`);
        }

        await this.applySeedAttributes(destination, metadata, type.modifiers);
        return { status: 'copied' };
    }

    /**
     * @description Copies explicit source changes and reconciles them as pending feature work.
     * @param {FeatureWorkspaceSetup} plan Feature and original source mappings.
     * @param {{source: PerforceService, target: PerforceService}} connections Source and target transports.
     * @param {function(string): void} report Activity receiver.
     * @returns {Promise<void>} Source files and changelists remain untouched.
     */
    static async includeLocal(plan, connections, report)
    {
        const previewOnlyFlag = '-n';
        for(const scope of plan.scopes)
        {
            const recursiveSourceFiles = `${scope.path}/...`;
            const unresolved = await connections.source.runPerforceCommand([ 'resolve', previewOnlyFlag, recursiveSourceFiles ], { allowMissing: true });
            if(unresolved.length)
            {
                throw new Error('Resolve source files before including unsubmitted changes.');
            }

            const opened = await connections.source.runPerforceCommand([ 'opened', recursiveSourceFiles ], { allowMissing: true });
            const offline = await connections.source.runPerforceCommand([ 'reconcile', previewOnlyFlag, recursiveSourceFiles ], { allowMissing: true });
            const changes = new Map();
            for(const record of [ ...opened, ...offline ])
            {
                const specification = record.depotFile || record.clientFile;
                if(!specification)
                {
                    continue;
                }

                const [mapping] = await connections.source.runPerforceCommand([ 'where', specification ]);
                if(!mapping?.path)
                {
                    throw new Error(`Cannot map local change: ${specification}`);
                }

                changes.set(mapping.path, record);
            }

            for(const [ source, record ] of changes)
            {
                const relative = path.relative(scope.path, source);
                this.contained(scope.path, relative);
                const destination = this.contained(scope.local, relative);
                await this.assertNoLinkBelow(scope.path, source);
                await this.assertNoLinkBelow(scope.local, destination);
                const info = await ignoreMissingFile(filesystem.stat(source), undefined);
                if(!info || [ 'delete', 'move/delete' ].includes(record.action))
                {
                    await this.makeWritable(destination);
                    await filesystem.rm(destination, { force: true });
                }
                else
                {
                    if(!info.isFile())
                    {
                        throw new Error(`Local change is not an ordinary file: ${source}`);
                    }

                    const bytes = await filesystem.readFile(source);
                    await filesystem.mkdir(path.dirname(destination), { recursive: true });
                    await this.makeWritable(destination);
                    await filesystem.writeFile(destination, bytes);
                    await filesystem.chmod(destination, info.mode | OWNER_WRITE_BIT);
                    if(!bytes.equals(await filesystem.readFile(source)))
                    {
                        throw new Error(`Source changed while copying: ${source}`);
                    }
                }

                report(`Include pending ${record.action}: ${destination}`);
                await connections.target.runPerforceCommand([ 'reconcile', destination ], { allowMissing: true });
            }
        }
    }
}
