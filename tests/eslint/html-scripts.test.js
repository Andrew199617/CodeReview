import assert from 'node:assert/strict';
import * as filesystem from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { ESLint } from 'eslint';

/**
 * @description Creates the editor's full ESLint setup with workspace-relative local rule paths.
 * @returns {Promise<ESLint>} HTML-capable fixer using the project's actual rules.
 */
async function createEslint()
{
    const settings = JSON.parse(await filesystem.readFile(new URL('../../.vscode/settings.json', import.meta.url), 'utf8'));
    assert.ok(settings['eslint.validate'].includes('html'));
    assert.equal(settings['[html]']['editor.defaultFormatter'], 'dbaeumer.vscode-eslint');
    assert.equal(settings['[html]']['editor.formatOnSave'], true);
    const options = {
        ...settings['eslint.options'],
        overrideConfigFile: fileURLToPath(new URL('../../.vscode/.eslintrc.json', import.meta.url)),
        rulePaths: [fileURLToPath(new URL('../../.vscode/eslint-rules', import.meta.url))],
        fix: true
    };

    return new ESLint(options);
}

test('HTML save formatting fixes callback spacing without changing markup, CSS, or comments', async () =>
{
    const eslint = await createEslint();
    const input = [
        '<!doctype html>',
        '<style>.example { color: red; }</style>',
        '<div title="{{name}}">Template content</div>',
        '<script type="application/json">{"value": "{{value}}"}</script>',
        '<script>',
        'console.log(() =>',
        '{',
        "    console.info('first');",
        "    console.info('second');",
        '});',
        '/** @description Next action. */',
        "console.info('after');",
        '</script>',
        ''
    ].join('\r\n');
    const expected = input.replace('});\r\n/**', '});\r\n\r\n/**');
    const [result] = await eslint.lintText(input, { filePath: 'src/example.html' });
    assert.deepEqual(result.messages, []);
    assert.equal(result.output, expected);
    const [secondPass] = await eslint.lintText(result.output, { filePath: 'src/example.html' });
    assert.equal(secondPass.output, undefined);
    assert.deepEqual(secondPass.messages, []);
});

test('ordinary callbacks and final statements in separate HTML scripts need no extra spacing', async () =>
{
    const eslint = await createEslint();
    const input = [
        '<script>',
        'console.log(() =>',
        '{',
        "    console.info('first');",
        "    console.info('second');",
        '});',
        '</script>',
        '<script>',
        "window.addEventListener('error', console.error);",
        "window.addEventListener('load', () => console.info('loaded'));",
        '</script>',
        ''
    ].join('\r\n');
    const [result] = await eslint.lintText(input, { filePath: 'src/example.html' });
    assert.deepEqual(result.messages, []);
    assert.equal(result.output, undefined);
});

test('JSX save configuration fixes multiline callback spacing and reports restricted identifiers', async () =>
{
    const settings = JSON.parse(await filesystem.readFile(new URL('../../.vscode/settings.json', import.meta.url), 'utf8'));
    assert.ok(settings['eslint.validate'].includes('javascriptreact'));
    assert.equal(settings['[javascriptreact]']['editor.defaultFormatter'], 'dbaeumer.vscode-eslint');
    assert.equal(settings['[javascriptreact]']['editor.formatOnSave'], true);
    assert.equal(settings['[javascriptreact]']['editor.codeActionsOnSave']['source.fixAll.eslint'], 'explicit');
    const eslint = await createEslint();
    const input = [
        '/** @description Example JSX entry. */',
        'export function Example()',
        '{',
        '    console.log(() =>',
        '    {',
        "        console.info('callback');",
        '    });',
        '    return <main>Ready</main>;',
        '}',
        ''
    ].join('\r\n');
    const options = { filePath: 'src/Features/form/example.jsx' };
    const [result] = await eslint.lintText(input, options);
    assert.deepEqual(result.messages, []);
    assert.equal(result.output, input.replace('    });\r\n', '    });\r\n\r\n'));
    const [secondPass] = await eslint.lintText(result.output, options);
    assert.equal(secondPass.output, undefined);
    assert.deepEqual(secondPass.messages, []);
    const restricted = input.replace('console.log(() =>', 'console.log(data =>').replace("console.info('callback')", 'console.info(data)');
    const [restrictedResult] = await eslint.lintText(restricted, options);
    assert.ok(restrictedResult.messages.some(message => message.ruleId === 'id-blacklist'));
});

