import { ignoreFailure } from '#SRC/Shared/AsyncUtils.js';
import { codexPermissionArgs } from './CodexPermissions.js';
import { PromptLifecycleState } from '#SRC/Features/PromptLifecycle.js';
import * as filesystem from 'node:fs/promises';
import { appendFileSync } from 'node:fs';
import path from 'node:path';
import { execa } from 'execa';
import { fileURLToPath } from 'node:url';

/** @import { PromptLifecycleStateValue } from '#SRC/Features/PromptLifecycle.js' */

/** @typedef {{command: string, args: string[], onStarted?: () => void, onStderr?: (message: string) => void}} CodexInvocation */
/**
 * @typedef {object} CodexLaunchRequest
 * @property {string} cwd Absolute feature working directory.
 * @property {string} prompt Initial Codex prompt.
 * @property {string} [codexApprovalMode] Requested approval mode.
 * @property {string[]} [images] Absolute attachment paths.
 * @property {string} [statusPath] Retained CLI status log.
 */

/** @typedef {'Info' | 'Warning' | 'Error'} LogSeverityEnum */

/**
 * @typedef {object} CodexReportOptions
 * @property {LogSeverityEnum} [severity] Validated terminal severity, defaulting to Info.
 * @property {boolean} [terminal] Writes to the terminal when true, defaulting to true.
 * @property {PromptLifecycleStateValue} [lifecycleState] Explicit machine state for a lifecycle event.
 * @property {string} [statusPath] Optional JSONL destination, requiring an explicit lifecycle state.
 */

/**
 * @description Supported terminal log severities, independent of machine lifecycle states.
 * @enum {LogSeverityEnum}
 */
export const LogSeverity = Object.freeze({ Info: 'Info', Warning: 'Warning', Error: 'Error' });

/** @description Maximum stderr characters retained separately for authentication and prompt diagnostics. */
const DIAGNOSTIC_LIMIT = 16000;

/**
 * @description Reports one message to the terminal, the lifecycle log, or both without changing raw child output.
 * @param {string} message Terminal text and unprefixed lifecycle message.
 * @param {CodexReportOptions} [options] Explicit output destinations, severity, and machine lifecycle state.
 * @returns {void} Writes once to each requested destination after validation.
 */
export function report(message, { severity = LogSeverity.Info, terminal = true, lifecycleState, statusPath } = {})
{
    if(severity !== LogSeverity.Info && severity !== LogSeverity.Warning && severity !== LogSeverity.Error)
    {
        throw new TypeError('Codex log severity must be Info, Warning, or Error.');
    }

    if(lifecycleState !== undefined && !Object.values(PromptLifecycleState).includes(lifecycleState))
    {
        throw new TypeError('Codex lifecycle state must be progress, started, failed, or completed.');
    }

    if(statusPath && lifecycleState === undefined)
    {
        throw new TypeError('A lifecycle state is required when a status path is configured.');
    }

    if(terminal)
    {
        process.stdout.write(`[${severity}] ${message}\n`);
    }

    if(statusPath)
    {
        appendFileSync(statusPath, `${JSON.stringify({ state: lifecycleState, message })}\r\n`);
    }
}

/**
 * @description Finds a native Codex executable or the official npm entry point without a shell shim.
 * @param {string} [searchPath] Executable search path.
 * @returns {Promise<CodexInvocation>} Shell-free Codex invocation.
 */
