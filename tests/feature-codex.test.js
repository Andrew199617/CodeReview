import { execa } from 'execa';
import { watchPromptProgress } from '#SRC/Features/FeaturePromptProgress.js';
import { validateImageAttachments, IMAGE_CONTENT_FIELD } from '#SRC/Features/Images/ImageValidation.js';
import { saveImageAttachments } from '#SRC/Features/Images/ImageAttachments.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as filesystem from 'node:fs/promises';
import * as vscode from 'vscode';
import { startCodex, runCodex, report, LogSeverity } from '#SRC/Features/CodexCli.js';
import { PromptLifecycleState } from '#SRC/Features/PromptLifecycle.js';
import { findNodeRuntime } from '#SRC/Shared/LgdEnvironment.js';
import { FeaturePromptRunner } from '#SRC/Features/FeaturePromptRunner.js';
import { CodexPromptAdapter } from '#SRC/Features/CodexPromptAdapter.js';
import { FeatureWorkspaceService } from '#SRC/Features/FeatureWorkspaceService.js';

/** @import { TestContext } from 'node:test' */
/** @import { Writable } from 'node:stream' */

/** @description Default approval arguments expected for feature sessions. */
const approvalArgs = [ '--sandbox', 'workspace-write', '--ask-for-approval', 'on-request', '--config', 'approvals_reviewer="user"' ];

/**
 * @description Creates an isolated fake CLI that records literal arguments and returns configured exit codes.
 * @param {number[]} [exitCodes] Statuses for successive CLI invocations.
 * @returns {Promise<{root: string, invocation: object}>} Working directory and executable invocation.
 */
async function createCodexFixture(exitCodes = [])
{
    const base = path.resolve('artifacts/tests');
    await filesystem.mkdir(base, { recursive: true });
    const root = await filesystem.mkdtemp(path.join(base, 'codex-cli-'));
    await filesystem.writeFile(path.join(root, 'calls.json'), '[]');
    await filesystem.writeFile(path.join(root, 'exit-codes.json'), JSON.stringify(exitCodes));
    const script = fileURLToPath(new URL('./fixtures/codex-cli.js', import.meta.url));
    const invocation = { command: process.execPath, args: [script] };
    return { root, invocation };
}

/**
 * @description Reads arguments received by the fake CLI in invocation order.
 * @param {string} root Fixture working directory.
 * @returns {Promise<string[][]>} Recorded argument lists.
 */
async function readCodexCalls(root)
{
    return JSON.parse(await filesystem.readFile(path.join(root, 'calls.json'), 'utf8'));
}

/**
 * @description Captures plain logger writes while forwarding binary and overloaded stream writes.
 * @param {TestContext} context Test context restoring the mock after the test.
 * @param {Writable} stream Terminal stream to observe.
 * @returns {string[]} Messages written by the CLI logger or stderr forwarding.
 */
function captureTerminalWrites(context, stream)
{
    const messages = [];
    const originalWrite = stream.write;

    /**
     * @description Records plain text log calls without intercepting the test runner's binary messages.
     * @param {string | Buffer} message Written content.
     * @param {BufferEncoding | function} [encoding] Text encoding or completion callback.
     * @param {function} [callback] Completion callback.
     * @returns {boolean} Available stream capacity.
     */
    function captureMessage(message, encoding, callback)
    {
        if(typeof message === 'string' && encoding === undefined && callback === undefined)
        {
            messages.push(message);
            return true;
        }

        return originalWrite.call(stream, message, encoding, callback);
    }

    context.mock.method(stream, 'write', captureMessage);
    return messages;
}

test('terminal logging validates frozen severities and uses one prefixed output stream', context =>
{
    const stdout = captureTerminalWrites(context, process.stdout);
    const stderr = captureTerminalWrites(context, process.stderr);
    assert.equal(Object.isFrozen(LogSeverity), true);
    assert.deepEqual(LogSeverity, { Info: 'Info', Warning: 'Warning', Error: 'Error' });
    report('Default severity');
    report('Informational message', { severity: LogSeverity.Info });
    report('Warning message', { severity: LogSeverity.Warning });
    report('Error message', { severity: LogSeverity.Error });

    const invalidSeverities = [ 'info', 'Warn', 'failed', 'toString', '', null, {} ];
    for(const severity of invalidSeverities)
    {
        assert.throws(() => report('Invalid severity', { severity }), { name: 'TypeError', message: 'Codex log severity must be Info, Warning, or Error.' });
    }

    assert.deepEqual(stdout, [ '[Info] Default severity\n', '[Info] Informational message\n', '[Warning] Warning message\n', '[Error] Error message\n' ]);
    assert.deepEqual(stderr, []);
});

