/** @description Maximum encoded file bytes accepted for bounded local image preparation. */
export const IMAGE_INPUT_MAX_BYTES = 100 * 1024 * 1024;

/** @description Preferred prepared-copy size, without asserting a provider limit. */
export const IMAGE_OUTPUT_TARGET_BYTES = 10 * 1024 * 1024;

/** @description Maximum decoded pixels processed by the local image decoder. */
export const IMAGE_DECODE_MAX_PIXELS = 64_000_000;

/** @description Image MIME types accepted by the form and local preparation pipeline. */
export const IMAGE_SUPPORTED_MIME_TYPES = Object.freeze([ 'image/png', 'image/jpeg', 'image/webp' ]);
