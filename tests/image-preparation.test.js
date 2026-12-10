import test from 'node:test';
import assert from 'node:assert/strict';
import * as filesystem from 'node:fs/promises';
import path from 'node:path';
import { randomFillSync } from 'node:crypto';
import { registerHooks, syncBuiltinESMExports } from 'node:module';
import childProcess from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import sharp from 'sharp';
import { JSDOM } from 'jsdom';
import * as vscode from 'vscode';
import { CodexPromptAdapter } from '#SRC/Features/CodexPromptAdapter.js';
import { FeatureWorkspaceService } from '#SRC/Features/FeatureWorkspaceService.js';
import { featureFormHtml } from '#SRC/Features/FeatureWorkspaceForm.js';
import { IMAGE_CONTENT_FIELD, validateImageAttachments } from '#SRC/Features/Images/ImageValidation.js';
import { saveImageAttachments } from '#SRC/Features/Images/ImageAttachments.js';
import { prepareImageBytes } from '#SRC/Features/Images/ImagePreparation.js';
import { supportsImageRuntime, prepareConsoleImageBytes } from '#SRC/Features/Images/ImageRuntime.js';
import { IMAGE_DECODE_MAX_PIXELS, IMAGE_INPUT_MAX_BYTES, IMAGE_OUTPUT_TARGET_BYTES } from '#SRC/Features/Images/ImagePolicy.js';

/** @description Fixture dimensions produce a PNG larger than the preparation target without metadata padding. */
const FIXTURE_WIDTH = 2200;

/** @description Fixture height keeps runtime images below the decoder pixel safeguard. */
const FIXTURE_HEIGHT = 1600;

/** @description RGB channel count used for unpredictable image pixels. */
const RGB_CHANNEL_COUNT = 3;

/** @description RGBA channel count used to verify transparent image preparation. */
const RGBA_CHANNEL_COUNT = 4;

/** @description EXIF orientation that displays the source rotated clockwise. */
const ROTATED_ORIENTATION = 6;

/** @description Decoded bytes in the fixed PNG prefix used by boundary fixtures. */
const PNG_SIGNATURE_LENGTH = 8;

/** @description Conservative encoded input allowance matching the server's early guard. */
const ENCODED_SIZE_ALLOWANCE = 1.4;

/** @description Reflected CRC-32 polynomial used by PNG chunk checksums. */
const PNG_CRC_POLYNOMIAL = 0xedb88320;

/** @description Initial and final CRC-32 XOR value. */
const PNG_CRC_MASK = 0xffffffff;

/** @description Bits contributing to each byte of the PNG checksum. */
const BITS_PER_BYTE = 8;

/** @description Byte offset of the PNG IHDR dimensions. */
const PNG_WIDTH_OFFSET = 16;

/** @description Byte offset of the PNG IHDR height. */
const PNG_HEIGHT_OFFSET = 20;

/** @description Byte offset of the checksum following the PNG IHDR body. */
const PNG_IHDR_CHECKSUM_OFFSET = 29;

/** @description Byte offset of the PNG IHDR chunk type included in its checksum. */
const PNG_IHDR_TYPE_OFFSET = 12;

/** @description Exact bytes for a complete PNG supported by the production decoder. */
const TINY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADUlEQVQImWP4////fwAJ+wP9CNHoHgAAAABJRU5ErkJggg==', 'base64');

/** @description Two-frame transparent WebP with distinct red and blue frames. */
const TINY_ANIMATED_WEBP = Buffer.from('UklGRoQAAABXRUJQVlA4WAoAAAASAAAAAQAAAQAAQU5JTQYAAAD/////AABBTk1GKAAAAAAAAAAAAAEAAAEAAGQAAAJWUDhMDwAAAC8BQAAQBxD9jwIGIqL/AQBBTk1GKAAAAAAAAAAAAAEAAAEAAGQAAAJWUDhMDwAAAC8BQAAQBxDR/wIGIqL/AQA=', 'base64');

