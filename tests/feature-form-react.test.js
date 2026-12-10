import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { JSDOM } from 'jsdom';
import { IMAGE_INPUT_MAX_BYTES, IMAGE_OUTPUT_TARGET_BYTES } from '#SRC/Features/Images/ImagePolicy.js';
import { featureFormHtml } from '#SRC/Features/FeatureWorkspaceForm.js';

/** @description Browser message payload property. */
const MESSAGE_CONTENT_FIELD = 'data';

/** @description Number of requests across prepare, review, and create. */
const COMPLETE_REQUEST_COUNT = 3;

/** @description Attachment count above the previous UI cap. */
const IMAGE_BATCH_COUNT = 6;

/** @description Reviewed setup for the actual bundled React UI. */
const plan = {
    name: 'sample', destination: '//streams/sample', client: 'sample-client', root: 'C:/features/sample', profile: 'C++',
    profileOptions: [ 'C++', 'Default' ], baseline: 252, mode: 'stream', sourceMain: '//streams/main',
    scopes: [{ name: 'project', source: '//streams/main/project', target: '//streams/sample/project', local: 'C:/features/sample/project' }]
};

/** @description Waits for an observable React render or browser file read. */
async function waitFor(predicate)
{
    const timeout = 2000;
    const interval = 10;
    const deadline = Date.now() + timeout;
    while(!predicate())
    {
        if(Date.now() > deadline) assert.fail('Timed out waiting for the React form.');
        await delay(interval);
    }
}

