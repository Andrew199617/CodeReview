import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { ESLint, RuleTester } from 'eslint';
import * as rule from '#ESLINT/no-inline-type-import.js';
import { sourceExample } from './source-example.js';

/** @description Checks JSDoc imports independently of JavaScript runtime imports. */
const tester = new RuleTester({ parserOptions: { ecmaVersion: 'latest', sourceType: 'module' } });

tester.run('no-inline-type-import', rule, {
    valid: [
        "/** @import { FeatureWorkspaceSetup } from './workspace.js' */",
        "/** @import * as Workspace from './workspace.js' */",
        '/** @param {FeatureWorkspaceSetup} plan Reviewed workspace. */',
        '/** @typedef {{name: string, root: string}} Workspace */',
        "const plugin = await import('./plugin.js');",
        "import { FeatureWorkspaceService } from './workspace.js';",
        "/** @description Loads a plugin using import('./plugin.js'). */",
        "/** @param {string} name Passed to import('./plugin.js'). */",
        "/** @example await import('./plugin.js'); */",
        "/* @type {import('./workspace.js').Workspace} */",
        "// @type {import('./workspace.js').Workspace}",
        "const example = \"/** @type {import('./workspace.js').Workspace} */\";",
        '/** @type {{label: "import(\'./module.js\')", root: string}} */',
        '/** @type {{label: "}", nested: {root: string}}} */'
    ],
    invalid: [
        {
            code: "/** @param {import('./workspace.js').Workspace} plan Reviewed workspace. */",
            errors: [{ messageId: 'inline', line: 1, column: 13, endColumn: 19 }]
        },
        {
            code: '/** @returns {Promise<import("node:fs/promises").FileHandle>} Acquired lock. */',
            errors: [{ messageId: 'inline' }]
        },
        {
            code: "/** @typedef {import('./workspace.js').Workspace} Workspace */",
            errors: [{ messageId: 'inline' }]
        },
        {
            code: "/** @property {Array<import('./workspace.js').Workspace>} plans Saved workspaces. */",
            errors: [{ messageId: 'inline' }]
        },
        {
            code: "/** @type {{name: string, nested: {plan: import('./workspace.js').Workspace}}} */",
            errors: [{ messageId: 'inline' }]
        },
        {
            code: "/** @type {typeof import('./workspace.js')} */",
            errors: [{ messageId: 'inline' }]
        },
        {
            code: "/** @type {import('./first.js').First | import('./second.js').Second} */",
            errors: [ { messageId: 'inline' }, { messageId: 'inline' } ]
        },
        {
            code: '/** @type {{label: "}", plan: import("./workspace.js").Workspace}} */',
            errors: [{ messageId: 'inline' }]
        },
        {
            code: "/** @template {import('./workspace.js').Workspace} WorkspaceType */",
            errors: [{ messageId: 'inline' }]
        },
        {
            code: sourceExample`
                /**
                 * @param {import('./input.js').Input} input Incoming value.
                 * @returns {import('./result.js').Result} Converted value.
                 */
            `,
            errors: [ { messageId: 'inline', line: 2 }, { messageId: 'inline', line: 3 } ]
        },
        {
            code: sourceExample`
                /**
                 * @param {{
                 *   plan: import(
                 *     './workspace.js'
                 *   ).Workspace
                 * }} input Reviewed workspace.
                 */
            `.replaceAll('\n', '\r\n'),
            errors: [{ messageId: 'inline', line: 3, column: 12, endColumn: 18 }]
        }
    ]
});

test('full configuration blocks inline type imports and accepts top-level JSDoc imports', async () =>
{
    const eslint = new ESLint({
        useEslintrc: false,
        overrideConfigFile: fileURLToPath(new URL('../../.vscode/.eslintrc.json', import.meta.url)),
        rulePaths: [fileURLToPath(new URL('../../.vscode/eslint-rules', import.meta.url))],
        overrideConfig: { parser: 'espree', parserOptions: { ecmaVersion: 'latest' } }
    });
    const inline = "/** @typedef {import('./workspace.js').Workspace} Workspace */\r\n";
    const [rejected] = await eslint.lintText(inline, { filePath: 'src/type-import-example.js' });
    assert.equal(rejected.errorCount, 1);
    assert.equal(rejected.messages[0].ruleId, 'no-inline-type-import');
    assert.equal(rejected.messages[0].fix, undefined);

    const declaration = "/** @import { Workspace } from './workspace.js' */\r\n";
    const [accepted] = await eslint.lintText(declaration, { filePath: 'src/type-import-example.js' });
    assert.deepEqual(accepted.messages, []);
});
