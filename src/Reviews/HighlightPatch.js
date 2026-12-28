import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import textmate from 'vscode-textmate';
import onig from 'vscode-oniguruma';
import darkPlus from '@shikijs/themes/dark-plus';

/** @import { IGrammar } from 'vscode-textmate' */
/** @typedef {[number, string, number]} Token */

// Allow only bundled grammars when resolving file extensions.
const languages = new Map([
    [ 'c', 'c' ],
    [ 'h', 'cpp' ],
    [ 'cpp', 'cpp' ],
    [ 'hpp', 'cpp' ],
    [ 'cc', 'cpp' ],
    [ 'cxx', 'cpp' ],
    [ 'inl', 'cpp' ],
    [ 'cs', 'csharp' ],
    [ 'js', 'javascript' ],
    [ 'mjs', 'javascript' ],
    [ 'cjs', 'javascript' ],
    [ 'jsx', 'jsx' ],
    [ 'ts', 'typescript' ],
    [ 'tsx', 'tsx' ],
    [ 'py', 'python' ],
    [ 'json', 'json' ],
    [ 'xml', 'xml' ],
    [ 'css', 'css' ],
    [ 'html', 'html' ],
    [ 'go', 'go' ],
    [ 'rs', 'rust' ],
    [ 'java', 'java' ],
    [ 'sh', 'shellscript' ],
    [ 'ps1', 'powershell' ],
    [ 'swift', 'swift' ],
    [ 'kt', 'kotlin' ],
    [ 'yaml', 'yaml' ],
    [ 'yml', 'yaml' ],
    [ 'md', 'markdown' ],
    [ 'sql', 'sql' ]
]);

// VS Code encodedTokenAttributes.ts, foreground and font style fields.
const colorOffset = 15;

// Nine bits for the foreground index.
const colorMask = 511;

// First bit of the font style.
const styleOffset = 11;

// Four font style flags.
const styleMask = 15;

// Keep the response bounded on generated files.
const maxTokens = 30000;

// Skip excessively long lines.
const maxLength = 10000;

// Maximum tokenization time per line in milliseconds.
const lineBudget = 1000;

// Prime the grammar near each hunk without scanning thousands of unrelated lines.
const contextLines = 256;

// Maximum scan time per revision in milliseconds.
const revisionBudget = 2500;

/**
 * @description Load VS Code's tokenizer with the Dark Modern base rules and editor overrides.
 * @param {string} language Trusted grammar identifier.
 * @returns {Promise<object>} Grammar and token color table.
 */
async function tokenizer(language)
{
    const { default: grammars } = await import(`@shikijs/langs/${language}`);
    const wasm = fileURLToPath(import.meta.resolve('vscode-oniguruma/release/onig.wasm'));
    await onig.loadWASM(await readFile(wasm));
    const overrides = JSON.parse(await readFile(new URL('./tokenColors.json', import.meta.url), 'utf8'));
    const settings = [ { settings: { foreground: '#CCCCCC', background: '#1F1F1F' } },
        ...darkPlus.tokenColors,
        ...overrides ];
    const options = {
        theme: { settings },
        onigLib: Promise.resolve(onig),
        loadGrammar: scope => Promise.resolve(grammars.find(entry => entry.scopeName === scope) ?? null)
    };

    const registry = new textmate.Registry(options);
    const grammar = await registry.loadGrammar(grammars.at(-1).scopeName);
    return { grammar, colors: registry.getColorMap() };
}

/**
 * @description Prime multiline state before each hunk and retain only the requested lines.
 * @param {{grammar: IGrammar, colors: string[]}} engine TextMate tokenizer.
 * @param {string} source File revision.
 * @param {Map<number, Token[]>} wanted One-based lines to fill.
 * @returns {void}
 */
function scan(engine, source, wanted)
{
    if(!wanted.size)
    {
        return;
    }

    const numbers = Array.from(wanted.keys()).sort((left, right) => left - right);
    const end = numbers.at(-1);
    const deadline = performance.now() + revisionBudget;
    const lines = source.split(/\r?\n/, end);
    let stack = textmate.INITIAL;
    let count = 0;
    let next = 0;
    for(let i = 0; i < lines.length; i++)
    {
        const start = numbers[next] - 1 - contextLines;
        if(i < start)
        {
            i = start;
            stack = textmate.INITIAL;
        }

        const line = lines[i];
        if(line.length > maxLength || performance.now() > deadline)
        {
            return;
        }

        const result = engine.grammar.tokenizeLine2(line, stack, lineBudget);
        if(result.stoppedEarly)
        {
            return;
        }

        stack = result.ruleStack;
        const output = wanted.get(i + 1);
        if(!output)
        {
            continue;
        }

        next++;
        const { tokens } = result;
        count += tokens.length / 2;
        if(count > maxTokens)
        {
            return;
        }

        for(let offset = 0; offset < tokens.length; offset += 2)
        {
            const metadata = tokens[offset + 1];
            const color = engine.colors[metadata >>> colorOffset & colorMask];
            output.push([ tokens[offset], color, metadata >>> styleOffset & styleMask ]);
        }
    }
}

/**
 * @description Add optional syntax spans to patch lines without changing the underlying diff.
 * @param {string} path File path from the provider.
 * @param {object[]} hunks Unified hunks.
 * @param {{before: string, after: string}} revisions Original and modified contents.
 * @returns {Promise<void>}
 */
export async function highlightPatch(path, hunks, revisions)
{
    const extension = extname(path).slice(1).toLowerCase();
    if(!languages.has(extension) || !hunks.length)
    {
        return;
    }

    try
    {
        const engine = await tokenizer(languages.get(extension));
        const original = new Map();
        const modified = new Map();
        for(const hunk of hunks)
        {
            let left = hunk.oldStart;
            let right = hunk.newStart;
            hunk.tokens = [];
            for(const line of hunk.lines)
            {
                const spans = [];
                hunk.tokens.push(spans);
                if(line.startsWith('-'))
                {
                    original.set(left++, spans);
                }
                else if(line.startsWith('+'))
                {
                    modified.set(right++, spans);
                }
                else if(line.startsWith(' '))
                {
                    left++;
                    modified.set(right++, spans);
                }
            }
        }

        scan(engine, revisions.before, original);
        scan(engine, revisions.after, modified);
    }
    catch
    {
        // A missing grammar or unavailable WASM must never block a review.
        for(const hunk of hunks)
        {
            delete hunk.tokens;
        }
    }
}