/** @description Complete two-frame PNG whose default red frame is exposed by the native PNG decoder. */
const TINY_ANIMATED_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACGFjVEwAAAACAAAAAPONk3AAAAAaZmNUTAAAAAAAAAABAAAAAQAAAAAAAAAAAAEACgAAWn8w0AAAAA1JREFUeJxj+M/A0AAABIEBgCxVzrAAAAAaZmNUTAAAAAEAAAABAAAAAQAAAAAAAAAAAAEACgAAwQzaBAAAABFmZEFUAAAAAnicY2Bg+N8AAAKDAYBQt1Z6AAAAAElFTkSuQmCC', 'base64');

/** @description RIFF bytes excluded from its size field and included in each chunk header. */
const RIFF_HEADER_BYTES = 8;

/** @description Offset of the RIFF file or chunk size field. */
const RIFF_SIZE_OFFSET = 4;

/** @description PNG chunk bytes containing the checksum after its body. */
const PNG_CHECKSUM_BYTES = 4;

/**
 * @description Builds the unchanged attachment protocol from a real encoded image.
 * @param {Buffer} bytes Complete encoded image.
 * @param {string} format Supported declared image format.
 * @returns {object} Original attachment record.
 */
function attachment(bytes, format)
{
    return { name: `fixture.${format}`, [IMAGE_CONTENT_FIELD]: `data:image/${format};base64,${bytes.toString('base64')}` };
}

/**
 * @description Creates a feature working folder without starting Codex or using Perforce.
 * @param {object[]} images Original attachment records.
 * @returns {Promise<object>} Feature record with an isolated image directory.
 */
async function imagePlan(images)
{
    const base = path.resolve('artifacts/tests');
    await filesystem.mkdir(base, { recursive: true });
    const root = await filesystem.mkdtemp(path.join(base, 'image-preparation-'));
    return { identifier: 'image-test', root: root, codexImages: images };
}

/**
 * @description Creates real high-entropy pixels that require preparation rather than only stripping padding.
 * @param {number} channels RGB or RGBA channels.
 * @returns {Buffer} Complete pixel buffer for runtime encoding.
 */
function noisyPixels(channels)
{
    return randomFillSync(Buffer.alloc(FIXTURE_WIDTH * FIXTURE_HEIGHT * channels));
}

/**
 * @description Checks proportional resizing within integer pixel rounding.
 * @param {object} source Original displayed dimensions.
 * @param {object} prepared Prepared displayed dimensions.
 * @returns {void} Verifies no crop or aspect-ratio change.
 */
function assertAspectRatio(source, prepared)
{
    const difference = Math.abs(prepared.width * source.height - prepared.height * source.width);
    assert.ok(difference <= source.width + source.height);
    assert.ok(prepared.width <= source.width);
    assert.ok(prepared.height <= source.height);
}

/**
 * @description Updates a PNG header's real checksum after changing its dimensions for an early pixel-limit test.
 * @param {Buffer} bytes PNG header bytes.
 * @returns {number} Unsigned CRC-32 checksum.
 */
function pngChecksum(bytes)
{
    let checksum = PNG_CRC_MASK;
    for(const byte of bytes)
    {
        checksum ^= byte;
        for(let i = 0; i < BITS_PER_BYTE; i++)
        {
            const shiftedChecksum = checksum >>> 1;
            if(checksum & 1)
            {
                checksum = shiftedChecksum ^ PNG_CRC_POLYNOMIAL;
            }
            else
            {
                checksum = shiftedChecksum;
            }
        }
    }

    return (checksum ^ PNG_CRC_MASK) >>> 0;
}

/**
 * @description Waits for a production form render or sequential browser file read.
 * @param {function(): boolean} predicate Observable form condition.
 * @returns {Promise<void>} Completes after the expected UI state is available.
 */
async function waitForForm(predicate)
{
    const timeoutMilliseconds = 5000;
    const deadline = Date.now() + timeoutMilliseconds;
    while(!predicate())
    {
        if(Date.now() > deadline)
        {
            assert.fail('Timed out waiting for the production attachment form.');
        }

        await delay(10);
    }
}