test('merged reporting validates lifecycle states and writes once to each selected destination', async context =>
{
    const { root } = await createCodexFixture();
    const statusPath = path.join(root, 'status.jsonl');
    const stdout = captureTerminalWrites(context, process.stdout);
    assert.equal(Object.isFrozen(PromptLifecycleState), true);
    assert.deepEqual(PromptLifecycleState, { Progress: 'progress', Started: 'started', Failed: 'failed', Completed: 'completed' });
    report('Checking', { terminal: false, lifecycleState: PromptLifecycleState.Progress, statusPath });
    report('Started', { terminal: false, lifecycleState: PromptLifecycleState.Started, statusPath });
    report('Completed', { terminal: false, lifecycleState: PromptLifecycleState.Completed, statusPath });
    report('Failed', { severity: LogSeverity.Warning, lifecycleState: PromptLifecycleState.Failed, statusPath });
    report('No status file', { terminal: false, lifecycleState: PromptLifecycleState.Progress });
    report('Visible without a status file', { severity: LogSeverity.Error, lifecycleState: PromptLifecycleState.Failed });

    const expectedEvents = [
        { state: 'progress', message: 'Checking' },
        { state: 'started', message: 'Started' },
        { state: 'completed', message: 'Completed' },
        { state: 'failed', message: 'Failed' }
    ];

    const statusLog = await filesystem.readFile(statusPath, 'utf8');
    assert.equal(statusLog, `${expectedEvents.map(event => JSON.stringify(event)).join('\r\n')}\r\n`);
    const invalidStates = [ 'Info', 'fail', 'complete', 'toString', '', null, {} ];
    for(const lifecycleState of invalidStates)
    {
        assert.throws(() => report('Invalid state', { lifecycleState, statusPath }), {
            name: 'TypeError', message: 'Codex lifecycle state must be progress, started, failed, or completed.'
        });
    }

    assert.throws(() => report('Missing state', { statusPath }), {
        name: 'TypeError', message: 'A lifecycle state is required when a status path is configured.'
    });

    assert.throws(() => report('Invalid severity', { severity: 'progress', lifecycleState: PromptLifecycleState.Progress, statusPath }), {
        name: 'TypeError', message: 'Codex log severity must be Info, Warning, or Error.'
    });

    assert.deepEqual(stdout, [ '[Warning] Failed\n', '[Error] Visible without a status file\n' ]);
    assert.equal(await filesystem.readFile(statusPath, 'utf8'), statusLog);
});

test('each Codex operation announces once through login retry while sensitive arguments stay redacted', async context =>
{
    const { root, invocation } = await createCodexFixture([ 1, 0, 0 ]);
    const stdout = captureTerminalWrites(context, process.stdout);
    const prompt = 'Secret prompt\n$(do-not-run)';
    const image = path.join(root, 'private-screenshot.png');
    const prefix = 'secret-executable-prefix';
    invocation.args.push(prefix);
    assert.equal(await startCodex({ cwd: root, prompt, images: [image] }, invocation), 0);
    assert.deepEqual(stdout, [
        '[Info] > codex login status\n',
        '[Info] > codex login\n',
        `[Info] > codex --cd ${JSON.stringify(root)} [saved feature prompt]\n`
    ]);

    assert.deepEqual(await readCodexCalls(root), [
        [ prefix, 'login', 'status' ],
        [ prefix, 'login' ],
        [ prefix, '--cd', root, ...approvalArgs, '--image', image, '--', prompt ]
    ]);
});

