/** @description Maximum command or error text shown outside the activity log. */
const SUMMARY_LIMIT = 220;

/**
 * @description Keeps command failures concise while leaving the original error available in the progress log.
 * @param {Error} error Original failure, optionally wrapping a command error.
 * @param {string} logName Location containing the full error.
 * @returns {string} Short notification and progress status.
 */
export function featureErrorSummary(error, logName = 'the progress log')
{
    const command = error.command || error.cause?.command;
    if(command)
    {
        const name = String(command).split(/[\r\n]/)[0];
        const label = name.length > SUMMARY_LIMIT ? `${name.slice(0, SUMMARY_LIMIT)}…` : name;
        return `An exception occurred while running ${label}. See ${logName} for details.`;
    }

    const message = String(error.message || error);
    if(message.length <= SUMMARY_LIMIT && !(/[\r\n]/).test(message))
    {
        return message;
    }

    const first = message.split(/[\r\n]/)[0].slice(0, SUMMARY_LIMIT);
    return `${first}… See ${logName} for details.`;
}