test('shared image storage uses the caller directory without requiring provider record fields', async () =>
{
    const plan = await imagePlan([]);
    const feature = { root: plan.root };
    const images = [attachment(TINY_PNG, 'png')];
    const originals = structuredClone(images);
    const directory = path.join(feature.root, 'artifacts', 'review-images');
    const [file] = await saveImageAttachments(images, feature, directory);
    assert.equal(path.dirname(file), directory);
    assert.deepEqual(await filesystem.readFile(file), TINY_PNG);
    assert.deepEqual(images, originals);
    assert.ok(feature.generatedFiles[path.relative(feature.root, file)]);
    assert.equal(feature.codexImages, undefined);
    const outside = path.resolve(feature.root, '..', 'outside-images');
    await assert.rejects(saveImageAttachments(images, feature, outside), /outside|escapes/i);
});

test('more than five attachments are validated and saved without dropping originals', async () =>
{
    const imageCount = 7;
    const images = Array.from({ length: imageCount }, (_, index) => ({ ...attachment(TINY_PNG, 'png'), name: `image-${index}.png` }));
    assert.equal(validateImageAttachments(images).length, imageCount);
    const plan = await imagePlan(images);
    const files = await saveImageAttachments(plan.codexImages, plan, plan.root);
    assert.equal(files.length, imageCount);
    assert.deepEqual(plan.codexImages, images);
    for(const file of files)
    {
        assert.deepEqual(await filesystem.readFile(file), TINY_PNG);
    }
});

test('an oversized screenshot is losslessly compressed at original dimensions and its original record is retained', async () =>
{
    const text = Buffer.from('<svg width="2200" height="1600"><text x="30" y="80" font-size="48" fill="black">Readable screenshot text 0123456789</text></svg>');
    const create = { width: FIXTURE_WIDTH, height: FIXTURE_HEIGHT, channels: RGBA_CHANNEL_COUNT, background: 'rgba(255, 255, 255, 0.5)' };
    const original = await sharp({ create }).composite([{ input: text }]).png({ compressionLevel: 0 }).toBuffer();
    assert.ok(original.length > IMAGE_OUTPUT_TARGET_BYTES);
    const image = attachment(original, 'png');
    const plan = await imagePlan([image]);
    const [file] = await saveImageAttachments(plan.codexImages, plan, plan.root);
    const prepared = await filesystem.readFile(file);
    assert.ok(prepared.length <= IMAGE_OUTPUT_TARGET_BYTES);
    assert.ok(prepared.length < original.length);
    assert.deepEqual(await sharp(prepared).raw().toBuffer(), await sharp(original).raw().toBuffer());
    assert.equal(plan.codexImages[0][IMAGE_CONTENT_FIELD], image[IMAGE_CONTENT_FIELD]);
    assert.deepEqual(await saveImageAttachments(plan.codexImages, plan, plan.root), [file]);
    await filesystem.writeFile(file, 'user-edited prepared copy');
    await assert.rejects(saveImageAttachments(plan.codexImages, plan, plan.root), /attachment file has changed/);
    assert.equal(await filesystem.readFile(file, 'utf8'), 'user-edited prepared copy');
});

test('a high-entropy oversized PNG is resized proportionally and remains a complete decodable PNG', async () =>
{
    const raw = { width: FIXTURE_WIDTH, height: FIXTURE_HEIGHT, channels: RGB_CHANNEL_COUNT };
    const original = await sharp(noisyPixels(RGB_CHANNEL_COUNT), { raw }).png({ compressionLevel: 0 }).toBuffer();
    assert.ok(original.length > IMAGE_OUTPUT_TARGET_BYTES);
    const prepared = await prepareImageBytes(original, 'png');
    assert.ok(prepared.length <= IMAGE_OUTPUT_TARGET_BYTES);
    const metadata = await sharp(prepared).metadata();
    assert.equal(metadata.format, 'png');
    assertAspectRatio(raw, metadata);
    assert.ok(metadata.width < raw.width);
    await sharp(prepared).stats();
});