test('generic process execution preserves literal arguments without announcing an operation', async context =>
{
    const { root, invocation } = await createCodexFixture();
    const stdout = captureTerminalWrites(context, process.stdout);
    const promptArgs = [ '--cd', root, '--', 'Private prompt' ];
    const customArgs = [ '--config', 'api_key=secret-configuration', '--image', path.join(root, 'private-screenshot.png') ];
    assert.equal(await runCodex(invocation, [ 'login', 'status' ], root), 0);
    assert.equal(await runCodex(invocation, ['login'], root), 0);
    assert.equal(await runCodex(invocation, promptArgs, root), 0);
    assert.equal(await runCodex(invocation, customArgs, root), 0);
    assert.deepEqual(stdout, []);
    assert.deepEqual(await readCodexCalls(root), [ [ 'login', 'status' ], ['login'], promptArgs, customArgs ]);
});

test('raw child stdout, stderr and captured diagnostics retain their content without severity prefixes', async () =>
{
    const { root } = await createCodexFixture();
    const script = path.join(root, 'raw-output.cjs');
    const childOutput = "process.stdout.write('raw stdout\\n'); process.stderr.write('raw stderr\\n'); process.exitCode = 7;\r\n";
    await filesystem.writeFile(script, childOutput);
    const cliUrl = new URL('../src/Features/CodexCli.js', import.meta.url).href;
    const harness = [
        `import { runCodex } from ${JSON.stringify(cliUrl)};`,
        "import * as filesystem from 'node:fs/promises';",
        'const diagnostics = [];',
        `const invocation = { command: process.execPath, args: [${JSON.stringify(script)}], onStderr: message => diagnostics.push(message) };`,
        "process.exitCode = await runCodex(invocation, ['--secret', 'hidden value'], process.cwd());",
        "await filesystem.writeFile('diagnostics.json', JSON.stringify(diagnostics));"
    ].join('\n');

    const result = await execa(process.execPath, [ '--input-type=module', '--eval', harness ], { cwd: root, reject: false, windowsHide: true, stripFinalNewline: false });
    const failureExitCode = 7;
    assert.equal(result.exitCode, failureExitCode);
    assert.equal(result.stdout, 'raw stdout\n');
    assert.equal(result.stderr, 'raw stderr\n');
    const diagnostics = JSON.parse(await filesystem.readFile(path.join(root, 'diagnostics.json'), 'utf8'));
    assert.equal(diagnostics.join(''), 'raw stderr\n');
});

test('interactive launches resolve Node.js and reject missing runtimes and shell shims', async () =>
{
    const base = path.resolve('artifacts/tests');
    await filesystem.mkdir(base, { recursive: true });
    const root = await filesystem.mkdtemp(path.join(base, 'node-runtime-'));
    await filesystem.writeFile(path.join(root, 'node.cmd'), '@echo fake\r\n');
    await assert.rejects(findNodeRuntime(root), { code: 'NODE_RUNTIME_NOT_FOUND', message: 'Node.js was not found on PATH.' });
    const runtime = await findNodeRuntime();
    assert.ok(path.isAbsolute(runtime));
    assert.equal((await filesystem.stat(runtime)).isFile(), true);
    assert.notEqual(path.basename(runtime).toLowerCase(), 'code.exe');
    const fileAsDirectory = path.join(root, 'node.cmd');
    assert.equal(await findNodeRuntime([ fileAsDirectory, path.dirname(runtime) ].join(path.delimiter)), runtime);
    const missing = path.join(root, 'missing');
    assert.equal(await findNodeRuntime([ missing, path.dirname(runtime) ].join(path.delimiter)), runtime);
});

test('authenticated launch preserves multiline prompt and shell characters as one literal argument', async context =>
{
    const { root, invocation } = await createCodexFixture();
    const stdout = captureTerminalWrites(context, process.stdout);
    const prompt = 'Build "menu"\n$(do-not-run) & echo unsafe; --help';
    assert.equal(await startCodex({ prompt, cwd: root }, invocation), 0);
    assert.deepEqual(await readCodexCalls(root), [ [ 'login', 'status' ], [ '--cd', root, ...approvalArgs, '--', prompt ] ]);
    assert.deepEqual(stdout, [ '[Info] > codex login status\n', `[Info] > codex --cd ${JSON.stringify(root)} [saved feature prompt]\n` ]);
});

