/**
 * @description Reads an optional file result while preserving errors other than a missing path.
 * @param {Promise<unknown>} operation Filesystem operation already in progress.
 * @param {unknown} fallback Value returned for a missing path.
 * @returns {Promise<unknown>} Operation result or the missing-file fallback.
 */
export async function ignoreMissingFile(operation, fallback)
{
    try
    {
        return await operation;
    }
    catch(error)
    {
        if(error.code !== 'ENOENT')
        {
            throw error;
        }

        return fallback;
    }
}

/**
 * @description Settles a best-effort operation with its caller's explicit fallback.
 * @param {Promise<unknown>} operation Optional operation already in progress.
 * @param {unknown} fallback Value returned when the operation fails.
 * @returns {Promise<unknown>} Operation result or fallback.
 */
export async function ignoreFailure(operation, fallback)
{
    try
    {
        return await operation;
    }
    catch
    {
        return fallback;
    }
}
