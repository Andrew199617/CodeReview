/**
 * @description Validates the saved Codex permission selection, defaulting older features to manual approval.
 * @param {string} [mode] Selected permission mode.
 * @returns {string} Supported permission mode.
 */
export function validateCodexApprovalMode(mode = 'ask')
{
    if(mode !== 'ask' && mode !== 'approve-for-me' && mode !== 'full-access')
    {
        throw new Error('Choose Ask for approval, Approve for me, or Full access for Codex.');
    }

    return mode;
}

/**
 * @description Maps the selected permission mode to explicit Codex CLI options.
 * @param {string} [mode] Selected permission mode.
 * @returns {string[]} Literal CLI arguments.
 */
export function codexPermissionArgs(mode)
{
    const selection = validateCodexApprovalMode(mode);
    if(selection === 'full-access')
    {
        return ['--dangerously-bypass-approvals-and-sandbox'];
    }

    if(selection === 'approve-for-me')
    {
        return ['--approve-for-me'];
    }

    return [ '--sandbox', 'workspace-write', '--ask-for-approval', 'on-request', '--config', 'approvals_reviewer="user"' ];
}