test('login is requested only when needed and a failed login never starts the prompt', async context =>
{
    const failed = await createCodexFixture([ 1, 1 ]);
    const stdout = captureTerminalWrites(context, process.stdout);
    const prompt = 'Implement the feature';
    assert.equal(await startCodex({ prompt, cwd: failed.root }, failed.invocation), 1);
    assert.deepEqual(await readCodexCalls(failed.root), [ [ 'login', 'status' ], ['login'] ]);
    assert.deepEqual(stdout, [ '[Info] > codex login status\n', '[Info] > codex login\n' ]);
    const successful = await createCodexFixture([ 1, 0, 0 ]);
    assert.equal(await startCodex({ prompt, cwd: successful.root }, successful.invocation), 0);
    assert.deepEqual(await readCodexCalls(successful.root), [ [ 'login', 'status' ], ['login'], [ '--cd', successful.root, ...approvalArgs, '--', prompt ] ]);
    assert.deepEqual(stdout, [
        '[Info] > codex login status\n',
        '[Info] > codex login\n',
        '[Info] > codex login status\n',
        '[Info] > codex login\n',
        `[Info] > codex --cd ${JSON.stringify(successful.root)} [saved feature prompt]\n`
    ]);
});

test('cancelled login retains its exit code and never launches the prompt', async context =>
{
    const cancellationExitCode = 130;
    const { root, invocation } = await createCodexFixture([ 1, cancellationExitCode ]);
    const stdout = captureTerminalWrites(context, process.stdout);
    const statusPath = path.join(root, 'status.jsonl');
    assert.equal(await startCodex({ cwd: root, prompt: 'Private prompt', statusPath }, invocation), cancellationExitCode);
    assert.deepEqual(await readCodexCalls(root), [ [ 'login', 'status' ], ['login'] ]);
    assert.deepEqual(stdout, [ '[Info] > codex login status\n', '[Info] > codex login\n' ]);
    const events = (await filesystem.readFile(statusPath, 'utf8')).trim()
        .split('\n')
        .map(line => JSON.parse(line));
    assert.deepEqual(events.map(event => event.state), [ 'progress', 'progress', 'failed' ]);
    assert.equal(events.at(-1).message, `Codex login exited with code ${cancellationExitCode}.\n`);
});

test('the process launcher passes the prompt unchanged without invoking a shell', async () =>
{
    const base = path.resolve('artifacts/tests');
    await filesystem.mkdir(base, { recursive: true });
    const root = await filesystem.mkdtemp(path.join(base, 'codex-args-'));
    const script = path.join(root, 'fake-cli.cjs');
    await filesystem.writeFile(script, "require('node:fs').writeFileSync('received.json', JSON.stringify(process.argv.slice(2)));\r\n");
    const prompt = 'Implement "quoted text"\n$(echo unsafe) & echo do-not-run; `literal`';
    const invocation = { command: process.execPath, args: [script] };
    assert.equal(await startCodex({ cwd: root, prompt }, invocation), 0);
    assert.deepEqual(JSON.parse(await filesystem.readFile(path.join(root, 'received.json'), 'utf8')), [ '--cd', root, ...approvalArgs, '--', prompt ]);
});

