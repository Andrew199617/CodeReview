import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { ESLint, RuleTester } from 'eslint';
import * as rule from '#ESLINT/single-line-logical-expression.js';

/** @description Exercises boolean chains with modern syntax. */
const tester = new RuleTester({ parserOptions: { ecmaVersion: 'latest' } });

/** @description Narrow limit for boundary and string-exemption cases. */
const maxLength = 40;

/** @description Compound ternary used to verify the configurable boundary. */
const compoundTernary = 'first || second ? primary : fallback';

/** @description Default compound ternary limit. */
const defaultTernaryLimit = 120;

/** @description Original image guard with one condition on each line. */
const imageCondition = [
    "if(typeof image?.name !== 'string'",
    '    || image.name.length > 255',
    "    || typeof image.data !== 'string'",
    '    || image.data.length > MAX_IMAGE_BYTES * BASE64_SIZE_ALLOWANCE)',
    '{',
    '    window.rejectImage();',
    '}',
    ''
].join('\r\n');

/** @description Checks formatting against the actual project rules. */
const eslint = new ESLint({
    useEslintrc: false,
    overrideConfigFile: fileURLToPath(new URL('../../.vscode/.eslintrc.json', import.meta.url)),
    rulePaths: [fileURLToPath(new URL('../../.vscode/eslint-rules', import.meta.url))],
    overrideConfig: {
        parser: 'espree',
        parserOptions: { ecmaVersion: 'latest' },
        globals: { image: 'readonly', MAX_IMAGE_BYTES: 'readonly', BASE64_SIZE_ALLOWANCE: 'readonly' }
    },
    fix: true
});

/** @description Absolute source path keeps full-configuration checks independent of the working directory. */
const sourcePath = fileURLToPath(new URL('../../src/format-example.js', import.meta.url));

/**
 * @description Requires a diagnostic without any automatic rewrite of the expression.
 * @param {string} code Original source.
 * @param {string} [messageId] Expected diagnostic.
 * @param {object[]} [options] Rule options.
 * @returns {object} Invalid RuleTester case.
 */
function invalid(code, messageId = 'simplify', options = [])
{
    return { code, options, errors: [{ messageId }], output: null };
}

tester.run('single-line-logical-expression', rule, {
    valid: [
        'true || true ? null : 0;',
        'first && second ? primary : fallback;',
        '!(first || second) ? primary : fallback;',
        'first || second\n    ? primary\n    : fallback;',
        { code: compoundTernary, options: [{ maxTernaryLength: compoundTernary.length }] },
        'true ? null : 0;',
        "function describe(profile, names) { return { current: typeof profile?.name === 'string' ? profile.name : '', names }; }",
        `const label = name.length > SUMMARY_LIMIT ? \`\${name.slice(0, SUMMARY_LIMIT)}…\` : name;`,
        'const ready = first || second; ready ? null : 0;',
        'const ready = enabled && exists && !deleted;',
        'const ready = enabled && (exists || cached);',
        'const result = ready\n    ? run()\n    : [];',
        imageCondition,
        'first\n    && second;',
        'first\n    || second\n    || third;',
        'first &&\n    second;',
        'first ||\r\n    second;',
        'first &&\n    second &&\n    third;',
        'first\n    || second\n    && third;',
        'first\n    && second\n    || third;',
        'first\n    && (second || third);',
        '(first && second)\n    || third;',
        'first\n    && (second\n        || third);',
        'first\n    && (\n        second\n        || third\n    );',
        '((first))\n    && ((second));',
        'first\n    && !(second || third);',
        'first\n    && run(\n        second\n    );',
        'first /* retain */\n    && second;',
        'first // retain the guard\n    && second;',
        'first\n    /* retain the explanation */\n    || second;',
        'first\n    && /* keep\n        this comment */ second;',
        'first\n    && (/* retain */ second || third);',
        'guarded?.ready\n    && guarded.run();',
        'const result = value ??\n    fallback;',
        'const result = first ?? second\n    ?? third;',
        'first\n    && (second ?? third);',
        { code: `${' '.repeat(maxLength - 'first && second;'.length + 1)}first && second;`, options: [{ maxLength }] },
        { code: `${'a'.repeat(maxLength)}\n    && second;`, options: [{ maxLength }] },
        { code: `first\n    && ${'b'.repeat(maxLength - '    && '.length)}\n    && third;`, options: [{ maxLength }] },
        { code: `first\n    && ${'c'.repeat(maxLength - '    && '.length)};`, options: [{ maxLength }] }
    ],
    invalid: [
        invalid(compoundTernary, 'compoundCondition', [{ maxTernaryLength: compoundTernary.length - 1 }]),
        invalid(`first || second ? '${'x'.repeat(defaultTernaryLimit)}' : fallback;`, 'compoundCondition'),
        invalid('first && second ? primary : fallback;', 'compoundCondition', [{ maxTernaryLength: 1 }]),
        invalid('!(first || second) ? primary : fallback;', 'compoundCondition', [{ maxTernaryLength: 1 }]),
        invalid('first || second\n    ? primary\n    : fallback;', 'compoundCondition', [{ maxTernaryLength: 1 }]),
        invalid('first\n    || second ? primary : fallback;', 'compoundCondition', [{ maxTernaryLength: 1 }]),
        invalid('first && second\n    && third;'),
        invalid('first\n    || second || third;'),
        invalid('first && second\n    || third;'),
        invalid('first\n    || second && third;'),
        invalid('first && (second ||\n    third);'),
        invalid('first\n    && (second || third\n        || fourth);'),
        invalid('((first)) && ((second))\n    && third;'),
        invalid('first && run(\n    second\n);'),
        invalid('first /* retain */ && second\n    && third;'),
        invalid('first && second // retain\n    || third;'),
        invalid('first\n    || (second ??\n        third) || fourth;'),
        invalid(`${' '.repeat(maxLength - 'first && second;'.length + 2)}first && second;`, 'simplify', [{ maxLength }]),
        invalid("enabled && includes('a sufficiently long string value');", 'simplify', [{ maxLength }]),
        invalid('enabled && includes(`a sufficiently long template value`);', 'simplify', [{ maxLength }]),
        invalid(`${'a'.repeat(maxLength + 1)}\n    && second;`, 'simplify', [{ maxLength }]),
        invalid(`first\n    && ${'b'.repeat(maxLength - '    && '.length + 1)}\n    && third;`, 'simplify', [{ maxLength }]),
        invalid(`first\n    && ${'c'.repeat(maxLength - '    && '.length + 1)};`, 'simplify', [{ maxLength }])
    ]
});

