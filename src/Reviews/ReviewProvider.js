import { highlightPatch } from './HighlightPatch.js';
import { execa } from 'execa';
import { structuredPatch } from 'diff';
import { SwarmService } from '#SRC/Shared/SwarmService.js';

/** @import { PerforceService } from '#SRC/Shared/PerforceService.js' */
/** @typedef {{ path: string, action: string, binary?: boolean, base?: string, target?: string }} ReviewFile */
/** @typedef {{title: string, author: string, version: string, files: ReviewFile[]}} Change */
/** @typedef {{open: (ref: string) => Promise<Change>, contents: (file: ReviewFile) => Promise<string[]>}} ReviewProvider */

/** @description Maximum rendered patch size. */
const maxLines = 8000;

/** @description Diff time budget in milliseconds. */
const diffTimeout = 2000;

/**
 * @description Builds context hunks for the selected file of a pinned change.
 * @param {ReviewProvider} provider Repository adapter.
 * @param {Change} change Reviewed version.
 * @param {number} index File selected from the trusted manifest.
 * @returns {Promise<object>} Compact patch or a reason the file cannot be displayed.
 */
export async function filePatch(provider, change, index)
{
    const file = change.files[index];
    if(!file)
    {
        throw new Error('File not in this change.');
    }

    if(file.binary)
    {
        return { notice: 'Binary file' };
    }

    const [ before, after ] = await provider.contents(file);
    if(before.includes('\0') || after.includes('\0'))
    {
        return { notice: 'Binary file' };
    }

    const options = { context: 5, timeout: diffTimeout };
    const patch = structuredPatch(file.path, file.path, before, after, '', '', options);
    if(!patch || patch.hunks.reduce((count, hunk) => count + hunk.lines.length, 0) > maxLines)
    {
        return { notice: 'Diff too large to display.' };
    }

    await highlightPatch(file.path, patch.hunks, { before, after });
    return { hunks: patch.hunks };
}

/**
 * @description Creates a queue and file reader for one trusted Perforce connection.
 * @param {PerforceService} perforce Connection and credential provider.
 * @param {string} base Swarm server.
 * @param {string} [project] Swarm project slug.
 * @returns {ReviewProvider & {list: Function}} Swarm adapter.
 */
export function swarmProvider(perforce, base, project)
{
    const swarm = new SwarmService(perforce);

    /**
     * @description Lists reviews waiting on reviewers in descending ID order.
     * @param {number} [after] Last review on the previous page.
     * @returns {Promise<object>} Queue page with continuation.
     */
    async function list(after)
    {
        const page = await swarm.readReviews(base, { project, after });
        const reviews = page.reviews.map(review => ({
            id: review.id,
            title: review.description.trim(),
            author: review.author,
            projects: Object.keys(review.projects || {}),
            updated: review.updated
        }));

        return { reviews, total: page.totalCount, next: page.lastSeen };
    }

    /**
     * @description Pins the latest archived shelf for this review.
     * @param {string} ref Numeric review ID.
     * @returns {Promise<Change>} File manifest.
     */
    async function open(ref)
    {
        const id = Number(ref);
        if(!Number.isSafeInteger(id) || id <= 0)
        {
            throw new Error('Invalid review number.');
        }

        const { review } = await swarm.readReviews(base, { id });
        if(project && !Object.hasOwn(review.projects || {}, project))
        {
            throw new Error('Review outside this project.');
        }

        const shelf = Number(review.versions.at(-1)?.archiveChange || id);
        const [record] = await perforce.runPerforceCommand([ 'describe', '-S', '-s', String(shelf) ]);
        const files = [];
        for(let i = 0; record[`depotFile${i}`]; i++)
        {
            const path = record[`depotFile${i}`];
            const action = record[`action${i}`];
            const revision = Number(record[`rev${i}`]);
            const file = { path, action, binary: (/binary|resource|apple/).test(record[`type${i}`]) };
            if(revision && ![ 'add', 'branch', 'move/add' ].includes(action))
            {
                file.base = `${path}#${revision}`;
            }

            if(!action.includes('delete'))
            {
                file.target = `${path}@=${shelf}`;
            }

            files.push(file);
        }

        return { title: review.description.trim(), author: review.author, version: String(shelf), files };
    }

    /**
     * @description Reads both sides of a shelf, allowing added and deleted files.
     * @param {ReviewFile} file Manifest entry.
     * @returns {Promise<string[]>} Before and after.
     */
    async function contents(file)
    {
        const before = file.base ? perforce.reviewText(file.base) : '';
        const after = file.target ? perforce.reviewText(file.target) : '';
        return await Promise.all([ before, after ]);
    }

    return { list, open, contents };
}

/**
 * @description Resolves local Git refs without changing the working tree.
 * @param {string} cwd Trusted repository root.
 * @param {string} [baseBranch] Project integration branch.
 * @returns {ReviewProvider} Git adapter.
 */
export function gitProvider(cwd, baseBranch)
{
    /**
     * @description Reads Git plumbing output without shell expansion.
     * @param {string[]} args Git arguments.
     * @param {boolean} [raw] Preserve final newline.
     * @returns {Promise<string>} Command output.
     */
    async function git(args, raw = false)
    {
        const maxBuffer = 4194304;
        const timeout = 15000;
        const result = await execa('git', args, { cwd, stripFinalNewline: !raw, maxBuffer, timeout });
        return result.stdout;
    }

    /**
     * @description Compares a commit to its first parent or a branch to its merge base.
     * @param {string} ref Hash or branch.
     * @returns {Promise<Change>} Immutable commit manifest.
     */
    async function open(ref)
    {
        const hash = (/^[a-f0-9]{7,64}$/i).test(ref);
        if(!hash)
        {
            await git([ 'check-ref-format', `refs/heads/${ref}` ]);
        }

        const name = hash ? ref : `refs/heads/${ref}`;
        const version = await git([ 'rev-parse', '--verify', '--end-of-options', `${name}^{commit}` ]);
        const [ author, title, parents ] = (await git([ 'show', '-s', '--format=%an%x00%s%x00%P', version ])).split('\0');
        let base = parents.split(' ')[0];
        if(!hash)
        {
            const branch = baseBranch || 'origin/HEAD';
            const ancestor = await git([ 'merge-base', branch, version ]);
            if(ancestor !== version)
            {
                base = ancestor;
            }
        }

        const args = [ 'diff-tree', '--root', '-r', '--no-commit-id', '--no-renames', '-z', '--name-status' ];
        if(base)
        {
            args.push(base);
        }

        const entries = (await git([ ...args, version ])).split('\0');
        const files = [];
        const pairLength = 2;
        for(let i = 0; i + 1 < entries.length; i += pairLength)
        {
            const status = entries[i];
            const path = entries[i + 1];
            const file = { path, action: 'edit' };
            if(status === 'A')
            {
                file.action = 'add';
            }
            else
            {
                file.base = `${base}:${path}`;
            }

            if(status === 'D')
            {
                file.action = 'delete';
            }
            else
            {
                file.target = `${version}:${path}`;
            }

            files.push(file);
        }

        return { version, title, author, files };
    }

    /**
     * @description Reads tracked blobs only.
     * @param {ReviewFile} file Manifest entry.
     * @returns {Promise<string[]>} Before and after.
     */
    async function contents(file)
    {
        const before = file.base ? git([ 'cat-file', 'blob', file.base ], true) : '';
        const after = file.target ? git([ 'cat-file', 'blob', file.target ], true) : '';
        return await Promise.all([ before, after ]);
    }

    return { open, contents };
}