test('oversized JPEG preparation applies orientation and preserves displayed aspect ratio', async () =>
{
    const jpegWidth = 3200;
    const jpegHeight = 2400;
    const raw = { width: jpegWidth, height: jpegHeight, channels: RGB_CHANNEL_COUNT };
    const pixels = randomFillSync(Buffer.alloc(jpegWidth * jpegHeight * RGB_CHANNEL_COUNT));
    const original = await sharp(pixels, { raw }).jpeg({ quality: 100, chromaSubsampling: '4:4:4' }).withMetadata({ orientation: ROTATED_ORIENTATION }).toBuffer();
    assert.ok(original.length > IMAGE_OUTPUT_TARGET_BYTES);
    const prepared = await prepareImageBytes(original, 'jpeg');
    assert.ok(prepared.length < original.length);
    const originalMetadata = await sharp(original).metadata();
    const metadata = await sharp(prepared).metadata();
    assert.equal(metadata.format, 'jpeg');
    assert.equal(metadata.orientation, undefined);
    assertAspectRatio(originalMetadata.autoOrient, metadata);
    assert.ok(metadata.height > metadata.width);
    await sharp(prepared).stats();
});

test('oversized WebP preparation retains alpha and the complete displayed image', async () =>
{
    const raw = { width: FIXTURE_WIDTH, height: FIXTURE_HEIGHT, channels: RGBA_CHANNEL_COUNT };
    const original = await sharp(noisyPixels(RGBA_CHANNEL_COUNT), { raw }).webp({ lossless: true }).toBuffer();
    assert.ok(original.length > IMAGE_OUTPUT_TARGET_BYTES);
    const prepared = await prepareImageBytes(original, 'webp');
    assert.ok(prepared.length <= IMAGE_OUTPUT_TARGET_BYTES);
    const metadata = await sharp(prepared).metadata();
    assert.equal(metadata.format, 'webp');
    assert.equal(metadata.hasAlpha, true);
    assertAspectRatio(raw, metadata);
    assert.equal((await sharp(prepared).stats()).isOpaque, false);
});

test('images at and just above the 10 MiB target pass synchronous input validation', () =>
{
    const prefix = TINY_PNG.subarray(0, PNG_SIGNATURE_LENGTH);
    for(const size of [ IMAGE_OUTPUT_TARGET_BYTES, IMAGE_OUTPUT_TARGET_BYTES + 1 ])
    {
        const bytes = Buffer.alloc(size);
        prefix.copy(bytes);
        assert.equal(validateImageAttachments([attachment(bytes, 'png')]).length, 1);
    }
});

test('corrupt supported images fail with the affected filename and a recovery action', async () =>
{
    const corruptImages = [
        attachment(TINY_PNG.subarray(0, PNG_SIGNATURE_LENGTH), 'png'),
        attachment(Buffer.from('ffd8ff', 'hex'), 'jpeg'),
        attachment(Buffer.from('524946460000000057454250', 'hex'), 'webp')
    ];

    for(const image of corruptImages)
    {
        const plan = await imagePlan([image]);
        await assert.rejects(saveImageAttachments(plan.codexImages, plan, plan.root), error => error.message.includes(image.name) && error.message.includes('Export a valid image'));
    }
});

test('input safeguards report the named image and invalid properties short-circuit safely', () =>
{
    assert.throws(() => validateImageAttachments(null), /must be a list/);
    for(const image of [ null, undefined, {}, { name: 1 }, { name: 'missing.png' }, { name: 'wrong.png', [IMAGE_CONTENT_FIELD]: null } ])
    {
        assert.throws(() => validateImageAttachments([image]), /Each image must have a name and image content/);
    }

    /** @description Detects payload access after an invalid attachment name. */
    function invalidImagePayload()
    {
        throw new Error('Invalid names must not read the payload.');
    }

    const image = { name: undefined };
    Object.defineProperty(image, IMAGE_CONTENT_FIELD, { get: invalidImagePayload });
    assert.throws(() => validateImageAttachments([image]), /Each image must have a name and image content/);
    const tooLarge = { name: 'too-large.png', [IMAGE_CONTENT_FIELD]: 'x'.repeat(IMAGE_INPUT_MAX_BYTES * ENCODED_SIZE_ALLOWANCE + 1) };
    assert.throws(() => validateImageAttachments([tooLarge]), /too-large.png:.*100 MiB input safeguard.*Export a smaller copy/);
});