test('prompt handoff waits for ready state and trust, launches in the matching window once, and allows explicit retry', async context =>
{
    const base = path.resolve('artifacts/tests');
    await filesystem.mkdir(base, { recursive: true });
    const root = await filesystem.mkdtemp(path.join(base, 'codex-'));
    const service = new FeatureWorkspaceService(path.join(root, 'registry'));
    const plan = { identifier: 'abc123', name: 'feature', root, scopes: [{ local: root }], createdAt: new Date().toISOString(),
        state: 'failed', workspaceFile: path.join(root, 'feature.code-workspace'), codexPrompt: 'Build a menu', client: 'feature-client', connection: {} };
    await service.save(plan);
    const originalTrusted = vscode.workspace.isTrusted;
    const originalWorkspace = vscode.workspace.workspaceFile;
    const terminals = [];
    const closing = [];
    const progress = { report() {}, finish() {} };
    vscode.window.onDidCloseTerminal = handler =>
    {
        closing.push(handler);
        return { dispose() {} };
    };

    Object.assign(vscode.workspace, { isTrusted: true });
    vscode.workspace.workspaceFile = { scheme: 'file', fsPath: plan.workspaceFile };
    vscode.window.createTerminal = options =>
    {
        const terminal = { show() {} };
        terminals.push({ ...options, terminal });
        return terminal;
    };

    context.after(async () =>
    {
        for(let i = 0; i < closing.length; i++)
        {
            await closing[i](terminals[i].terminal);
        }

        delete vscode.window.onDidCloseTerminal;
        Object.assign(vscode.workspace, { isTrusted: originalTrusted });
        vscode.workspace.workspaceFile = originalWorkspace;
        delete vscode.window.createTerminal;
    });

    const handoff = new FeaturePromptRunner(service, new CodexPromptAdapter(service));
    await handoff.start(false, progress);
    assert.equal(terminals.length, 0);
    plan.state = 'ready';
    await service.save(plan);
    Object.assign(vscode.workspace, { isTrusted: false });
    await handoff.start(false, progress);
    assert.equal(terminals.length, 0);
    Object.assign(vscode.workspace, { isTrusted: true });
    Object.assign(vscode.workspace.workspaceFile, { fsPath: path.join(root, 'source.code-workspace') });
    await handoff.start(false, progress);
    assert.equal(terminals.length, 0);
    Object.assign(vscode.workspace.workspaceFile, { fsPath: plan.workspaceFile });
    await handoff.start(false, progress);
    await handoff.start(false, progress);
    assert.equal(terminals.length, 1);
    assert.equal(terminals[0].cwd, root);
    assert.equal(terminals[0].env.P4CLIENT, 'feature-client');
    assert.equal(terminals[0].shellPath, await findNodeRuntime());
    assert.equal(terminals[0].env.ELECTRON_RUN_AS_NODE, null);
    const request = JSON.parse(await filesystem.readFile(terminals[0].shellArgs[1], 'utf8'));
    assert.equal(request.prompt, plan.codexPrompt);
    await handoff.start(true, progress);
    assert.equal(terminals.length, 2);
    if(process.platform === 'win32')
    {
        const previousLaunchCount = terminals.length;
        Object.assign(vscode.workspace.workspaceFile, { fsPath: plan.workspaceFile.toUpperCase() });
        await handoff.start(true, progress);
        assert.equal(terminals.length, previousLaunchCount + 1);
    }

    const failure = new Error('The terminal could not be opened.');
    const failures = [];
    const failedProgress = { report() {}, finish: error => failures.push(error) };
    const terminalFailure = context.mock.method(vscode.window, 'createTerminal', () =>
    {
        throw failure;
    });

    await assert.rejects(handoff.start(true, failedProgress), error => error === failure);
    assert.deepEqual(failures, [failure]);
    assert.equal((await handoff.current()).codexStartedAt, undefined);
    terminalFailure.mock.restore();
    const previousLaunchCount = terminals.length;
    await handoff.start(false, progress);
    assert.equal(terminals.length, previousLaunchCount + 1);
    assert.ok((await handoff.current()).codexStartedAt);
});

