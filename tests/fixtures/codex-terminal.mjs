import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { runCodex } from '#SRC/Features/CodexCli.js';
import { findNodeRuntime } from '#SRC/Shared/LgdEnvironment.js';

if(process.argv.includes('--probe'))
{
    assert.equal(process.stdin.isTTY, true, 'Codex child must receive terminal input');
    assert.equal(process.stdout.isTTY, true, 'Codex child must receive terminal output');
    process.stdout.write('Interactive terminal input and output preserved.\n');
}
else
{
    assert.equal(process.stdin.isTTY, true, 'Run this check in an interactive terminal');
    const runtime = await findNodeRuntime();
    const invocation = { command: runtime, args: [fileURLToPath(import.meta.url)] };
    process.exitCode = await runCodex(invocation, ['--probe'], process.cwd());
}
