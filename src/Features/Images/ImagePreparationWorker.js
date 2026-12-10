import { prepareImageBytes } from '#SRC/Features/Images/ImagePreparation.js';
import { supportsImageRuntime, createImageRuntimeError } from '#SRC/Features/Images/ImageRuntime.js';
import { IMAGE_INPUT_MAX_BYTES } from '#SRC/Features/Images/ImagePolicy.js';

/**
 * @description Reads one bounded original from the parent process and returns its prepared bytes.
 * @returns {Promise<void>} Binary output completed or an error propagated to the caller.
 */
async function prepareInput()
{
    if(!supportsImageRuntime(process.versions.node))
    {
        throw createImageRuntimeError(new Error('The image worker requires Node.js 20.9 or newer.'));
    }

    const chunks = [];
    let length = 0;
    for await(const chunk of process.stdin)
    {
        length += chunk.length;
        if(length > IMAGE_INPUT_MAX_BYTES)
        {
            throw new Error('The original exceeds the 100 MiB input safeguard.');
        }

        chunks.push(chunk);
    }

    const bytes = Buffer.concat(chunks, length);
    const prepared = await prepareImageBytes(bytes, process.argv[2]);
    process.stdout.write(prepared);
}

try
{
    await prepareInput();
}
catch(error)
{
    console.error(JSON.stringify({ name: error.name, message: error.message }));
    process.exitCode = 1;
}