test('full configuration preserves short ternaries and rejects long compound conditions', async () =>
{
    const original = '/** @description Selected value. */\r\nexport const selected = window.ready ? window.primary : window.secondary;\r\n';
    const expected = '/** @description Selected value. */\r\nexport const selected = window.ready\r\n    ? window.primary\r\n    : window.secondary;\r\n';
    const [expanded] = await eslint.lintText(original, { filePath: sourcePath });
    assert.equal(expanded.output, undefined);
    assert.deepEqual(expanded.messages, []);
    const [stable] = await eslint.lintText(expected, { filePath: sourcePath });
    assert.equal(stable.output, undefined);
    assert.deepEqual(stable.messages, []);
    const compound = original.replace('window.ready ?', 'window.ready || window.available ?');
    const [combined] = await eslint.lintText(compound, { filePath: sourcePath });
    assert.deepEqual(combined.messages, []);
    assert.equal(combined.output, undefined);
    const longCompound = compound.replace('window.primary', `window.${'primary'.repeat(defaultTernaryLimit)}`);
    const [overLimit] = await eslint.lintText(longCompound, { filePath: sourcePath });
    assert.ok(overLimit.messages.some(message => message.messageId === 'compoundCondition'));
});

test('full configuration preserves deliberate operand lines and rejects partial chains without rewriting them', async () =>
{
    const [imageResult] = await eslint.lintText(imageCondition, { filePath: sourcePath });
    assert.deepEqual(imageResult.messages, []);
    assert.equal(imageResult.output, undefined);
    const wrapped = '/** @description Selected value. */\r\nexport const selected = window.ready\r\n    && window.available;\r\n';
    const [accepted] = await eslint.lintText(wrapped, { filePath: sourcePath });
    assert.deepEqual(accepted.messages, []);
    assert.equal(accepted.output, undefined);
    const partial = wrapped.replace('window.ready', 'window.ready && window.enabled');
    const [rejected] = await eslint.lintText(partial, { filePath: sourcePath });
    assert.ok(rejected.messages.some(message => message.ruleId === 'single-line-logical-expression' && message.messageId === 'simplify'));
    assert.equal(rejected.output, undefined);
});

test('full configuration retains independent physical line limits', async () =>
{
    const overlongComment = `/* ${'x'.repeat(defaultTernaryLimit * 2)} */\r\n`;
    const wrapped = '/** @description Selected value. */\r\nexport const selected = window.ready\r\n    && window.available;\r\n';
    const [result] = await eslint.lintText(overlongComment + wrapped, { filePath: sourcePath });
    assert.ok(result.messages.some(message => message.ruleId === 'max-len'));
    assert.ok(result.messages.every(message => message.ruleId !== 'single-line-logical-expression'));
    assert.equal(result.output, undefined);
});