test('native full-image decodes are serialized across simultaneous requests and failure releases the slot', async context =>
{
    let active = 0;
    let maximumActive = 0;
    const originalStats = sharp.prototype.stats;
    const observer = {
        /** @description Observes actual decode concurrency while retaining the production decoder. */
        async stats()
        {
            active++;
            maximumActive = Math.max(maximumActive, active);
            try
            {
                await delay(10);
                return await originalStats.call(this);
            }
            finally
            {
                active--;
            }
        }
    };

    context.mock.method(sharp.prototype, 'stats', observer.stats);
    const operations = [ prepareImageBytes(TINY_PNG.subarray(0, PNG_SIGNATURE_LENGTH), 'png'), prepareImageBytes(TINY_PNG, 'png'), prepareImageBytes(TINY_PNG, 'png') ];
    const results = await Promise.allSettled(operations);
    assert.equal(results[0].status, 'rejected');
    assert.equal(results[1].status, 'fulfilled');
    assert.equal(results[2].status, 'fulfilled');
    assert.equal(maximumActive, 1);
});

test('the exact 100 MiB input boundary is accepted and one byte above it has a named recovery diagnostic', () =>
{
    for(const size of [ IMAGE_INPUT_MAX_BYTES, IMAGE_INPUT_MAX_BYTES + 1 ])
    {
        const bytes = Buffer.alloc(size);
        TINY_PNG.subarray(0, PNG_SIGNATURE_LENGTH).copy(bytes);
        const image = attachment(bytes, 'png');
        if(size === IMAGE_INPUT_MAX_BYTES)
        {
            assert.equal(validateImageAttachments([image]).length, 1);
        }
        else
        {
            assert.throws(() => validateImageAttachments([image]), /fixture.png:.*100 MiB input safeguard.*Export a smaller copy/);
        }
    }
});

test('excessive decoded dimensions are rejected before full-image decoding with a named recovery action', async () =>
{
    const original = Buffer.from(TINY_PNG);
    const boundarySide = Math.sqrt(IMAGE_DECODE_MAX_PIXELS);
    original.writeUInt32BE(boundarySide, PNG_WIDTH_OFFSET);
    original.writeUInt32BE(boundarySide + 1, PNG_HEIGHT_OFFSET);
    const checksum = pngChecksum(original.subarray(PNG_IHDR_TYPE_OFFSET, PNG_IHDR_CHECKSUM_OFFSET));
    original.writeUInt32BE(checksum, PNG_IHDR_CHECKSUM_OFFSET);
    const image = attachment(original, 'png');
    const plan = await imagePlan([image]);
    await assert.rejects(saveImageAttachments(plan.codexImages, plan, plan.root), error =>
    {
        assert.ok(error.message.includes(image.name));
        assert.ok(error.message.includes('64 million pixels'));
        assert.ok(error.cause.message.includes('pixel limit'));
        return true;
    });
});

