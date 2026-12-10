import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { findNodeRuntime } from '#SRC/Shared/LgdEnvironment.js';
import { IMAGE_INPUT_MAX_BYTES } from '#SRC/Features/Images/ImagePolicy.js';

/** @description Minimum Node.js major version supported by the image decoder. */
const IMAGE_RUNTIME_MAJOR = 20;

/** @description Minimum Node.js minor version within the required major version. */
const IMAGE_RUNTIME_MINOR = 9;

/** @description Maximum time to identify the console runtime before preparation. */
const RUNTIME_PROBE_TIMEOUT_MS = 5_000;

/** @description Bounded output for a console runtime version probe. */
const RUNTIME_PROBE_MAX_BYTES = 1024;

/** @description Covers metadata, validation, and six bounded encoding attempts. */
const IMAGE_WORKER_TIMEOUT_MS = 300_000;

/** @description Promise-based console runtime probe without a shell. */
const probeRuntime = promisify(execFile);

/**
 * @description Checks the decoder's runtime boundary without importing its native module.
 * @param {string} version Node.js version string, with or without its leading v.
 * @returns {boolean} Whether the runtime can load the current image decoder.
 */
export function supportsImageRuntime(version)
{
    const match = (/^v?(?<major>\d+)\.(?<minor>\d+)\.\d+$/).exec(version.trim());
    if(!match)
    {
        return false;
    }

    const major = Number(match.groups.major);
    const minor = Number(match.groups.minor);
    return major > IMAGE_RUNTIME_MAJOR || major === IMAGE_RUNTIME_MAJOR && minor >= IMAGE_RUNTIME_MINOR;
}

/**
 * @description Describes recovery when the image decoder or its console runtime is unavailable.
 * @param {Error} cause Underlying runtime or installation failure.
 * @returns {Error} Actionable capability error, distinct from invalid image content.
 */
export function createImageRuntimeError(cause)
{
    const unavailable = new Error('Image preparation is unavailable. Update VS Code or install Node.js 20.9 or newer on PATH, and reinstall CodeReview with its Sharp runtime dependencies.', { cause: cause });
    unavailable.name = 'ImagePreparationUnavailable';
    return unavailable;
}

/**
 * @description Runs the image worker with binary streams and bounded processing time and output.
 * @param {string} runtime Absolute console Node.js executable.
 * @param {{bytes: Buffer, format: string}} image Original bytes and declared format.
 * @returns {Promise<Buffer>} Complete prepared copy from the isolated decoder.
 */
function runImageWorker(runtime, image)
{
    return new Promise((resolve, reject) =>
    {
        /**
         * @description Retains decoder failures and returns complete binary output on success.
         * @param {Error} error Process failure, absent on success.
         * @param {Buffer} stdout Prepared image bytes.
         * @param {Buffer} stderr Worker diagnostics, including possible native notices.
         * @returns {void} Worker promise settled.
         */
        function finishPreparation(error, stdout, stderr)
        {
            if(!error)
            {
                resolve(stdout);
                return;
            }

            const lastLine = stderr.toString().trim().split('\n').at(-1);
            try
            {
                const diagnostic = JSON.parse(lastLine);
                const failure = new Error(diagnostic.message, { cause: error });
                failure.name = diagnostic.name;
                reject(failure);
            }
            catch
            {
                reject(createImageRuntimeError(error));
            }
        }

        const workerFile = fileURLToPath(new URL('./ImagePreparationWorker.js', import.meta.url));
        const options = { encoding: 'buffer', windowsHide: true, timeout: IMAGE_WORKER_TIMEOUT_MS, maxBuffer: IMAGE_INPUT_MAX_BYTES, env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined } };
        try
        {
            const worker = execFile(runtime, [ workerFile, image.format ], options, finishPreparation);
            worker.stdin.on('error', () => {});
            worker.stdin.end(image.bytes);
        }
        catch(error)
        {
            reject(createImageRuntimeError(error));
        }
    });
}

/**
 * @description Uses the existing console runtime when the extension host cannot load the decoder.
 * @param {Buffer} bytes Original attachment bytes.
 * @param {string} format Declared image format.
 * @returns {Promise<Buffer>} Complete validated original or prepared copy.
 */
export async function prepareConsoleImageBytes(bytes, format)
{
    let runtime;
    try
    {
        runtime = await findNodeRuntime();
        const options = { windowsHide: true, timeout: RUNTIME_PROBE_TIMEOUT_MS, maxBuffer: RUNTIME_PROBE_MAX_BYTES, env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined } };
        const version = await probeRuntime(runtime, ['--version'], options);
        if(!supportsImageRuntime(version.stdout))
        {
            throw new Error('The console Node.js runtime must be 20.9 or newer.');
        }
    }
    catch(error)
    {
        throw createImageRuntimeError(error);
    }

    return runImageWorker(runtime, { bytes: bytes, format: format });
}
