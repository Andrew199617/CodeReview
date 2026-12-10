import { useContext } from 'react';
import { FormContext } from '#SRC/Features/form/FormContext.js';

/** @description Renders a controlled path/name field with the latest suggested default. */
export function textField(name, label, form)
{
    const { state, change, blur } = form;

    return (
        <>
            <label htmlFor={name}>{label}</label>
            <input id={name} name={name} list={`${name}-options`} value={state.values[name]} onChange={change} onBlur={blur} required={true} />
            <datalist id={`${name}-options`}><option value={state.plan[name] || ''} /></datalist>
        </>
    );
}

/** @description Renders workspace paths, profile, and local seeding choices. */
export function WorkspaceFields()
{
    const form = useContext(FormContext);
    const { state, change, blur } = form;
    const profiles = new Set([ state.values.profile, ...state.plan.profileOptions || [] ]);

    return (
        <>
            <div className='fields'>
                {textField('destination', 'Destination stream or branch', form)}
                {textField('client', 'Client name', form)}
                {textField('root', 'Local folder', form)}
                <label htmlFor='profile'>VS Code profile</label>
                <select id='profile' name='profile' value={state.values.profile} onChange={change} onBlur={blur}>
                    <option value=''>Use current window profile</option>
                    {[...profiles].filter(Boolean).map(name => <option key={name} value={name}>{name}</option>)}
                </select>
                <label htmlFor='seedLocal'>Seed from local files</label>
                <input id='seedLocal' name='seedLocal' type='checkbox' checked={state.values.seedLocal} onChange={change} onBlur={blur} />
                <label htmlFor='seedDirectory'>Seed client root (optional)</label>
                <input id='seedDirectory' name='seedDirectory' value={state.values.seedDirectory} onChange={change} onBlur={blur} placeholder='Use the current source folders' />
                <label htmlFor='excludeUnsubmitted'>Exclude unsubmitted changes</label>
                <input id='excludeUnsubmitted' name='excludeUnsubmitted' type='checkbox' checked={state.values.excludeUnsubmitted} onChange={change} onBlur={blur} />
            </div>
            <p className='note'>Seeding copies only verified submitted content. Turning off Exclude unsubmitted changes also copies source edits, additions and deletions as pending feature work.</p>
        </>
    );
}

/** @description Renders editable command ordering and target folders. */
export function SetupTasks()
{
    const { state, change, blur, addTask } = useContext(FormContext);
    const scopes = state.plan.scopes || [];
    let location = 'Choose where each command runs in the new feature checkout.';
    let label = 'Selected commands (folder | command, one per line)';
    if(state.singleFolder)
    {
        location = `Commands run in the new feature’s ${scopes[0].name} folder: ${scopes[0].local}`;
        label = 'Selected commands (one per line)';
    }

    return (
        <section className='source-section'>
            <h2>Build and dependency setup</h2>
            <p className='note'>Choose a discovered command or enter your own. Commands run in the new feature after creation, in the order below.</p>
            <p className='note' id='taskLocation'>{location}</p>
            <div className='fields'>
                <label htmlFor='taskFolder' hidden={state.singleFolder}>Run in</label>
                <select id='taskFolder' value={state.values.taskFolder} onChange={change} onBlur={blur} hidden={state.singleFolder}>
                    {scopes.map(scope => <option key={scope.name} value={scope.name}>{scope.name}</option>)}
                </select>
                <label htmlFor='taskCommand'>Command</label>
                <input id='taskCommand' list='task-options' value={state.values.taskCommand} onChange={change} onBlur={blur} placeholder='For example: npm install' />
                <datalist id='task-options'>
                    {(state.plan.taskOptions || []).map(task => <option key={`${task.label}:${task.command}`} value={task.command}>{task.label}</option>)}
                </datalist>
            </div>
            <button type='button' id='addTask' onClick={addTask}>Add command</button>
            <label htmlFor='setupTasks'>{label}</label>
            <textarea id='setupTasks' name='setupTasks' value={state.values.setupTasks} onChange={change} onBlur={blur} />
        </section>
    );
}

/** @description Displays source metadata as text without interpreting server-provided markup. */
export function SourceDetails()
{
    const { state } = useContext(FormContext);
    let mode = 'Classic branch';
    if(state.plan.mode === 'stream') mode = 'Sparse development';
    if(state.plan.mode === 'tasks') mode = 'Task stream';

    return (
        <section id='sourceDetails' className='source-section' aria-labelledby='source-heading'>
            <h2 id='source-heading'>Source and file mappings</h2>
            {state.needsPreparation
                ? <p>Source details will appear after defaults load.</p>
                : (
                    <>
                        <dl className='source-details'>
                            <dt>Branch type</dt><dd>{mode}</dd>
                            <dt>Submitted baseline</dt><dd>{state.plan.baseline}</dd>
                            {state.plan.inheritParentPaths && <><dt>Files to sync</dt><dd>All paths inherited from the parent stream, including shared dependencies.</dd></>}
                            <dt>Integrate back into</dt><dd><code>{state.plan.sourceMain}</code></dd>
                        </dl>
                        <ul className='mappings'>
                            {(state.plan.scopes || []).map(scope => (
                                <li key={`${scope.source}:${scope.target}`} className='mapping'>
                                    <dl><dt>From</dt><dd><code>{scope.source}/...</code></dd><dt>To</dt><dd><code>{scope.target}/...</code></dd></dl>
                                </li>
                            ))}
                        </ul>
                    </>
                )}
        </section>
    );
}