test('production UI originals become prepared file paths in mocked Codex startup without invoking Codex', async context =>
{
    const plan = await imagePlan([]);
    Object.assign(plan, { name: 'integration', state: 'ready', client: 'test-client', connection: {}, codexPrompt: 'Use all screenshots', codexApprovalMode: 'ask' });
    const messages = [];
    const browser = new JSDOM(featureFormHtml({ ...plan, promptOnly: true }), {
        runScripts: 'dangerously', pretendToBeVisual: true,
        beforeParse(window)
        {
            window.acquireVsCodeApi = () => ({ postMessage: message => messages.push(message) });
        }
    });

    const previousCreateTerminal = vscode.window.createTerminal;
    const previousOnClose = vscode.window.onDidCloseTerminal;
    let terminalOptions;
    let closing;
    let shown = false;
    let disposed = false;
    const terminal = {
        show()
        {
            shown = true;
        },
        exitStatus: { code: 0 }
    };

    context.after(async () =>
    {
        if(closing)
        {
            await closing(terminal);
        }

        vscode.window.createTerminal = previousCreateTerminal;
        vscode.window.onDidCloseTerminal = previousOnClose;
        browser.window.close();
    });

    vscode.window.createTerminal = options =>
    {
        terminalOptions = options;
        return terminal;
    };

    vscode.window.onDidCloseTerminal = handler =>
    {
        closing = handler;
        return {
            dispose()
            {
                disposed = true;
            }
        };
    };

    await waitForForm(() => browser.window.document.getElementById('imageFiles'));
    const files = [];
    const smallImageCount = 6;
    for(let i = 0; i < smallImageCount; i++)
    {
        const create = { width: 1, height: 1, channels: RGBA_CHANNEL_COUNT, background: `rgb(${i}, 0, 0)` };
        const bytes = await sharp({ create }).png().toBuffer();
        files.push(new browser.window.File([bytes], `small-${i}.png`, { type: 'image/png' }));
    }

    const create = { width: FIXTURE_WIDTH, height: FIXTURE_HEIGHT, channels: RGBA_CHANNEL_COUNT, background: 'rgba(255, 255, 255, 0.5)' };
    const original = await sharp({ create }).png({ compressionLevel: 0 }).toBuffer();
    assert.ok(original.length > IMAGE_OUTPUT_TARGET_BYTES);
    files.push(new browser.window.File([original], 'large-original.png', { type: 'image/png' }));
    const input = browser.window.document.getElementById('imageFiles');
    Object.defineProperty(input, 'files', { value: files });
    input.dispatchEvent(new browser.window.Event('change', { bubbles: true }));
    await waitForForm(() => browser.window.document.querySelectorAll('#imageAttachments img').length === files.length);
    await waitForForm(() => !browser.window.document.getElementById('submit').disabled);
    browser.window.document.getElementById('submit').click();
    await waitForForm(() => messages.length === 1);
    assert.equal(messages[0].action, 'prompt');
    const images = messages[0].values.codexImages;
    assert.equal(images.length, files.length);
    assert.equal(images.at(-1)[IMAGE_CONTENT_FIELD], attachment(original, 'png')[IMAGE_CONTENT_FIELD]);
    plan.codexImages = images;
    const service = new FeatureWorkspaceService(path.join(plan.root, 'registry'));
    await service.save(plan);
    const progress = { report() {}, finish() {} };
    await new CodexPromptAdapter(service).start(plan, { cwd: plan.root, progress });
    assert.equal(shown, true);
    assert.ok(terminalOptions.shellArgs.every(argument => !argument.includes('data:image')));
    const request = JSON.parse(await filesystem.readFile(terminalOptions.shellArgs[1], 'utf8'));
    assert.equal(request.images.length, files.length);
    for(const file of request.images)
    {
        assert.ok(path.isAbsolute(file));
        await sharp(await filesystem.readFile(file)).stats();
    }

    const prepared = await filesystem.readFile(request.images.at(-1));
    assert.ok(prepared.length <= IMAGE_OUTPUT_TARGET_BYTES);
    assert.deepEqual(await sharp(prepared).raw().toBuffer(), await sharp(original).raw().toBuffer());
    const savedRecord = JSON.parse(await filesystem.readFile(path.join(service.storage, `${plan.identifier}.json`), 'utf8'));
    assert.equal(savedRecord.codexImages.at(-1)[IMAGE_CONTENT_FIELD], attachment(original, 'png')[IMAGE_CONTENT_FIELD]);
    const completedStatus = { state: 'completed', message: 'Mock launch completed.' };
    await filesystem.writeFile(request.statusPath, `${JSON.stringify(completedStatus)}\r\n`);
    const closeTerminal = closing;
    closing = undefined;
    await closeTerminal(terminal);
    assert.equal(disposed, true);
});

