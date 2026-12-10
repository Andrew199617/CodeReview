import { useCallback, useEffect, useReducer, useRef } from 'react';
import { formReducer, initialState, nextAction, requestValues } from '#SRC/Features/form/formState.js';

/** @description Time before reporting a delayed extension response. */
const RESPONSE_TIMEOUT_MS = 15000;

/** @description Owns editable values, background defaults, and the VS Code request lifecycle. */
export function useFeatureForm(bootstrap)
{
    const [ state, dispatch ] = useReducer(formReducer, bootstrap, initialState);
    const bridge = useRef(null);
    const timer = useRef(null);
    const requestPending = useRef(false);
    const stopWaiting = useCallback(() =>
    {
        clearTimeout(timer.current);
        requestPending.current = false;
    }, []);

    const showError = useCallback(error =>
    {
        stopWaiting();
        dispatch({ type: 'error', message: error?.message || String(error) });
    }, [stopWaiting]);

    useEffect(() =>
    {
        bridge.current = acquireVsCodeApi();

        /** @description Receives structured updates while retaining the active input and its selection. */
        function receive(event)
        {
            const message = event.data;
            if(message.prepared)
            {
                stopWaiting();
                dispatch({ type: 'prepared', plan: message.prepared, focused: document.activeElement?.id });
            }
            else if(message.reviewed)
            {
                stopWaiting();
                dispatch({ type: 'reviewed', plan: message.reviewed, notice: message.notice });
            }
            else if(message.error)
            {
                showError(message.error);
            }
            else if(message.status)
            {
                dispatch({ type: 'status', message: message.status });
            }
        }

        /** @description Reports an unexpected client error through the form status. */
        function onError(event)
        {
            showError(event.error || event.reason || event.message || 'The form encountered an unexpected error.');
        }

        window.addEventListener('message', receive);
        window.addEventListener('error', onError);
        window.addEventListener('unhandledrejection', onError);

        return () =>
        {
            stopWaiting();
            window.removeEventListener('message', receive);
            window.removeEventListener('error', onError);
            window.removeEventListener('unhandledrejection', onError);
        };
    }, [ showError, stopWaiting ]);

    const edit = useCallback((name, value) => dispatch({ type: 'edit', name, value }), []);
    const change = useCallback(event =>
    {
        const input = event.target;
        edit(input.id, input.type === 'checkbox' ? input.checked : input.value);
    }, [edit]);

    const blur = useCallback(event => dispatch({ type: 'blur', name: event.target.id }), []);
    const send = useCallback(action =>
    {
        if(requestPending.current)
        {
            return;
        }

        if(state.imagesLoading)
        {
            showError('Wait for the images to finish loading.');

            return;
        }

        if((state.promptOnly || state.values.codexImages.length) && !state.values.codexPrompt.trim())
        {
            showError('Enter a prompt for Codex.');

            return;
        }

        requestPending.current = true;
        dispatch({ type: 'request', action });
        timer.current = setTimeout(() => dispatch({ type: 'status', message: 'Still waiting for the extension. You can cancel and try again.' }), RESPONSE_TIMEOUT_MS);
        try
        {
            bridge.current.postMessage({ action, values: requestValues(state) });
        }
        catch(error)
        {
            showError(error);
        }
    }, [ state, showError ]);

    const submit = useCallback(event =>
    {
        event.preventDefault();
        send(nextAction(state).action);
    }, [ state, send ]);

    const save = useCallback(() => send('save'), [send]);
    const cancel = useCallback(() =>
    {
        try
        {
            bridge.current.postMessage({ action: 'cancel' });
        }
        catch(error)
        {
            showError(error);
        }
    }, [showError]);

    const addTask = useCallback(() =>
    {
        const command = state.values.taskCommand.trim();
        if(!command)
        {
            return;
        }

        const line = state.singleFolder ? command : `${state.values.taskFolder} | ${command}`;
        edit('setupTasks', [ state.values.setupTasks.trim(), line ].filter(Boolean).join('\n'));
        edit('taskCommand', '');
    }, [ state, edit ]);

    return { state, dispatch, edit, change, blur, submit, save, cancel, addTask };
}
