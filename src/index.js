#!/usr/bin/env node
import { Command } from 'commander';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AIReviewer } from '#SRC/CodeReview/AIReviewer.js';
import { CodeReviewRunner, DEFAULT_REVIEW_CONCURRENCY } from '#SRC/CodeReview/CodeReviewRunner.js';
import { PerforceService } from '#SRC/Shared/PerforceService.js';

/** @description Absolute path of the command-line entry module. */
const __filename = fileURLToPath(import.meta.url);

/** @description Directory containing the command-line entry module. */
const __dirname = path.dirname(__filename);

async function main()
{
    const program = new Command();
    program
        .requiredOption('--cl <number>', 'Perforce changelist number')
        .requiredOption('--instructions <file>', 'Path to a text file with review instructions')
        .option('--out <dir>', 'Output directory for the review results', path.join(__dirname, '..', 'reviews'))
        .option('--model <name>', 'OpenAI model to use, default from env OPENAI_MODEL or gpt-5.0-mini-2025')
        .option('--summary', 'Also create a high-level summary across files', true)
        .option('--shelved', 'Review a shelved changelist (adds -S to p4 describe)', false)
        .option('--dry-run', 'Only list files and show small diff previews; do not call GPT', false)
        .option('--concurrency <n>', 'Number of files to process in parallel', value => parseInt(value, 10), DEFAULT_REVIEW_CONCURRENCY);

    program.parse(process.argv);
    const opts = program.opts();

    const nCl = parseInt(opts.cl);
    if(!Number.isFinite(nCl))
    {
        throw new Error('Invalid --cl');
    }

    if(!opts.dryRun && !process.env.OPENAI_API_KEY)
    {
        throw new Error('Missing OPENAI_API_KEY. Set it in environment or .env file.');
    }

    const strModel = opts.model || process.env.OPENAI_MODEL || 'gpt-5.0-mini-2025';
    const perforce = new PerforceService();
    const reviewer = new AIReviewer(process.env.OPENAI_API_KEY, process.env.OPENAI_BASE_URL || undefined, strModel);
    const runner = new CodeReviewRunner(perforce, reviewer);

    // Dry-run shortcut: reuse runner’s extract and perforce calls
    if(opts.dryRun)
    {
        const strDescribe = await perforce.getDescribeOutput(nCl, !!opts.shelved);
        const arrFiles = runner.parseDepotFilesFromDescribe(strDescribe);
        console.log(`Changelist ${nCl} files:`);
        const maxPreviewLines = 40;
        for(const strDepotFile of arrFiles)
        {
            const strDiff = runner.extractUnifiedDiffForFile(strDescribe, strDepotFile);
            const strPreview = strDiff.split(/\r?\n/)
                .slice(0, maxPreviewLines)
                .join('\n');
            console.log(`- ${strDepotFile}`);
            console.log(strPreview);
            console.log('---');
        }

        console.log('Dry run complete.');
        return;
    }

    const strOutDir = path.join(path.resolve(opts.out), `CL_${nCl}`);
    const res = await runner.run({
        cl: nCl,
        instructionsFile: opts.instructions,
        outDir: strOutDir,
        shelved: !!opts.shelved,
        summary: !!opts.summary,
        concurrency: opts.concurrency
    });

    console.log(`Done. Output: ${strOutDir}. Files reviewed: ${res.nFiles}`);
}

await main();
