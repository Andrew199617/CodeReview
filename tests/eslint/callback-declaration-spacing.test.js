import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { ESLint, RuleTester } from 'eslint';
import * as rule from '#ESLINT/blank-line-after-multiline-callback.js';
import { sourceExample } from './source-example.js';

/** @description Runs declaration spacing cases with current module syntax. */
const tester = new RuleTester({ parserOptions: { ecmaVersion: 'latest', sourceType: 'module' } });

/** @description Callback initializer followed by the guard from the reported pattern. */
const declaration = sourceExample`
    const input = original.replace(/locked/u, () =>
    {
        const replacement = 'unlocked';

        return replacement;
    });
`;

/** @description Guard following the callback result. */
const guard = sourceExample`
    if(input === original)
    {
        throw new Error('Unchanged');
    }
`;

/**
 * @description Asserts exact padding after a complete declaration while preserving comments.
 * @param {string} statement Declaration containing the callback.
 * @returns {object} Invalid spacing case.
 */
function missingPadding(statement)
{
    return { code: `${statement}\n${guard}`, output: `${statement}\n\n${guard}`, errors: [{ messageId: 'spacing' }] };
}

tester.run('callback declaration spacing', rule, {
    valid: [
        declaration,
        `${declaration}\n\n${guard}`,
        `const input = original.replace(/locked/u, () => 'unlocked');\n${guard}`,
        `let input;\n${guard}`,
        `const input = () => {\n    ${declaration}\n};\n\n${guard}`,
        `export function execute() {\n    ${declaration}\n}\n${guard}`
    ],
    invalid: [
        missingPadding(declaration),
        missingPadding(declaration.replace('const input', 'let input')),
        missingPadding(declaration.replace('const input', 'var input')),
        missingPadding(`export ${declaration}`),
        missingPadding(declaration.replace('const input', 'const unused = 1, input')),
        missingPadding(declaration.replace('original.replace', 'await original.replace')),
        missingPadding(declaration.replace('original.replace', 'original?.replace')),
        missingPadding(`${declaration} // trailing`),
        {
            code: `${declaration}\n// guard explanation\n${guard}`,
            output: `${declaration}\n\n// guard explanation\n${guard}`,
            errors: [{ messageId: 'spacing' }]
        },
        {
            code: `function execute() {\n${declaration}\n${guard}\n}`,
            output: `function execute() {\n${declaration}\n\n${guard}\n}`,
            errors: [{ messageId: 'spacing' }]
        }
    ]
});

test('full configuration pads callback initializers before guards and converges', async () =>
{
    const eslint = new ESLint({
        useEslintrc: false,
        overrideConfigFile: fileURLToPath(new URL('../../.vscode/.eslintrc.json', import.meta.url)),
        rulePaths: [fileURLToPath(new URL('../../.vscode/eslint-rules', import.meta.url))],
        overrideConfig: { parser: 'espree', parserOptions: { ecmaVersion: 'latest' } },
        fix: true
    });

    const prefix = "/** @description Original setting. */\r\nconst original = 'locked';\r\n\r\n/** @description Updated setting. */\r\n";
    const input = `${prefix}${declaration}\n${guard}\n`.replace(/\r?\n/gu, '\r\n');
    const expected = `${prefix}${declaration}\n\n${guard}\n`.replace(/\r?\n/gu, '\r\n');
    const [result] = await eslint.lintText(input, { filePath: 'src/callback-declaration-example.js' });
    assert.equal(result.output, expected);
    assert.deepEqual(result.messages, []);
    const [secondPass] = await eslint.lintText(result.output, { filePath: 'src/callback-declaration-example.js' });
    assert.equal(secondPass.output, undefined);
    assert.deepEqual(secondPass.messages, []);
});
