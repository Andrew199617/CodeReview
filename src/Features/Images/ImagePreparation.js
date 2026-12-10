import { supportsImageRuntime, prepareConsoleImageBytes, createImageRuntimeError } from '#SRC/Features/Images/ImageRuntime.js';
import { IMAGE_DECODE_MAX_PIXELS, IMAGE_INPUT_MAX_BYTES, IMAGE_OUTPUT_TARGET_BYTES, IMAGE_SUPPORTED_MIME_TYPES } from '#SRC/Features/Images/ImagePolicy.js';

/** @import { Metadata, Sharp } from 'sharp' */

/** @description Maximum native-processing time for one decode or encode attempt. */
const IMAGE_PROCESSING_TIMEOUT_SECONDS = 30;

/** @description Maximum copy-encoding attempts, including the original dimensions. */
const MAX_ENCODING_ATTEMPTS = 6;

/** @description Scale reduction between prepared-copy attempts. */
const RESIZE_SCALE_STEP = 0.85;

/** @description Retains at least half the source resolution to protect screenshot text. */
const MINIMUM_RESIZE_SCALE = 0.5;

/** @description JPEG quality and full chroma resolution retain contrast around screenshot text. */
const JPEG_COPY_QUALITY = 90;

/** @description Lossless PNG compression effort without palette or alpha reduction. */
const PNG_COMPRESSION_LEVEL = 9;

/** @description PNG bytes preceding the first chunk. */
const PNG_SIGNATURE_BYTES = 8;

/** @description Bytes preceding a PNG chunk's type. */
const PNG_CHUNK_TYPE_OFFSET = 4;

/** @description Bytes in a PNG chunk's length and type fields. */
const PNG_CHUNK_HEADER_BYTES = 8;

/** @description Bytes in a PNG chunk excluding its content, including the checksum. */
const PNG_CHUNK_OVERHEAD_BYTES = 12;

/** @description Resolves only when the preceding image releases the single decode slot. */
let preparationFinished = Promise.resolve();

/**
 * @description Encodes a complete, uncropped copy in its declared format.
 * @param {Sharp} pipeline Image pipeline using the original bytes.
 * @param {string} format Declared image format.
 * @param {Metadata} metadata Original animation timing and loop count.
 * @returns {Sharp} Copy encoder with alpha-preserving settings where applicable.
 */
function encodeImageCopy(pipeline, format, metadata)
{
    if(format === 'png')
    {
        return pipeline.png({ compressionLevel: PNG_COMPRESSION_LEVEL, palette: false });
    }

    if(format === 'jpeg')
    {
        return pipeline.jpeg({ quality: JPEG_COPY_QUALITY, chromaSubsampling: '4:4:4' });
    }

    return pipeline.webp({ lossless: true, loop: metadata.loop, delay: metadata.delay });
}

/**
 * @description Detects APNG control chunks because a PNG decoder may expose only its default frame.
 * @param {Buffer} bytes Complete PNG input.
 * @returns {boolean} Whether preparing a static PNG would discard animation frames.
 */
function isAnimatedPng(bytes)
{
    let offset = PNG_SIGNATURE_BYTES;
    while(offset + PNG_CHUNK_OVERHEAD_BYTES <= bytes.length)
    {
        const length = bytes.readUInt32BE(offset);
        const end = offset + PNG_CHUNK_OVERHEAD_BYTES + length;
        if(end > bytes.length)
        {
            return false;
        }

        const type = bytes.toString('ascii', offset + PNG_CHUNK_TYPE_OFFSET, offset + PNG_CHUNK_HEADER_BYTES);
        if(type === 'acTL')
        {
            return true;
        }

        offset = end;
    }

    return false;
}

/**
 * @description Prepares progressively smaller copies, keeping the smallest useful complete image.
 * @param {Sharp} pipeline Image pipeline using original bytes.
 * @param {Metadata} metadata Original dimensions and orientation.
 * @param {{bytes: Buffer, format: string}} image Original bytes and declared format.
 * @returns {Promise<Buffer>} Original or smaller copy; the size target is best effort.
 */
