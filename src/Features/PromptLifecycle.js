/** @typedef {'progress' | 'started' | 'failed' | 'completed'} PromptLifecycleStateValue */

/**
 * @description Machine lifecycle states shared by prompt launchers and their progress watcher.
 * @enum {PromptLifecycleStateValue}
 */
export const PromptLifecycleState = Object.freeze({
    Progress: 'progress',
    Started: 'started',
    Failed: 'failed',
    Completed: 'completed'
});
