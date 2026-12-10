import assert from 'node:assert/strict';
import * as filesystem from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { ESLint, Linter, RuleTester } from 'eslint';
import * as rule from '#ESLINT/max-statements-per-line-autofix.js';
import { sourceExample } from './source-example.js';

/** @description Checks statement separation with modern JavaScript syntax. */
const tester = new RuleTester({ parserOptions: { ecmaVersion: 2022, sourceType: 'module' } });

tester.run('max-statements-per-line-autofix', rule, {
    valid: [
        sourceExample`
            first();
            second();
        `,
        sourceExample`if (ready) run();`,
        sourceExample`for (let i = 0; i < 3; i++) run();`,
        sourceExample`export const value = 1;`,
        sourceExample`const text = "first(); second();";`,
        { code: sourceExample`first(); second();`, options: [{ max: 2 }] }
    ],
    invalid: [
        {
            code: sourceExample`if (ready) { run(); }`,
            output: sourceExample`
                if (ready) {
                run(); }
            `,
            errors: [{ messageId: 'exceed' }]
        },
        {
            code: sourceExample`first(); second();`,
            output: sourceExample`
                first();
                second();
            `,
            errors: [{ messageId: 'exceed' }]
        },
        {
            code: sourceExample`first(); /* Keep this comment. */ second();`,
            output: sourceExample`
                first(); /* Keep this comment. */
                second();
            `,
            errors: [{ messageId: 'exceed' }]
        },
        {
            code: `${sourceExample`first(); second();`}\r\n`,
            output: `${sourceExample`
                first();
                second();
            `.replaceAll('\n', '\r\n')}\r\n`,
            errors: [{ messageId: 'exceed' }]
        },
        {
            code: sourceExample`for (let i = 0; i < 3; i++) { run(); }`,
            output: sourceExample`
                for (let i = 0; i < 3; i++) {
                run(); }
            `,
            errors: [{ messageId: 'exceed' }]
        },
        {
            code: sourceExample`switch (value) { case 1: break; }`,
            output: sourceExample`
                switch (value) { case 1:
                break; }
            `,
            errors: [{ messageId: 'exceed' }]
        },
        {
            code: sourceExample`function check() { return value; }`,
            output: sourceExample`
                function check() {
                return value; }
            `,
            errors: [{ messageId: 'exceed' }]
        },
        {
            code: sourceExample`if (ready) run(); else stop();`,
            output: sourceExample`
                if (ready) run(); else
                stop();
            `,
            errors: [{ messageId: 'exceed' }]
        },
        {
            code: sourceExample`first(); second(); third();`,
            options: [{ max: 2 }],
            output: sourceExample`
                first(); second();
                third();
            `,
            errors: [{ messageId: 'exceed' }]
        }
    ]
});

test('repeated fixes separate every statement without changing tokens', () =>
{
    const linter = new Linter();
    linter.defineRule('max-statements-per-line-autofix', rule);
    const config = {
        parserOptions: { ecmaVersion: 2022 },
        rules: { 'max-statements-per-line-autofix': 'error' }
    };
    const input = sourceExample`function check() { first(); second(); return value; } check();`;
    const result = linter.verifyAndFix(input, config);
    assert.deepEqual(result.messages, []);
    assert.equal(result.output.replace(/\s/gu, ''), input.replace(/\s/gu, ''));
    assert.equal(linter.verifyAndFix(result.output, config).fixed, false);
});

test('workspace save configuration expands the reported guard with Allman braces and CRLF', async () =>
{
    const settings = JSON.parse(await filesystem.readFile(new URL('../../.vscode/settings.json', import.meta.url), 'utf8'));
    assert.equal(settings['[javascript]']['editor.formatOnSave'], true);
    assert.equal(settings['[javascript]']['editor.defaultFormatter'], 'dbaeumer.vscode-eslint');
    assert.equal(settings['eslint.format.enable'], true);

    const options = {
        ...settings['eslint.options'],
        overrideConfigFile: fileURLToPath(new URL('../../.vscode/.eslintrc.json', import.meta.url)),
        rulePaths: [fileURLToPath(new URL('../../.vscode/eslint-rules', import.meta.url))],
        fix: true
    };
    const eslint = new ESLint(options);
    const input = `${sourceExample`
        function check(current, retry)
        {
            if(current.codexStartedAt && !retry) { return; }
            work();
        }
    `.replaceAll('\n', '\r\n')}\r\n`;
    const expected = `${sourceExample`
        function check(current, retry)
        {
            if(current.codexStartedAt && !retry)
            {
                return;
            }
        
            work();
        }
    `.replaceAll('\n', '\r\n')}\r\n`;
    const [result] = await eslint.lintText(input, { filePath: 'src/example.js' });
    assert.equal(result.output, expected);
    assert.equal(result.messages.some(message => message.ruleId?.startsWith('max-statements-per-line')), false);
    const [secondPass] = await eslint.lintText(result.output, { filePath: 'src/example.js' });
    assert.equal(secondPass.output, undefined);
});