/** @description Small PNG fixture for attachment persistence and CLI handoff. */
const screenshot = { name: 'Screenshot.png', [IMAGE_CONTENT_FIELD]: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADUlEQVQImWP4////fwAJ+wP9CNHoHgAAAABJRU5ErkJggg==' };

test('image attachments become local files passed literally to Codex and protect changed files on retry', async () =>
{
    const { root, invocation } = await createCodexFixture();
    const plan = { identifier: 'abc123', root, codexImages: [screenshot] };
    const imageDirectory = path.join(root, 'artifacts', 'codex', plan.identifier);
    const images = await saveImageAttachments(plan.codexImages, plan, imageDirectory);
    assert.equal(images.length, 1);
    assert.ok(images[0].startsWith(path.join(root, 'artifacts', 'codex', 'abc123')));
    assert.deepEqual(await filesystem.readFile(images[0]), Buffer.from(screenshot.data.split(',')[1], 'base64'));
    assert.ok(plan.generatedFiles[path.relative(root, images[0])]);
    assert.deepEqual(await saveImageAttachments(plan.codexImages, plan, imageDirectory), images);
    assert.equal(await startCodex({ cwd: root, prompt: 'Implement this screenshot', images }, invocation), 0);
    const calls = await readCodexCalls(root);
    assert.deepEqual(calls[1], [ '--cd', root, ...approvalArgs, '--image', images[0], '--', 'Implement this screenshot' ]);
    await filesystem.writeFile(images[0], 'user edit');
    await assert.rejects(saveImageAttachments(plan.codexImages, plan, imageDirectory), /attachment file has changed/);
    assert.equal(await filesystem.readFile(images[0], 'utf8'), 'user edit');
});

test('attachment validation accepts any count and rejects unsupported and disguised image data', () =>
{
    assert.deepEqual(validateImageAttachments([screenshot]), [screenshot]);
    const imageCount = 6;
    assert.equal(validateImageAttachments(Array(imageCount).fill(screenshot)).length, imageCount);
    assert.throws(() => validateImageAttachments([{ name: 'bad.svg', [IMAGE_CONTENT_FIELD]: 'data:image/svg+xml;base64,PHN2Zz4=' }]), /PNG, JPEG, or WebP/);
    assert.throws(() => validateImageAttachments([{ name: 'fake.png', [IMAGE_CONTENT_FIELD]: 'data:image/png;base64,dGV4dA==' }]), /not a supported image/);
});

test('launcher invoked through a linked development directory retains startup errors', async () =>
{
    const root = await filesystem.mkdtemp(path.resolve('artifacts/tests/launcher-link-'));
    const linked = path.join(root, 'linked');
    await filesystem.symlink(path.resolve('src/Features'), linked, 'junction');
    const statusPath = path.join(root, 'status.jsonl');
    const requestPath = path.join(root, 'request.json');
    await filesystem.writeFile(requestPath, JSON.stringify({ cwd: root, prompt: 'Test', statusPath }));
    const result = await execa(process.execPath, [ path.join(linked, 'CodexCli.js'), requestPath ], { env: { PATH: '' }, reject: false, windowsHide: true });
    assert.equal(result.exitCode, 1);
    const events = (await filesystem.readFile(statusPath, 'utf8')).trim()
        .split('\n')
        .map(line => JSON.parse(line));
    assert.equal(events[0].message, 'Locating Codex CLI…');
    assert.deepEqual(events.map(event => event.state), [ 'progress', 'failed' ]);
    assert.match(events.at(-1).message, /Codex CLI was not found/);
    assert.equal(result.stdout, `[Error] ${events.at(-1).message}`);
    assert.equal(result.stderr, '');
});

test('Codex stderr and a nonzero exit are retained as progress diagnostics', async () =>
{
    const root = await filesystem.mkdtemp(path.resolve('artifacts/tests/codex-error-'));
    const script = path.join(root, 'failure.cjs');
    const failureExitCode = 7;
    const scriptContent = [
        "if(process.argv[2] === 'login')",
        '{',
        "    process.stderr.write('Authentication diagnostics');",
        "    if(process.argv[3] === 'status') process.exitCode = 1;",
        '}',
        'else',
        '{',
        "    process.stderr.write('Cannot start this session');",
        '    process.exitCode = 7;',
        '}',
        ''
    ].join('\r\n');

    await filesystem.writeFile(script, scriptContent);
    const statusPath = path.join(root, 'status.jsonl');
    const invocation = { command: process.execPath, args: [script] };
    assert.equal(await startCodex({ cwd: root, prompt: 'Prompt', statusPath }, invocation), failureExitCode);
    const events = (await filesystem.readFile(statusPath, 'utf8')).trim()
        .split('\n')
        .map(line => JSON.parse(line));
    assert.ok(events.some(event => event.state === 'started'));
    assert.equal(events.at(-1).state, 'failed');
    assert.match(events.at(-1).message, /code 7/);
    assert.match(events.at(-1).message, /Cannot start this session/);
    assert.doesNotMatch(events.at(-1).message, /Authentication diagnostics/);
    assert.deepEqual(events.map(event => event.state), [ 'progress', 'progress', 'progress', 'started', 'failed' ]);
    for(const event of events)
    {
        assert.deepEqual(Object.keys(event), [ 'state', 'message' ]);
    }
});

test('progress replays reported lifecycle states and catches a terminal that exits without status', async context =>
{
    const { root, invocation } = await createCodexFixture([ 0, 1 ]);
    const statusPath = path.join(root, 'status.jsonl');
    const original = vscode.window.onDidCloseTerminal;
    context.after(() =>
    {
        vscode.window.onDidCloseTerminal = original;
    });

    let close;
    let disposed = false;
    vscode.window.onDidCloseTerminal = handler =>
    {
        close = handler;
        return { dispose()
        {
            disposed = true;
        } };
    };

    const messages = [];
    const finishes = [];
    const progress = { report: event => messages.push(event.message), finish: (error, message) => finishes.push({ error, message }) };
    await filesystem.writeFile(statusPath, '');
    const monitor = watchPromptProgress(statusPath, progress, 'Codex');
    const terminal = { exitStatus: { code: 1 } };
    monitor.attach(terminal);
    assert.equal(await startCodex({ cwd: root, prompt: 'Check progress', statusPath }, invocation), 1);
    await close(terminal);
    assert.deepEqual(messages, [ 'Checking Codex login status.', 'Starting Codex with the saved prompt.' ]);
    assert.equal(finishes[0].message, 'Codex process started with the saved prompt. Continue in the Codex terminal.');
    assert.equal(finishes.at(-1).error.message, 'Codex exited with code 1.\n');
    assert.equal(disposed, true);
    messages.length = 0;
    finishes.length = 0;
    report('Checking session.', { terminal: false, lifecycleState: PromptLifecycleState.Progress, statusPath });
    report('Session started.', { terminal: false, lifecycleState: PromptLifecycleState.Started, statusPath });
    report('Session completed.', { terminal: false, lifecycleState: PromptLifecycleState.Completed, statusPath });
    const completed = watchPromptProgress(statusPath, progress, 'Codex');
    terminal.exitStatus.code = 0;
    completed.attach(terminal);
    await close(terminal);
    assert.deepEqual(messages, ['Checking session.']);
    assert.deepEqual(finishes, [ { error: undefined, message: 'Session started.' }, { error: undefined, message: 'Session completed.' } ]);
    finishes.length = 0;
    await filesystem.writeFile(statusPath, '');
    const silent = watchPromptProgress(statusPath, progress, 'Codex');
    silent.attach(terminal);
    terminal.exitStatus.code = 0;
    await close(terminal);
    assert.match(finishes.at(-1).error.message, /^Codex terminal closed before successful completion/);
});

test('generic process launch failures reject without an announcement or successful startup', async context =>
{
    const stdout = captureTerminalWrites(context, process.stdout);
    const missingExecutable = path.resolve('artifacts/tests/nonexistent-codex-execa-fixture.exe');
    let started = false;
    const invocation = { command: missingExecutable, args: [], onStarted: () =>
    {
        started = true;
    } };

    await assert.rejects(runCodex(invocation, [ 'login', 'status' ], process.cwd()), { code: 'ENOENT' });
    assert.equal(started, false);
    assert.deepEqual(stdout, []);
});

test('login status operation announces before a process launch failure without starting the prompt', async context =>
{
    const { root, invocation } = await createCodexFixture();
    const stdout = captureTerminalWrites(context, process.stdout);
    const statusPath = path.join(root, 'status.jsonl');
    invocation.command = path.join(root, 'missing-codex-fixture.exe');
    await assert.rejects(startCodex({ cwd: root, prompt: 'Private prompt', statusPath }, invocation), { code: 'ENOENT' });
    assert.deepEqual(stdout, ['[Info] > codex login status\n']);
    assert.deepEqual(await readCodexCalls(root), []);
    const events = (await filesystem.readFile(statusPath, 'utf8')).trim()
        .split('\n')
        .map(line => JSON.parse(line));
    assert.deepEqual(events, [{ state: 'progress', message: 'Checking Codex login status.' }]);
});