export async function findCodex(searchPath = process.env.PATH || '')
{
    for(const directory of searchPath.split(path.delimiter).filter(Boolean))
    {
        const native = path.join(directory, process.platform === 'win32' ? 'codex.exe' : 'codex');

        const resolved = await ignoreFailure(filesystem.realpath(native), undefined);
        if(resolved)
        {
            if(resolved.endsWith('.js'))
            {
                return { command: process.execPath, args: [resolved] };
            }

            return { command: resolved, args: [] };
        }

        const entry = path.join(directory, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
        if(await ignoreFailure(filesystem.stat(entry), undefined))
        {
            return { command: process.execPath, args: [entry] };
        }
    }

    throw new Error('Codex CLI was not found. Install the official Codex CLI and make it available on PATH, then use Start Feature Codex Prompt to retry.');
}

/**
 * @description Runs one CLI process with inherited terminal streams and literal arguments.
 * @param {CodexInvocation} invocation Executable and prefix arguments.
 * @param {string[]} args CLI arguments.
 * @param {string} cwd Feature working directory.
 * @returns {Promise<number>} Child exit code.
 */
export async function runCodex(invocation, args, cwd)
{
    if(path.isAbsolute(invocation.command))
    {
        await filesystem.access(invocation.command);
    }

    const options = {
        cwd,
        stdio: [ 'inherit', 'inherit', 'pipe' ],
        shell: false,
        windowsHide: true,
        buffer: false,
        reject: false
    };

    const child = execa(invocation.command, [ ...invocation.args, ...args ], options);
    child.stderr.on('data', payload =>
    {
        process.stderr.write(payload);
        invocation.onStderr?.(payload.toString());
    });

    child.once('spawn', () => invocation.onStarted?.());

    const result = await child;
    if(result.failed && result.exitCode === undefined && result.signal === undefined)
    {
        throw result;
    }

    return result.exitCode ?? 1;
}

/**
 * @description Announces and checks the current Codex login status.
 * @param {CodexInvocation} invocation Executable and prefix arguments.
 * @param {string} cwd Feature working directory.
 * @returns {Promise<number>} Login status exit code.
 */
function runCodexLoginStatus(invocation, cwd)
{
    report('> codex login status');
    return runCodex(invocation, [ 'login', 'status' ], cwd);
}

/**
 * @description Announces and runs interactive Codex login.
 * @param {CodexInvocation} invocation Executable and prefix arguments.
 * @param {string} cwd Feature working directory.
 * @returns {Promise<number>} Login exit code.
 */
function runCodexLogin(invocation, cwd)
{
    report('> codex login');
    return runCodex(invocation, ['login'], cwd);
}

/**
 * @description Reuses existing authentication or signs in, retaining diagnostics from the login attempt.
 * @param {CodexLaunchRequest} request Feature directory and lifecycle destination.
 * @param {CodexInvocation} invocation Resolved Codex CLI invocation.
 * @returns {Promise<number>} Zero when authenticated, otherwise the login exit code.
 */
async function ensureCodexAuthenticated(request, invocation)
{
    let diagnostics = '';
    const loginInvocation = {
        command: invocation.command,
        args: invocation.args,
        onStderr: message =>
        {
            diagnostics = (diagnostics + message).slice(-DIAGNOSTIC_LIMIT);
        }
    };

    report('Checking Codex login status.', { terminal: false, lifecycleState: PromptLifecycleState.Progress, statusPath: request.statusPath });
    if(await runCodexLoginStatus(loginInvocation, request.cwd) !== 0)
    {
        report(
            'Sign-in required. Trying Codex login in the terminal.',
            { terminal: false, lifecycleState: PromptLifecycleState.Progress, statusPath: request.statusPath }
        );
        diagnostics = '';

        const status = await runCodexLogin(loginInvocation, request.cwd);
        if(status !== 0)
        {
            report(
                `Codex login exited with code ${status}.\n${diagnostics.trim()}`,
                { terminal: false, lifecycleState: PromptLifecycleState.Failed, statusPath: request.statusPath }
            );
            return status;
        }
    }

    return 0;
}

/**
 * @description Announces the saved prompt without exposing its text, attachments, or configuration values.
 * @param {CodexInvocation} invocation Executable and prefix arguments.
 * @param {string[]} args Prepared prompt arguments passed unchanged to Codex.
 * @param {string} cwd Feature working directory.
 * @returns {Promise<number>} Prompt session exit code.
 */
function runCodexPrompt(invocation, args, cwd)
{
    report(`> codex --cd ${JSON.stringify(cwd)} [saved feature prompt]`);
    return runCodex(invocation, args, cwd);
}

/**
 * @description Reuses authentication or performs interactive login before starting the feature prompt.
 * @param {CodexLaunchRequest} request Prompt and feature directory.
 * @param {CodexInvocation} invocation Resolved Codex CLI invocation.
 * @returns {Promise<number>} Interactive session or login failure code.
 */
export async function startCodex(request, invocation)
{
    if(typeof request.prompt !== 'string' || !request.prompt.trim() || request.prompt.includes('\0') || !path.isAbsolute(request.cwd))
    {
        throw new Error('A Codex launch requires a prompt and an absolute feature directory.');
    }

    const permissionArgs = codexPermissionArgs(request.codexApprovalMode);

    const loginStatus = await ensureCodexAuthenticated(request, invocation);
    if(loginStatus !== 0)
    {
        return loginStatus;
    }

    const args = [ '--cd', request.cwd, ...permissionArgs ];

    if(!Array.isArray(request.images ?? []))
    {
        throw new Error('Image attachments must be local paths.');
    }

    for(const image of request.images ?? [])
    {
        if(typeof image !== 'string' || !path.isAbsolute(image) || image.includes('\0'))
        {
            throw new Error('Image attachments must be absolute local paths.');
        }

        args.push('--image', image);
    }

    args.push('--', request.prompt);

    let diagnostics = '';
    const promptInvocation = {
        command: invocation.command,
        args: invocation.args,
        onStarted: () => report(
            'Codex process started with the saved prompt. Continue in the Codex terminal.',
            { terminal: false, lifecycleState: PromptLifecycleState.Started, statusPath: request.statusPath }
        ),
        onStderr: message =>
        {
            diagnostics = (diagnostics + message).slice(-DIAGNOSTIC_LIMIT);
        }
    };

    report('Starting Codex with the saved prompt.', { terminal: false, lifecycleState: PromptLifecycleState.Progress, statusPath: request.statusPath });
    const status = await runCodexPrompt(promptInvocation, args, request.cwd);
    if(status !== 0)
    {
        report(
            `Codex exited with code ${status}.\n${diagnostics.trim()}`,
            { terminal: false, lifecycleState: PromptLifecycleState.Failed, statusPath: request.statusPath }
        );
    }

    return status;
}


/** @description Resolves linked development paths before deciding whether to run the Codex CLI entry point. */
const entryPath = process.argv[1] && await ignoreFailure(filesystem.realpath(process.argv[1]), undefined);
if(entryPath && path.relative(entryPath, fileURLToPath(import.meta.url)) === '')
{
    let request;

    try
    {
        request = JSON.parse(await filesystem.readFile(process.argv[2], 'utf8'));
        report('Locating Codex CLI…', { terminal: false, lifecycleState: PromptLifecycleState.Progress, statusPath: request?.statusPath });
        const invocation = await findCodex();

        process.exitCode = await startCodex(request, invocation);
        if(process.exitCode === 0)
        {
            report(
                'Codex session finished. You can close this progress view when ready.',
                { terminal: false, lifecycleState: PromptLifecycleState.Completed, statusPath: request.statusPath }
            );
        }
    }
    catch(error)
    {
        report(error.message, { severity: LogSeverity.Error, lifecycleState: PromptLifecycleState.Failed, statusPath: request?.statusPath });
        process.exitCode = 1;
    }
}
