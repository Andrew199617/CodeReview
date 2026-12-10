/** @description Converts a plan into editable form values. */
export function planValues(plan = {}, singleFolder = false)
{
    return {
        name: plan.name || '', destination: plan.destination || '', client: plan.client || '', root: plan.root || '',
        profile: plan.profile || '', seedLocal: Boolean(plan.seedLocal), seedDirectory: plan.seedDirectory || '',
        excludeUnsubmitted: plan.excludeUnsubmitted !== false,
        codexPrompt: plan.codexPrompt || '', codexApprovalMode: plan.codexApprovalMode || 'ask',
        codexImages: plan.codexImages || [], taskFolder: plan.scopes?.[0]?.name || '', taskCommand: '',
        setupTasks: (plan.setupTasks || []).map(task =>
        {
            if(singleFolder)
            {
                return task.command;
            }

            return `${task.folder} | ${task.command}`;
        })
            .join('\n')
    };
}

/** @description Initializes form state for name entry, reviewed setup, or a prompt. */
export function initialState(bootstrap)
{
    const plan = bootstrap.plan || {};
    const singleFolder = plan.scopes?.length === 1;

    return {
        plan, singleFolder, values: planValues(plan, singleFolder),
        initial: !bootstrap.plan, needsPreparation: !bootstrap.plan, promptOnly: Boolean(plan.promptOnly),
        dirty: false, busy: false, preparing: false, imagesLoading: false,
        edited: {}, pending: {}, status: bootstrap.notice || '', error: false, attachmentStatus: ''
    };
}

/** @description Applies background defaults only to untouched fields, deferring the focused field until blur. */
function preparedState(state, action)
{
    const defaults = planValues(action.plan, state.singleFolder);
    const values = { ...state.values };
    const pending = {};
    for(const [ name, value ] of Object.entries(defaults))
    {
        if(state.edited[name])
        {
            continue;
        }

        if(name === action.focused)
        {
            pending[name] = value;
        }
        else
        {
            values[name] = value;
        }
    }

    return { ...state, plan: action.plan, values, pending, initial: false, preparing: false, busy: false,
        needsPreparation: false, dirty: true, error: false, status: 'Defaults loaded. Review your changes.' };
}

/** @description Updates the form without replacing its DOM or losing user edits. */
export function formReducer(state, action)
{
    switch(action.type)
    {
        case 'edit':
            return { ...state, values: { ...state.values, [action.name]: action.value },
                edited: { ...state.edited, [action.name]: true }, dirty: true, error: false };
        case 'blur':
        {
            const pending = { ...state.pending };
            const values = { ...state.values };
            if(Object.hasOwn(pending, action.name) && !state.edited[action.name]) values[action.name] = pending[action.name];
            delete pending[action.name];

            return { ...state, pending, values };
        }

        case 'prepared':
            return preparedState(state, action);
        case 'reviewed':
            return { ...state, plan: action.plan, values: planValues(action.plan, state.singleFolder),
                edited: {}, pending: {}, dirty: false, busy: false, error: false, status: action.notice };
        case 'request':
        {
            const edited = { ...state.edited };
            if(state.initial) delete edited.name;

            return { ...state, edited, initial: false, busy: true, preparing: action.action === 'prepare',
                error: false, status: 'Sending request…' };
        }

        case 'error':
            return { ...state, busy: false, preparing: false, error: true, status: action.message };
        case 'status':
            return { ...state, status: action.message };
        case 'imagesLoading':
            return { ...state, imagesLoading: action.loading, attachmentStatus: action.message || '' };
        default:
            return state;
    }
}

/** @description Serializes setup commands and controlled fields for extension validation. */
export function requestValues(state)
{
    const values = { ...state.values };
    values.setupTasks = values.setupTasks.split('\n')
        .filter(line => line.trim())
        .map(line =>
        {
            let folder = values.taskFolder;
            let command = line.trim();
            if(!state.singleFolder)
            {
                const separator = line.indexOf('|');
                folder = separator < 0 ? '' : line.slice(0, separator).trim();
                command = separator < 0 ? line.trim() : line.slice(separator + 1).trim();
            }

            return { folder, command, label: command };
        });

    delete values.taskFolder;
    delete values.taskCommand;

    return values;
}

/** @description Chooses the next step and its user-facing button label. */
export function nextAction(state)
{
    if(state.promptOnly)
    {
        return { action: 'prompt', label: 'Send prompt' };
    }

    if(state.preparing)
    {
        return { action: 'prepare', label: 'Loading defaults…' };
    }

    if(state.needsPreparation)
    {
        return { action: 'prepare', label: state.initial ? 'Continue' : 'Retry loading defaults' };
    }

    if(state.dirty)
    {
        return { action: 'review', label: 'Review changes' };
    }

    return { action: 'create', label: 'Create and Open' };
}