test('animated WebP preparation retains every frame, alpha, timing, and loop count', async () =>
{
    assert.deepEqual(await prepareImageBytes(TINY_ANIMATED_WEBP, 'webp'), TINY_ANIMATED_WEBP);
    const chunkHeader = Buffer.alloc(RIFF_HEADER_BYTES);
    chunkHeader.write('JUNK', 'ascii');
    chunkHeader.writeUInt32LE(IMAGE_OUTPUT_TARGET_BYTES, RIFF_SIZE_OFFSET);
    const original = Buffer.concat([ TINY_ANIMATED_WEBP, chunkHeader, Buffer.alloc(IMAGE_OUTPUT_TARGET_BYTES) ]);
    original.writeUInt32LE(original.length - RIFF_HEADER_BYTES, RIFF_SIZE_OFFSET);
    assert.ok(original.length > IMAGE_OUTPUT_TARGET_BYTES);
    const prepared = await prepareImageBytes(original, 'webp');
    assert.ok(prepared.length <= IMAGE_OUTPUT_TARGET_BYTES);
    const before = await sharp(original, { animated: true }).metadata();
    const after = await sharp(prepared, { animated: true }).metadata();
    assert.equal(after.pages, before.pages);
    assert.equal(after.loop, before.loop);
    assert.deepEqual(after.delay, before.delay);
    assert.equal(after.hasAlpha, true);
    assert.deepEqual(await sharp(prepared, { animated: true }).raw().toBuffer(), await sharp(original, { animated: true }).raw().toBuffer());
});

test('animated PNG originals are retained and oversized preparation fails explicitly instead of discarding frames', async () =>
{
    assert.deepEqual(await prepareImageBytes(TINY_ANIMATED_PNG, 'png'), TINY_ANIMATED_PNG);
    const type = Buffer.from('aaAa', 'ascii');
    const padding = Buffer.alloc(IMAGE_OUTPUT_TARGET_BYTES);
    const header = Buffer.alloc(RIFF_HEADER_BYTES);
    header.writeUInt32BE(padding.length);
    type.copy(header, RIFF_SIZE_OFFSET);
    const checksum = Buffer.alloc(PNG_CHECKSUM_BYTES);
    checksum.writeUInt32BE(pngChecksum(Buffer.concat([ type, padding ])));
    const unknownChunk = Buffer.concat([ header, padding, checksum ]);
    const chunkEnd = PNG_IHDR_CHECKSUM_OFFSET + PNG_CHECKSUM_BYTES;
    const original = Buffer.concat([ TINY_ANIMATED_PNG.subarray(0, chunkEnd), unknownChunk, TINY_ANIMATED_PNG.subarray(chunkEnd) ]);
    assert.ok(original.length > IMAGE_OUTPUT_TARGET_BYTES);
    const image = attachment(original, 'png');
    const plan = await imagePlan([image]);
    await assert.rejects(saveImageAttachments(plan.codexImages, plan, plan.root), error =>
    {
        assert.ok(error.message.includes(image.name));
        assert.ok(error.message.includes('Animated PNG preparation is unsupported'));
        assert.ok(error.message.includes('Export a smaller animation'));
        return true;
    });

    assert.equal(plan.codexImages[0][IMAGE_CONTENT_FIELD], image[IMAGE_CONTENT_FIELD]);
});

test('the size target remains best effort when further shrinking would reduce screenshot resolution below half', async () =>
{
    const width = 4400;
    const height = 4000;
    const raw = { width: width, height: height, channels: RGBA_CHANNEL_COUNT };
    const pixels = randomFillSync(Buffer.alloc(width * height * RGBA_CHANNEL_COUNT));
    const original = await sharp(pixels, { raw }).png({ compressionLevel: 0 }).toBuffer();
    assert.ok(original.length < IMAGE_INPUT_MAX_BYTES);
    const prepared = await prepareImageBytes(original, 'png');
    assert.ok(prepared.length > IMAGE_OUTPUT_TARGET_BYTES);
    assert.ok(prepared.length < original.length);
    const metadata = await sharp(prepared).metadata();
    assert.equal(metadata.width, width / 2);
    assert.equal(metadata.height, height / 2);
    await sharp(prepared).stats();
});

