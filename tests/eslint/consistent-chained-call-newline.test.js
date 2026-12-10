import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { ESLint, RuleTester } from 'eslint';
import * as rule from '#ESLINT/consistent-chained-call-newline.js';

/** @description Tests fluent chains with current JavaScript syntax. */
const tester = new RuleTester({ parserOptions: { ecmaVersion: 'latest' } });

/**
 * @description Describes missing chain breaks and their exact autofix.
 * @param {string} code Original source.
 * @param {string} output Expected source.
 * @param {number} [count] Number of missing line breaks.
 * @returns {object} RuleTester case.
 */
function invalid(code, output, count = 1)
{
    return { code, output, errors: Array.from({ length: count }, () => ({ messageId: 'expected' })) };
}

tester.run('consistent-chained-call-newline', rule, {
    valid: [
        "program.name('feature').description('Features').option('--storage');",
        "program.name('feature')\n    .description('Features')\n    .option('--storage');",
        'service.run();',
        'outer(inner.first().second())\n    .finish();',
        'service.run(\n    value\n);',
        'service.first()\n    .second();\nother.first().second();'
    ],
    invalid: [
        invalid("program.name('feature').description('Features')\n    .option('--storage');", "program.name('feature')\n    .description('Features')\n    .option('--storage');"),
        invalid('service.first()\n    .second().third();', 'service.first()\n    .second()\n    .third();'),
        invalid('service.first().second().third()\n    .last();', 'service.first()\n    .second()\n    .third()\n    .last();', 2),
        invalid('service.first() /* keep */ .second()\n    .last();', 'service.first() /* keep */\n    .second()\n    .last();'),
        invalid('service.first().second() // keep\n    .last();', 'service.first()\n    .second() // keep\n    .last();'),
        invalid('service?.first()?.second()\n    .last();', 'service?.first()\n    ?.second()\n    .last();'),
        invalid("service.first()['second']()\n    .last();", "service.first()\n    ['second']()\n    .last();"),
        invalid('(service.first()).second()\n    .last();', '(service.first())\n    .second()\n    .last();'),
        invalid('service.first(\n    value\n).second();', 'service.first(\n    value\n)\n    .second();'),
        invalid('    service.first().second()\r\n        .last();', '    service.first()\r\n        .second()\r\n        .last();')
    ]
});

test('full configuration preserves inline chains and fixes mixed chains consistently', async () =>
{
    const eslint = new ESLint({
        useEslintrc: false,
        overrideConfigFile: fileURLToPath(new URL('../../.vscode/.eslintrc.json', import.meta.url)),
        rulePaths: [fileURLToPath(new URL('../../.vscode/eslint-rules', import.meta.url))],
        overrideConfig: { parser: 'espree', parserOptions: { ecmaVersion: 'latest' }, globals: { program: 'readonly' } },
        fix: true
    });
    const inline = "program.name('feature').description('Features').option('--storage');\r\n";
    const [compact] = await eslint.lintText(inline, { filePath: 'src/chain-example.js' });
    assert.equal(compact.output, undefined);
    assert.deepEqual(compact.messages, []);
    const input = inline.replace('.option', '\r\n    .option');
    const expected = input.replace('.description', '\r\n    .description');
    const [expanded] = await eslint.lintText(input, { filePath: 'src/chain-example.js' });
    assert.equal(expanded.output, expected);
    assert.deepEqual(expanded.messages, []);
    const [secondPass] = await eslint.lintText(expected, { filePath: 'src/chain-example.js' });
    assert.equal(secondPass.output, undefined);
});