/** @description Mounts the production bundle in a browser DOM with the actual VS Code bridge contract. */
async function openForm(context, initial = plan, browserOptions = {})
{
    const messages = [];
    const browser = new JSDOM(featureFormHtml(initial), {
        runScripts: 'dangerously', pretendToBeVisual: true,
        beforeParse(window)
        {
            window.acquireVsCodeApi = () => browserOptions.bridge || { postMessage: message => messages.push(message) };
            browserOptions.initialize?.(window);
        }
    });

    context.after(() => browser.window.close());
    const { window } = browser;
    const { document } = window;
    await waitFor(() => document.getElementById('setup'));
    await delay(0);

    /** @description Changes a controlled input using the native setter and a real bubbling event. */
    function change(name, value)
    {
        const input = document.getElementById(name);
        const prototype = Object.getPrototypeOf(input);
        Object.getOwnPropertyDescriptor(prototype, 'value').set.call(input, value);
        input.dispatchEvent(new window.Event(input.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
    }

    /** @description Delivers a structured extension response. */
    function receive(message)
    {
        window.dispatchEvent(new window.MessageEvent('message', { [MESSAGE_CONTENT_FIELD]: message }));
    }

    /** @description Submits through the actual button and native required-field validation. */
    function submit()
    {
        document.getElementById('submit').click();
    }

    return { window, document, messages, change, receive, submit };
}

test('React renders reviewed fields, profile choices, single-folder commands, and escaped values', async context =>
{
    const form = await openForm(context, { ...plan, name: '<img src=x onerror=alert(1)>', setupTasks: [{ folder: 'project', command: 'npm test' }] });
    assert.equal(form.document.querySelector('input#name').value, '<img src=x onerror=alert(1)>');
    assert.equal(form.document.querySelector('input#name').labels[0].textContent, 'Feature name');
    assert.equal(form.document.querySelector('#profile').value, 'C++');
    assert.equal(form.document.querySelector('#setupTasks').value, 'npm test');
    assert.match(form.document.querySelector('#sourceDetails').textContent, /Submitted baseline252/u);
    assert.equal(form.document.querySelectorAll('img').length, 0);
    form.submit();
    await waitFor(() => form.messages.length);
    assert.equal(form.messages[0].action, 'create');
    assert.deepEqual(JSON.parse(JSON.stringify(form.messages[0].values.setupTasks)), [{ folder: 'project', command: 'npm test', label: 'npm test' }]);
});

test('name-first preparation preserves edits and focus, defers untouched focused defaults, then reviews before creating', async context =>
{
    const form = await openForm(context, null);
    form.change('name', 'sample');
    await delay(0);
    assert.equal(form.document.getElementById('setup').checkValidity(), true);
    form.submit();
    await waitFor(() => form.messages.length);
    assert.equal(form.messages[0].action, 'prepare');
    await waitFor(() => !form.document.getElementById('details').hidden);
    form.change('client', 'my-client');
    const root = form.document.getElementById('root');
    root.focus();
    await delay(0);
    form.receive({ prepared: plan });
    await waitFor(() => !form.document.getElementById('submit').disabled);
    assert.equal(form.document.activeElement, root);
    assert.equal(root.value, '');
    assert.equal(form.document.getElementById('client').value, 'my-client');
    assert.equal(form.document.getElementById('destination').value, plan.destination);
    root.blur();
    await waitFor(() => root.value === plan.root);
    assert.equal(form.document.getElementById('submit').textContent, 'Review changes');
    form.submit();
    await waitFor(() => form.messages.length === 2);
    assert.equal(form.messages[1].action, 'review');
    const reviewed = { ...plan, ...form.messages[1].values };
    form.receive({ reviewed, notice: 'Setup reviewed.' });
    await waitFor(() => form.document.getElementById('submit').textContent === 'Create and Open');
    form.submit();
    await waitFor(() => form.messages.length === COMPLETE_REQUEST_COUNT);
    assert.equal(form.messages[2].action, 'create');
});

test('editing a focused field after defaults arrive wins over the deferred default', async context =>
{
    const form = await openForm(context, null);
    form.change('name', 'sample');
    await delay(0);
    form.submit();
    await waitFor(() => form.messages.length);
    const root = form.document.getElementById('root');
    root.focus();
    form.receive({ prepared: plan });
    await waitFor(() => !form.document.getElementById('submit').disabled);
    form.change('root', 'C:/custom');
    root.blur();
    await delay(0);
    assert.equal(root.value, 'C:/custom');
});

test('failed delivery and server errors restore controls, and cancellation stays available while busy', async context =>
{
    const broken = await openForm(context, plan, { bridge: { postMessage()
    {
        throw new Error('Message delivery failed');
    } } });

    broken.submit();
    await waitFor(() => broken.document.getElementById('status').textContent.includes('Message delivery failed'));
    assert.equal(broken.document.getElementById('submit').disabled, false);
    assert.equal(broken.document.getElementById('spinner').hidden, true);
    const form = await openForm(context);
    form.submit();
    await waitFor(() => form.messages.length);
    assert.equal(form.document.getElementById('cancel').disabled, false);
    form.receive({ error: 'Perforce unavailable' });
    await waitFor(() => !form.document.getElementById('submit').disabled);
    assert.match(form.document.getElementById('status').textContent, /Perforce unavailable/u);
    form.submit();
    await waitFor(() => form.messages.length === 2);
    form.document.getElementById('cancel').click();
    assert.equal(form.messages.at(-1).action, 'cancel');
});

test('failed preparation retries and multi-folder tasks retain their selected destination', async context =>
{
    const form = await openForm(context, null);
    form.change('name', 'sample');
    await delay(0);
    form.submit();
    await waitFor(() => form.messages.length);
    form.receive({ error: 'Try again' });
    await waitFor(() => !form.document.getElementById('submit').disabled);
    assert.equal(form.document.getElementById('submit').textContent, 'Retry loading defaults');
    form.submit();
    await waitFor(() => form.messages.length === 2);
    form.receive({ prepared: { ...plan, scopes: [ ...plan.scopes, { name: 'other', source: '//other', target: '//new', local: 'C:/other' } ] } });
    await waitFor(() => !form.document.getElementById('submit').disabled);
    form.change('taskFolder', 'other');
    form.change('taskCommand', 'npm test');
    await delay(0);
    form.document.getElementById('addTask').click();
    await waitFor(() => form.document.getElementById('setupTasks').value === 'other | npm test');
    form.document.getElementById('save').click();
    await waitFor(() => form.messages.length === COMPLETE_REQUEST_COUNT);
    assert.equal(form.messages[2].action, 'save');
    assert.equal(form.messages[2].values.setupTasks[0].folder, 'other');
});

test('pasted images render removable previews, require a prompt, and preserve ordinary text paste', async context =>
{
    const form = await openForm(context, { ...plan, promptOnly: true });
    const composer = form.document.getElementById('codexComposer');
    const textPaste = new form.window.Event('paste', { bubbles: true, cancelable: true });
    composer.dispatchEvent(textPaste);
    assert.equal(textPaste.defaultPrevented, false);
    const paste = new form.window.Event('paste', { bubbles: true, cancelable: true });
    const image = new form.window.File(['image bytes'], 'screenshot.png', { type: 'image/png' });
    Object.defineProperty(paste, 'clipboardData', { value: { items: [{ kind: 'file', type: 'image/png', getAsFile: () => image }] } });
    composer.dispatchEvent(paste);
    assert.equal(paste.defaultPrevented, true);
    await waitFor(() => form.document.querySelector('#imageAttachments img'));
    assert.equal(form.document.querySelector('#imageAttachments img').alt, 'screenshot.png');
    form.submit();
    await waitFor(() => form.document.getElementById('status').textContent.includes('Enter a prompt'));
    assert.equal(form.messages.length, 0);
    form.document.querySelector('#imageAttachments button').click();
    await waitFor(() => !form.document.querySelector('#imageAttachments img'));
    composer.dispatchEvent(paste);
    await waitFor(() => form.document.querySelector('#imageAttachments img'));
    form.change('codexPrompt', 'Build this menu');
    form.change('codexApprovalMode', 'approve-for-me');
    await delay(0);
    form.submit();
    await waitFor(() => form.messages.length);
    assert.equal(form.messages[0].action, 'prompt');
    assert.equal(form.messages[0].values.codexPrompt, 'Build this menu');
    assert.equal(form.messages[0].values.codexApprovalMode, 'approve-for-me');
    assert.match(form.messages[0].values.codexImages[0].data, /^data:image\/png;base64,/u);
    assert.equal(form.document.getElementById('destination'), null);
});

/** @description Selects browser files through the production input event. */
function selectImages(form, files)
{
    const input = form.document.getElementById('imageFiles');
    Object.defineProperty(input, 'files', { configurable: true, value: files });
    input.dispatchEvent(new form.window.Event('change', { bubbles: true }));
    assert.equal(input.value, '');
}

/** @description Reads the attachment feedback displayed by the production composer. */
function attachmentStatus(form)
{
    return form.document.getElementById('attachmentStatus').textContent;
}

test('files above the old size and count caps read sequentially and submit their originals', async context =>
{
    let activeReaders = 0;
    let maximumReaders = 0;
    const readOrder = [];

    /** @description Tracks real browser file reads without changing their contents. */
    function trackReads(window)
    {
        const readAsDataURL = window.FileReader.prototype.readAsDataURL;
        window.FileReader.prototype.readAsDataURL = function readTrackedImage(file)
        {
            activeReaders++;
            maximumReaders = Math.max(maximumReaders, activeReaders);
            readOrder.push(file.name);
            this.addEventListener('loadend', () => activeReaders--, { once: true });
            readAsDataURL.call(this, file);
        };
    }

    const form = await openForm(context, { ...plan, promptOnly: true }, { initialize: trackReads });
    assert.match(form.document.getElementById('codexComposer').textContent, /Large images are automatically prepared as smaller copies when Codex starts\. Originals are preserved\./u);
    const files = Array.from({ length: IMAGE_BATCH_COUNT }, (_, i) =>
    {
        const file = new form.window.File([`original image ${i}`], `image-${i}.png`, { type: 'image/png' });
        Object.defineProperty(file, 'size', { configurable: true, value: IMAGE_OUTPUT_TARGET_BYTES + 1 });
        return file;
    });

    Object.defineProperty(files[0], 'size', { configurable: true, value: IMAGE_INPUT_MAX_BYTES });
    selectImages(form, files);
    await waitFor(() => form.document.querySelectorAll('#imageAttachments img').length === IMAGE_BATCH_COUNT);
    assert.equal(maximumReaders, 1);
    assert.deepEqual(readOrder, files.map(file => file.name));
    selectImages(form, [files[0]]);
    await waitFor(() => attachmentStatus(form).includes('already-attached'));
    assert.equal(form.document.querySelectorAll('#imageAttachments img').length, IMAGE_BATCH_COUNT);
    form.document.querySelector('#imageAttachments button').click();
    await waitFor(() => form.document.querySelectorAll('#imageAttachments img').length === IMAGE_BATCH_COUNT - 1);
    selectImages(form, [files[0]]);
    await waitFor(() => form.document.querySelectorAll('#imageAttachments img').length === IMAGE_BATCH_COUNT);
    form.change('codexPrompt', 'Use these originals');
    await delay(0);
    form.submit();
    await waitFor(() => form.messages.length);
    const images = JSON.parse(JSON.stringify(form.messages[0].values.codexImages));
    for(let i = 0; i < IMAGE_BATCH_COUNT; i++)
    {
        const image = images.find(attachment => attachment.name === files[i].name);
        assert.deepEqual(Object.keys(image).sort(), [ 'data', 'name' ]);
        assert.equal(image[MESSAGE_CONTENT_FIELD], `data:image/png;base64,${Buffer.from(`original image ${i}`).toString('base64')}`);
    }
});

test('invalid files and the input safeguard name the file and preserve previous attachments', async context =>
{
    const form = await openForm(context);
    const retained = new form.window.File(['original'], 'retained.png', { type: 'image/png' });
    selectImages(form, [retained]);
    await waitFor(() => form.document.querySelector('#imageAttachments img'));
    const invalid = new form.window.File(['text'], 'file.txt', { type: 'text/plain' });
    const valid = new form.window.File(['next'], 'next.webp', { type: 'image/webp' });
    selectImages(form, [ valid, invalid ]);
    await waitFor(() => attachmentStatus(form).includes('file.txt'));
    assert.match(attachmentStatus(form), /Use a PNG, JPEG, or WebP image\./u);
    assert.match(attachmentStatus(form), /No images from this selection were added\./u);
    const oversized = new form.window.File(['png'], 'too-large.png', { type: 'image/png' });
    Object.defineProperty(oversized, 'size', { value: IMAGE_INPUT_MAX_BYTES + 1 });
    selectImages(form, [ valid, oversized ]);
    await waitFor(() => attachmentStatus(form).includes('too-large.png'));
    assert.match(attachmentStatus(form), /100 MiB input safeguard/u);
    assert.match(attachmentStatus(form), /Export a smaller PNG, JPEG, or WebP copy/u);
    assert.equal(form.document.querySelectorAll('#imageAttachments img').length, 1);
    assert.equal(form.document.querySelector('#imageAttachments img').alt, 'retained.png');
    assert.equal(form.document.getElementById('attachImage').disabled, false);
    selectImages(form, [valid]);
    await waitFor(() => form.document.querySelectorAll('#imageAttachments img').length === 2);
});

test('read errors and aborts reject the whole selection with file-specific retry feedback', async context =>
{
    /** @description Simulates file read failures while keeping successful reads real. */
    function failReads(window)
    {
        const readAsDataURL = window.FileReader.prototype.readAsDataURL;
        window.FileReader.prototype.readAsDataURL = function readTestImage(file)
        {
            if(file.name === 'unreadable.png' || file.name === 'canceled.png')
            {
                let event = 'error';
                if(file.name === 'canceled.png') event = 'abort';
                window.setTimeout(() => this.dispatchEvent(new window.Event(event)), 0);

                return;
            }

            readAsDataURL.call(this, file);
        };
    }

    const form = await openForm(context, plan, { initialize: failReads });
    const valid = new form.window.File(['jpeg'], 'valid.jpg', { type: 'image/jpeg' });
    const unreadable = new form.window.File(['bad'], 'unreadable.png', { type: 'image/png' });
    selectImages(form, [ valid, unreadable ]);
    await waitFor(() => attachmentStatus(form).includes('Unable to read unreadable.png'));
    assert.match(attachmentStatus(form), /Choose the file again\. No images from this selection were added\./u);
    assert.equal(form.document.querySelectorAll('#imageAttachments img').length, 0);
    const canceled = new form.window.File(['cancel'], 'canceled.png', { type: 'image/png' });
    selectImages(form, [canceled]);
    await waitFor(() => attachmentStatus(form).includes('Reading canceled.png was canceled'));
    assert.equal(form.document.getElementById('attachImage').disabled, false);
    selectImages(form, [valid]);
    await waitFor(() => form.document.querySelector('#imageAttachments img'));
    assert.equal(form.document.querySelector('#imageAttachments img').alt, 'valid.jpg');
});