test('missing image runtime reports installation recovery instead of blaming a valid attachment', async () =>
{
    const hook = registerHooks({
        /** @description Simulates unavailable native-image runtime resolution while preserving other imports. */
        resolve(specifier, context, nextResolve)
        {
            if(specifier === 'sharp')
            {
                throw new Error('Simulated unavailable image runtime.');
            }

            return nextResolve(specifier, context);
        }
    });

    const image = attachment(TINY_PNG, 'png');
    const plan = await imagePlan([image]);
    try
    {
        await assert.rejects(saveImageAttachments(plan.codexImages, plan, plan.root), error =>
        {
            assert.ok(error.message.includes(image.name));
            assert.ok(error.message.includes('Update VS Code'));
            assert.ok(error.message.includes('reinstall CodeReview'));
            assert.equal(error.cause.name, 'ImagePreparationUnavailable');
            return true;
        });
    }
    finally
    {
        hook.deregister();
    }

    assert.deepEqual(await prepareImageBytes(TINY_PNG, 'png'), TINY_PNG);
});

test('the image runtime accepts the documented Node boundary and detects older or invalid runtimes', () =>
{
    assert.equal(supportsImageRuntime('16.17.1'), false);
    assert.equal(supportsImageRuntime('18.20.8'), false);
    assert.equal(supportsImageRuntime('v20.8.1'), false);
    assert.equal(supportsImageRuntime('v20.9.0\r\n'), true);
    assert.equal(supportsImageRuntime(process.versions.node), true);
    assert.equal(supportsImageRuntime('unrecognized runtime'), false);
});

test('the console image worker retains valid bytes and surfaces native decode failures', async () =>
{
    assert.deepEqual(await prepareConsoleImageBytes(TINY_PNG, 'png'), TINY_PNG);
    await assert.rejects(prepareConsoleImageBytes(TINY_PNG.subarray(0, PNG_SIGNATURE_LENGTH), 'png'), error =>
    {
        assert.notEqual(error.name, 'ImagePreparationUnavailable');
        assert.match(error.message, /corrupt|header|invalid|read/i);
        return true;
    });
});

test('synchronous image worker startup failures retain the installation recovery classification', async context =>
{
    const failure = new Error('The local image worker could not be started.');
    failure.code = 'EPERM';
    const workerStart = context.mock.method(childProcess, 'execFile', () =>
    {
        throw failure;
    });

    syncBuiltinESMExports();
    try
    {
        await assert.rejects(prepareConsoleImageBytes(TINY_PNG, 'png'), error =>
        {
            assert.equal(error.name, 'ImagePreparationUnavailable');
            assert.equal(error.cause, failure);
            return true;
        });
    }
    finally
    {
        workerStart.mock.restore();
        syncBuiltinESMExports();
    }

    assert.deepEqual(await prepareConsoleImageBytes(TINY_PNG, 'png'), TINY_PNG);
});

test('a missing console runtime reports the Node installation recovery action', async context =>
{
    const environment = context.mock.property(process, 'env', { ...process.env, PATH: '' });
    try
    {
        await assert.rejects(prepareConsoleImageBytes(TINY_PNG, 'png'), error =>
        {
            assert.equal(error.name, 'ImagePreparationUnavailable');
            assert.match(error.message, /20\.9 or newer on PATH/);
            assert.match(error.cause.message, /Node.js was not found/);
            return true;
        });
    }
    finally
    {
        environment.mock.restore();
    }

    assert.deepEqual(await prepareConsoleImageBytes(TINY_PNG, 'png'), TINY_PNG);
});
