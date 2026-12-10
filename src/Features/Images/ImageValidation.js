import { IMAGE_INPUT_MAX_BYTES } from '#SRC/Features/Images/ImagePolicy.js';

/** @typedef {{name: string, data: string}} ImageAttachment */

/** @description Image content field in saved records and webview messages. */
export const IMAGE_CONTENT_FIELD = 'data';

/** @description Conservative allowance above base64's 4/3 expansion for the data URL prefix; decoded bytes are checked separately. */
const BASE64_SIZE_ALLOWANCE = 1.4;

/** @description Eight-byte signature at the start of a PNG file. */
const PNG_SIGNATURE = Buffer.from('89504e470d0a1a0a', 'hex');

/** @description JPEG start-of-image marker followed by the next marker prefix. */
const JPEG_SIGNATURE = Buffer.from('ffd8ff', 'hex');

/** @description RIFF container identifier at the start of a WebP file. */
const WEBP_CONTAINER_SIGNATURE = 'RIFF';

/** @description WebP format identifier within the RIFF container. */
const WEBP_FORMAT_SIGNATURE = 'WEBP';

/** @description WebP format marker follows the four-byte RIFF identifier and four-byte file size. */
const WEBP_FORMAT_OFFSET = 8;

/** @description Base64 characters sufficient to inspect the twelve-byte longest supported signature. */
const SIGNATURE_BASE64_LENGTH = 16;

/**
 * @description Checks the declared format's identifying bytes without decoding the complete image.
 * @param {Buffer} bytes Decoded attachment bytes.
 * @param {string} format Declared image format.
 * @returns {boolean} Whether the bytes match the declared format's signature.
 */
function hasImageSignature(bytes, format)
{
    if(format === 'png')
    {
        return bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE);
    }

    if(format === 'jpeg')
    {
        return bytes.subarray(0, JPEG_SIGNATURE.length).equals(JPEG_SIGNATURE);
    }

    const container = bytes.toString('ascii', 0, WEBP_CONTAINER_SIGNATURE.length);
    const formatMarker = bytes.toString('ascii', WEBP_FORMAT_OFFSET, WEBP_FORMAT_OFFSET + WEBP_FORMAT_SIGNATURE.length);
    return format === 'webp' && container === WEBP_CONTAINER_SIGNATURE && formatMarker === WEBP_FORMAT_SIGNATURE;
}

/**
 * @description Checks attachment payloads before saving them or accepting a reviewed form.
 * @param {ImageAttachment[]} [images] Image names and base64 data URLs.
 * @returns {ImageAttachment[]} Validated attachment data.
 */
export function validateImageAttachments(images = [])
{
    if(!Array.isArray(images))
    {
        throw new Error('Image attachments must be a list.');
    }

    return images.map((image, index) =>
    {
        const label = typeof image?.name === 'string' && image.name ? image.name : `Image ${index + 1}`;
        if(typeof image?.name !== 'string' || image.name.length > 255 || typeof image.data !== 'string')
        {
            throw new Error(`${label}: Each image must have a name and image content. Attach a PNG, JPEG, or WebP file.`);
        }

        if(image.data.length > IMAGE_INPUT_MAX_BYTES * BASE64_SIZE_ALLOWANCE)
        {
            throw new Error(`${label}: The original exceeds the 100 MiB input safeguard. Export a smaller copy and attach it.`);
        }

        const match = (/^data:image\/(?<format>png|jpeg|webp);base64,(?<payload>[A-Za-z0-9+/]+={0,2})$/).exec(image.data);
        if(!match)
        {
            throw new Error(`${label}: Attach a PNG, JPEG, or WebP image with valid base64 content.`);
        }

        const format = match.groups.format;
        const payload = match.groups.payload;
        const signature = Buffer.from(payload.slice(0, SIGNATURE_BASE64_LENGTH), 'base64');
        if(!hasImageSignature(signature, format))
        {
            throw new Error(`${label}: This is not a supported image. Export a valid PNG, JPEG, or WebP file and attach it.`);
        }

        if(Buffer.byteLength(payload, 'base64') > IMAGE_INPUT_MAX_BYTES)
        {
            throw new Error(`${label}: The original exceeds the 100 MiB input safeguard. Export a smaller copy and attach it.`);
        }

        return { name: image.name, [IMAGE_CONTENT_FIELD]: image.data };
    });
}

