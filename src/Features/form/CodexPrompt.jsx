import { IMAGE_INPUT_MAX_BYTES, IMAGE_SUPPORTED_MIME_TYPES } from '#SRC/Features/Images/ImagePolicy.js';
import { FormContext } from '#SRC/Features/form/FormContext.js';
import { useCallback, useContext, useRef } from 'react';

/** @description Image property retained by the extension protocol. */
const IMAGE_CONTENT_FIELD = 'data';

/** @description Attachment format and input instructions. */
const ATTACHMENT_HELP = 'Paste a screenshot into the prompt with Ctrl+V, or attach an image. PNG, JPEG, or WebP.';

/** @description Reads a supported browser file into the extension image format. */
function readImage(file)
{
    const name = file.name || 'Screenshot.png';
    return new Promise((resolve, reject) =>
    {
        const reader = new FileReader();
        reader.onload = () => resolve({ name: name, [IMAGE_CONTENT_FIELD]: reader.result });
        reader.onerror = () => reject(new Error(`Unable to read ${name}. Choose the file again.`));
        reader.onabort = () => reject(new Error(`Reading ${name} was canceled. Choose the file again.`));
        reader.readAsDataURL(file);
    });
}

/** @description Provides paste/file image attachments with validation and removable previews. */
function useAttachments(form)
{
    const { state, dispatch, edit } = form;
    const fileInput = useRef(null);
    const loading = useRef(false);

    /** @description Releases the image import guard after the active batch finishes. */
    function finishLoading()
    {
        loading.current = false;
    }

    const attach = useCallback(async files =>
    {
        if(loading.current)
        {
            dispatch({ type: 'imagesLoading', loading: true, message: 'This selection was not added. Wait for the images to finish loading, then attach it again.' });

            return;
        }

        if(state.busy && !state.preparing)
        {
            dispatch({ type: 'imagesLoading', loading: false, message: 'This selection was not added. Wait for the current request to finish, then attach it again.' });

            return;
        }

        loading.current = true;
        dispatch({ type: 'imagesLoading', loading: true });
        try
        {
            for(const file of files)
            {
                const name = file.name || 'Screenshot.png';
                if(!IMAGE_SUPPORTED_MIME_TYPES.includes(file.type))
                {
                    throw new Error(`Cannot attach ${name}. Use a PNG, JPEG, or WebP image.`);
                }

                if(file.size > IMAGE_INPUT_MAX_BYTES)
                {
                    throw new Error(`Cannot attach ${name}: it exceeds the ${IMAGE_INPUT_MAX_BYTES / 1024 / 1024} MiB input safeguard. Export a smaller PNG, JPEG, or WebP copy and attach it again.`);
                }
            }

            const incoming = [];
            for(const file of files)
            {
                incoming.push(await readImage(file));
            }

            const images = [...state.values.codexImages];
            let duplicateCount = 0;
            for(const image of incoming)
            {
                if(images.some(existing => existing[IMAGE_CONTENT_FIELD] === image[IMAGE_CONTENT_FIELD]))
                {
                    duplicateCount++;
                }
                else
                {
                    images.push(image);
                }
            }

            let message = `${images.length} image(s) attached.`;
            if(duplicateCount) message += ` ${duplicateCount} already-attached image(s) skipped.`;

            edit('codexImages', images);
            dispatch({ type: 'imagesLoading', loading: false, message: message });
        }
        catch(error)
        {
            dispatch({ type: 'imagesLoading', loading: false, message: `${error.message} No images from this selection were added.` });
        }
        finally
        {
            finishLoading();
        }
    }, [ state, dispatch, edit ]);

    const choose = useCallback(() => fileInput.current.click(), []);
    const filesChanged = useCallback(event =>
    {
        const files = Array.from(event.target.files || []);
        event.target.value = '';
        void attach(files);
    }, [attach]);

    const paste = useCallback(event =>
    {
        const files = Array.from(event.clipboardData?.items || [])
            .filter(item => item.kind === 'file' && item.type.startsWith('image/'))
            .map(item => item.getAsFile())
            .filter(Boolean);

        if(!files.length)
        {
            return;
        }

        event.preventDefault();
        void attach(files);
    }, [attach]);

    const remove = useCallback(event =>
    {
        const name = event.currentTarget.getAttribute('data-image');
        edit('codexImages', state.values.codexImages.filter(image => image[IMAGE_CONTENT_FIELD] !== name));
    }, [ state.values.codexImages, edit ]);

    return { fileInput, choose, filesChanged, paste, remove };
}

/** @description Renders the prompt, permission choice, and image composer. */
export function CodexPrompt()
{
    const form = useContext(FormContext);
    const { state, change, blur } = form;
    const attachments = useAttachments(form);
    let introduction = 'Optional. After setup commands finish successfully, start Codex in the new feature window with this prompt.';
    if(state.promptOnly) introduction = 'Start a new Codex session in this feature workspace with your prompt and images.';

    return (
        <section id='codexSection' className='source-section'>
            <h2>Start with Codex</h2>
            <p className='note'>{introduction} Startup progress and errors stay in the progress view. If needed, sign in through the Codex terminal. Requires Node.js, Codex CLI, and CodeReview in the feature window.</p>
            <label htmlFor='codexApprovalMode'>Approvals</label>
            <select id='codexApprovalMode' name='codexApprovalMode' value={state.values.codexApprovalMode} onChange={change} onBlur={blur} aria-describedby='codexApprovalHelp'>
                <option value='ask'>Ask for approval</option>
                <option value='approve-for-me'>Approve for me</option>
                <option value='full-access'>Full access</option>
            </select>
            <p className='note' id='codexApprovalHelp'>Ask for approval keeps work inside the workspace and asks you before going beyond it. Approve for me uses automatic review. Full access removes sandbox restrictions and approval prompts.</p>
            <div id='codexComposer' onPaste={attachments.paste}>
                <label htmlFor='codexPrompt'>What should Codex work on?</label>
                <div id='imageAttachments' className='image-attachments' aria-label='Attached images'>
                    {state.values.codexImages.map(image => (
                        <div className='image-attachment' key={image[IMAGE_CONTENT_FIELD]}>
                            <img src={image[IMAGE_CONTENT_FIELD]} alt={image.name} />
                            <span>{image.name}</span>
                            <button type='button' data-image={image[IMAGE_CONTENT_FIELD]} onClick={attachments.remove} disabled={state.imagesLoading} aria-label={`Remove ${image.name}`}>Remove</button>
                        </div>
                    ))}
                </div>
                <button type='button' id='attachImage' onClick={attachments.choose} disabled={state.imagesLoading}>Attach image…</button>
                <input type='file' id='imageFiles' ref={attachments.fileInput} accept='image/png,image/jpeg,image/webp' multiple={true} hidden={true} onChange={attachments.filesChanged} />
                <p className='note' id='attachmentStatus' role='status'>{state.attachmentStatus || ATTACHMENT_HELP}</p>
                <p className='note'>Large images are automatically prepared as smaller copies when Codex starts. Originals are preserved.</p>
                <textarea id='codexPrompt' name='codexPrompt' value={state.values.codexPrompt} onChange={change} onBlur={blur} placeholder='Describe the feature you want to build…' />
            </div>
        </section>
    );
}
