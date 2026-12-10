import { CodexPrompt } from '#SRC/Features/form/CodexPrompt.jsx';
import { BootstrapContext, FormContext } from '#SRC/Features/form/FormContext.js';
import { nextAction } from '#SRC/Features/form/formState.js';
import { SetupTasks, SourceDetails, textField, WorkspaceFields } from '#SRC/Features/form/SetupSections.jsx';
import { useFeatureForm } from '#SRC/Features/form/useFeatureForm.js';
import { useContext } from 'react';

/** @description Separates full workspace setup from prompt-only mode. */
function FormDetails()
{
    const { state } = useContext(FormContext);

    return (
        <fieldset id='details' hidden={state.initial} disabled={state.initial}>
            {!state.promptOnly && <><WorkspaceFields /><SetupTasks /></>}
            <CodexPrompt />
            {!state.promptOnly && <SourceDetails />}
        </fieldset>
    );
}

/** @description Renders the controlled React form while keeping cancellation available during requests. */
export function FeatureForm()
{
    const bootstrap = useContext(BootstrapContext);
    const form = useFeatureForm(bootstrap);
    const { state, submit, save, cancel } = form;
    let introduction = 'Review the paths and choose how to prepare your feature.';

    if(state.initial) introduction = 'Enter a feature name to get started.';
    if(state.preparing) introduction = 'Loading defaults. You can start editing while they arrive.';

    const hideSave = state.initial || state.promptOnly;
    const disableSave = state.busy || state.needsPreparation || state.imagesLoading;

    return (
        <FormContext.Provider value={form}>
            <main>
                <h1>{state.promptOnly ? `Prompt with Codex: ${state.plan.name}` : 'Create feature workspace'}</h1>

                <div className='setup-notice' role='status' aria-live='polite' hidden={state.promptOnly}>
                    <span id='defaultsSpinner' className='spinner' hidden={!state.preparing} aria-hidden='true' />
                    <p id='introduction'>{introduction}</p>
                </div>

                <form id='setup' onSubmit={submit} noValidate={state.promptOnly || state.needsPreparation && !state.initial}>
                    <fieldset disabled={state.busy && !state.preparing}>
                        {!state.promptOnly && <div className='fields feature-name'>{textField('name', 'Feature name', form)}</div>}
                        <FormDetails />
                    </fieldset>
                    <div id='status' role='status' aria-live='polite' className={state.error ? 'error' : ''}>{state.status}</div>
                    <span id='spinner' className='spinner' hidden={!state.busy || state.preparing} aria-label='Loading' />
                    <div className='actions'>
                        <button id='submit' type='submit' disabled={state.busy || state.imagesLoading}>{nextAction(state).label}</button>
                        <button id='save' type='button' onClick={save} hidden={hideSave} disabled={disableSave}>Save defaults</button>
                        <button id='cancel' type='button' onClick={cancel}>Cancel</button>
                    </div>
                </form>
            </main>
        </FormContext.Provider>
    );
}
