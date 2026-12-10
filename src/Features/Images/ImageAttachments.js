import * as filesystem from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { FeatureFiles } from '#SRC/Features/FeatureFiles.js';
import { prepareImageBytes } from '#SRC/Features/Images/ImagePreparation.js';
import { validateImageAttachments } from '#SRC/Features/Images/ImageValidation.js';

/** @import { FeatureWorkspaceSetup } from '#SRC/Features/FeatureWorkspaceService.js' */
/** @import { ImageAttachment } from '#SRC/Features/Images/ImageValidation.js' */

/**
 * @description Saves immutable attachment files under the feature and records generated-file digests for cleanup.
 * @param {ImageAttachment[]} images Original attachments supplied by the prompt adapter.
 * @param {FeatureWorkspaceSetup} feature Feature root and generated-file tracking.
 * @param {string} directory Attachment directory chosen by the prompt adapter.
 * @returns {Promise<string[]>} Absolute prepared image paths for the caller.
 */
export async function saveImageAttachments(images, feature, directory)
{
    const attachments = validateImageAttachments(images);
    const paths = [];
    for(const image of attachments)
    {
        const originalBytes = Buffer.from(image.data.slice(image.data.indexOf(',') + 1), 'base64');
        const format = image.data.slice('data:image/'.length, image.data.indexOf(';'));
        let bytes;
        try
        {
            bytes = await prepareImageBytes(originalBytes, format);
        }
        catch(error)
        {
            if(error.name === 'ImagePreparationUnavailable')
            {
                throw new Error(`${image.name}: ${error.message}`, { cause: error });
            }

            throw new Error(`${image.name}: Unable to prepare this image. Export a valid image with fewer than 64 million pixels, or attach a smaller copy. ${error.message}`, { cause: error });
        }

        const digest = createHash('sha256')
            .update(bytes)
            .digest('hex');
        const file = FeatureFiles.contained(feature.root, path.relative(feature.root, path.join(directory, `${digest}.${format}`)));

        await FeatureFiles.assertOrdinaryPath(file);
        await filesystem.mkdir(path.dirname(file), { recursive: true });

        try
        {
            await filesystem.writeFile(file, bytes, { flag: 'wx' });
        }
        catch(error)
        {
            if(error.code !== 'EEXIST')
            {
                throw error;
            }

            const existing = await filesystem.readFile(file);
            if(!existing.equals(bytes))
            {
                throw new Error(`An attachment file has changed; move it before retrying: ${file}`);
            }
        }

        feature.generatedFiles ||= {};
        feature.generatedFiles[path.relative(feature.root, file)] = digest;
        paths.push(file);
    }

    return paths;
}
