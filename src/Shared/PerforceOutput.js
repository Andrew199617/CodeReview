import { execa } from 'execa';

/** @import { Options as ExecaOptions } from 'execa' */
/** @import { TaggedRecord } from '#SRC/Shared/PerforceService.js' */

/** @description Characters of unparseable Perforce output included in an error message. */
const MALFORMED_OUTPUT_PREVIEW_LENGTH = 200;

/**
 * @description Parses `-Mj -ztag` output, one JSON record per line.
 * @param {string} output Complete command output.
 * @returns {TaggedRecord[]} Parsed records.
 */
export function parseTaggedOutput(output)
{
    const records = [];
    for(const line of output.split(/\r?\n/))
    {
        if(line)
        {
            records.push(JSON.parse(line));
        }
    }

    return records;
}

/**
 * @description Runs a tagged p4 command, parsing records as they arrive so large output is never buffered as one string.
 * Long syncs report progress continuously, so no overall timeout is applied; net.maxwait still bounds network stalls.
 * @param {string[]} args Complete Perforce arguments.
 * @param {ExecaOptions} options Process settings.
 * @param {function(TaggedRecord): void} onRecord Progress receiver.
 * @returns {Promise<TaggedRecord[]>} All output records; on failure the error carries them as `records`.
 */
export async function runTaggedStream(args, options, onRecord)
{
    const streamingOptions = { ...options, buffer: false, timeout: 0 };
    const subprocess = execa('p4', args, streamingOptions);
    const records = [];
    let malformedLine;
    let pending = '';

    /**
     * @description Parses one output line, keeping it for validation and reporting it as progress.
     * @param {string} line Output line.
     * @returns {void} Stores and delivers the record.
     */
    function publishLine(line)
    {
        if(!line.trim())
        {
            return;
        }

        let record;
        try
        {
            record = JSON.parse(line);
        }
        catch
        {
            malformedLine ??= line;
            return;
        }

        records.push(record);
        onRecord(record);
    }

    /**
     * @description Buffers incomplete lines between output chunks.
     * @param {string} chunk UTF-8 output.
     * @returns {void} Reports complete records.
     */
    function receiveOutput(chunk)
    {
        pending += chunk;
        const lines = pending.split('\n');
        pending = lines.pop();
        for(const line of lines)
        {
            publishLine(line);
        }
    }

    subprocess.stdout.setEncoding('utf8');
    subprocess.stdout.on('data', receiveOutput);
    try
    {
        await subprocess;
    }
    catch(error)
    {
        publishLine(pending);
        error.records = records;
        throw error;
    }
    finally
    {
        subprocess.stdout.off('data', receiveOutput);
    }

    publishLine(pending);
    if(malformedLine !== undefined)
    {
        throw new Error(`Perforce returned output that is not JSON: ${malformedLine.slice(0, MALFORMED_OUTPUT_PREVIEW_LENGTH)}`);
    }

    return records;
}