async function prepareImageCopy(pipeline, metadata, image)
{
    if(image.format === 'png' && isAnimatedPng(image.bytes))
    {
        throw new Error('Animated PNG preparation is unsupported because this decoder exposes only the default frame. Export a smaller animation or attach its individual frames.');
    }

    const dimensions = metadata.autoOrient || metadata;
    const frameHeight = dimensions.height / (metadata.pages || 1);
    let smallest = image.bytes;
    let scale = 1;
    for(let i = 0; i < MAX_ENCODING_ATTEMPTS; i++)
    {
        const width = Math.max(1, Math.floor(dimensions.width * scale));
        const height = Math.max(1, Math.floor(frameHeight * scale));
        const resized = pipeline.clone()
            .autoOrient()
            .resize({ width: width, height: height, fit: 'inside', withoutEnlargement: true });
        const copy = await encodeImageCopy(resized, image.format, metadata).toBuffer();
        if(copy.length < smallest.length)
        {
            smallest = copy;
        }

        if(smallest.length <= IMAGE_OUTPUT_TARGET_BYTES || scale === MINIMUM_RESIZE_SCALE)
        {
            return smallest;
        }

        scale = Math.max(MINIMUM_RESIZE_SCALE, scale * RESIZE_SCALE_STEP);
    }

    return smallest;
}

/**
 * @description Validates decoded image content and prepares a smaller copy when it exceeds the preferred size.
 * @param {Buffer} bytes Original attachment bytes.
 * @param {string} format Declared image format.
 * @returns {Promise<Buffer>} Complete validated original or prepared copy.
 */
async function decodeAndPrepareImage(bytes, format)
{
    let sharp;
    try
    {
        ({ default: sharp } = await import('sharp'));
    }
    catch(error)
    {
        throw createImageRuntimeError(error);
    }

    const options = { limitInputPixels: IMAGE_DECODE_MAX_PIXELS, failOn: 'warning', animated: true };
    const pipeline = sharp(bytes, options).timeout({ seconds: IMAGE_PROCESSING_TIMEOUT_SECONDS });
    const metadata = await pipeline.metadata();
    if(metadata.format !== format)
    {
        throw new Error('The file content does not match its declared image type. Export it as PNG, JPEG, or WebP and attach that file.');
    }

    await pipeline.clone().stats();
    if(bytes.length <= IMAGE_OUTPUT_TARGET_BYTES)
    {
        return bytes;
    }

    return prepareImageCopy(pipeline, metadata, { bytes: bytes, format: format });
}

/**
 * @description Serializes native decodes across prompts so image count cannot multiply decoder memory usage.
 * @param {Buffer} bytes Original attachment bytes.
 * @param {string} format Declared image format.
 * @returns {Promise<Buffer>} Complete validated original or prepared copy.
 */
export async function prepareImageBytes(bytes, format)
{
    if(!Buffer.isBuffer(bytes) || bytes.length > IMAGE_INPUT_MAX_BYTES)
    {
        throw new Error('The original exceeds the 100 MiB input safeguard or has invalid bytes. Export a smaller valid image and attach it.');
    }

    if(!IMAGE_SUPPORTED_MIME_TYPES.includes(`image/${format}`))
    {
        throw new Error('Attach a PNG, JPEG, or WebP image.');
    }

    const precedingImage = preparationFinished;
    let releaseImage;
    preparationFinished = new Promise(resolve =>
    {
        releaseImage = resolve;
    });

    await precedingImage;
    try
    {
        if(!supportsImageRuntime(process.versions.node))
        {
            return await prepareConsoleImageBytes(bytes, format);
        }

        return await decodeAndPrepareImage(bytes, format);
    }
    finally
    {
        releaseImage();
    }
}
