import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { sourceExample } from './source-example.js';

test('full project configuration retains compact chains, expands mixed chains, and keeps loop braces', async () =>
{
    const root = fileURLToPath(new URL('../../', import.meta.url));
    const eslint = new ESLint({
        cwd: root,
        useEslintrc: false,
        overrideConfigFile: path.join(root, '.vscode/.eslintrc.json'),
        rulePaths: [path.join(root, '.vscode/eslint-rules')],
        overrideConfig: { parser: 'espree', parserOptions: { ecmaVersion: 'latest' }, globals: { ready: 'readonly', run: 'readonly', retry: 'readonly', repeat: 'readonly' } },
        fix: true
    });
    const compact = `${sourceExample`
        if(ready) run();
        else if(retry) repeat();
        else stop();
    `.replaceAll('\n', '\r\n')}\r\n`;
    const [compactResult] = await eslint.lintText(compact, { filePath: 'src/chain-example.js' });
    assert.equal(compactResult.output, undefined);
    assert.equal(compactResult.errorCount, 0);
    const expandedInput = `${sourceExample`
        if(ready)
        {
            run();
        }
        else stop();
    `.replaceAll('\n', '\r\n')}\r\n`;
    const [expanded] = await eslint.lintText(expandedInput, { filePath: 'src/chain-example.js' });
    const expandedOutput = `${sourceExample`
        if(ready)
        {
            run();
        }
        else
        {
            stop();
        }
    `.replaceAll('\n', '\r\n')}\r\n`;
    assert.equal(expanded.output, expandedOutput);
    assert.equal(expanded.errorCount, 0);
    const loopInput = `${sourceExample`
        while(ready) run();
    `.replaceAll('\n', '\r\n')}\r\n`;
    const [loop] = await eslint.lintText(loopInput, { filePath: 'src/chain-example.js' });
    assert.ok(loop.output.includes('{'));
    const guard = `${sourceExample`
        while(run())
        {
            run();
            if(retry) break;
            repeat();
        }
    `.replaceAll('\n', '\r\n')}\r\n`;
    const expectedGuard = `${sourceExample`
        while(run())
        {
            run();
            if(retry)
            {
                break;
            }

            repeat();
        }
    `.replaceAll('\n', '\r\n')}\r\n`;
    const [guardResult] = await eslint.lintText(guard, { filePath: 'src/chain-example.js' });
    assert.equal(guardResult.output, expectedGuard);
    assert.equal(guardResult.errorCount, 0);
    assert.equal(guardResult.warningCount, 0);
    const [secondPass] = await eslint.lintText(expectedGuard, { filePath: 'src/chain-example.js' });
    assert.equal(secondPass.output, undefined);
});
