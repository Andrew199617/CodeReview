import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { ESLint, RuleTester } from 'eslint';
import * as rule from '#ESLINT/top-level-statements-last.js';

/** @description Checks module setup ordering independently of formatting rules. */
const tester = new RuleTester({ parserOptions: { ecmaVersion: 'latest', sourceType: 'module' } });

tester.run('top-level-statements-last', rule, {
    valid: [
        'function helper() {} setup();',
        'class Worker {} setup();',
        'const helper = () => {}; setup();',
        'const helper = function() {}; setup();',
        'const Worker = class {}; setup();',
        'const program = new Command(); function helper() {} program.name("cli");',
        'export const settings = readSettings(); export function helper() {} setup();',
        'import "./polyfill.js"; export * from "./helpers.js"; function helper() {} setup();',
        '"use strict"; function helper() {} setup();',
        '; function helper() {} setup();',
        'function outer() { setup(); function inner() {} } outer();',
        'setup(); register(() => {});',
        'setup(); const result = readSettings();',
        'export { helper }; function helper() {} setup();',
        'export default function() {} setup();'
    ],
    invalid: [
        { code: 'setup(); function helper() {}', errors: [{ messageId: 'misplaced', column: 1 }], output: null },
        { code: 'setup(); class Worker {}', errors: [{ messageId: 'misplaced' }] },
        { code: 'setup(); const helper = () => {};', errors: [{ messageId: 'misplaced' }] },
        { code: 'setup(); const helper = function() {};', errors: [{ messageId: 'misplaced' }] },
        { code: 'setup(); const Worker = class {};', errors: [{ messageId: 'misplaced' }] },
        { code: 'setup(); export function helper() {}', errors: [{ messageId: 'misplaced' }] },
        { code: 'setup(); export default class {}', errors: [{ messageId: 'misplaced' }] },
        { code: 'setup(); export const helper = () => {};', errors: [{ messageId: 'misplaced' }] },
        { code: 'await setup(); function helper() {}', errors: [{ messageId: 'misplaced' }] },
        { code: 'if (enabled) setup(); function helper() {}', errors: [{ messageId: 'misplaced' }] },
        { code: 'try { setup(); } catch(error) {} function helper() {}', errors: [{ messageId: 'misplaced' }] },
        { code: 'export default setup(); function helper() {}', errors: [{ messageId: 'misplaced' }] },
        {
            code: 'program.name("cli").option("--storage"); function helper() {} program.command("list"); function handler() {} run();',
            errors: [ { messageId: 'misplaced' }, { messageId: 'misplaced' } ]
        }
    ]
});

test('full configuration enforces ordering only in CLI entry files without automatic reordering', async () =>
{
    const eslint = new ESLint({
        useEslintrc: false,
        overrideConfigFile: fileURLToPath(new URL('../../.vscode/.eslintrc.json', import.meta.url)),
        rulePaths: [fileURLToPath(new URL('../../.vscode/eslint-rules', import.meta.url))],
        overrideConfig: { parser: 'espree', parserOptions: { ecmaVersion: 'latest' } }
    });
    const source = 'setup();\r\nfunction helper() {}\r\n';
    for(const filePath of [ 'src/index.js', 'src/Features/feature-cli.js' ])
    {
        const [result] = await eslint.lintText(source, { filePath });
        const diagnostics = result.messages.filter(message => message.ruleId === 'top-level-statements-last');
        assert.equal(diagnostics.length, 1, filePath);
        assert.equal(diagnostics[0].severity, 2);
        assert.equal(diagnostics[0].fix, undefined);
    }

    for(const filePath of [ 'src/extension.js', 'src/Features/FeatureTasks.js', 'tests/feature-form.test.js', 'tests/feature-lifecycle.test.js', 'tests/feature-progress.test.js' ])
    {
        const [result] = await eslint.lintText(source, { filePath });
        const diagnostics = result.messages.filter(message => message.ruleId === 'top-level-statements-last');
        assert.deepEqual(diagnostics, [], filePath);
    }
});
