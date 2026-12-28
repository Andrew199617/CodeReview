import * as vscode from 'vscode';
import { swarmProvider } from './ReviewProvider.js';

/** @import { PerforceService } from '#SRC/Shared/PerforceService.js' */

/**
 * @description Selects a waiting review, then compares a file using the native editor.
 * @param {PerforceService} perforce Active connection.
 * @returns {Promise<void>} Resolves when the editor opens or selection is canceled.
 */
export async function showWaitingReviews(perforce)
{
    const base = await perforce.getSwarmUrlFromProperty();
    if(!base)
    {
        await vscode.window.showErrorMessage('No P4.Swarm.URL property on the active Perforce server.');
        return;
    }

    const provider = swarmProvider(perforce, base);
    let after;
    let selected;
    do
    {
        const page = await provider.list(after);
        const items = page.reviews.map(review => ({
            label: `#${review.id}  ${review.author}`,
            description: review.title.split('\n')[0],
            review: String(review.id)
        }));

        if(page.next && page.next !== after && items.length)
        {
            items.push({ label: 'Next page' });
        }

        selected = await vscode.window.showQuickPick(items, { title: 'Swarm · Needs review', matchOnDescription: true });
        after = page.next;
    } while(selected && !selected.review);

    if(!selected)
    {
        return;
    }

    const change = await provider.open(selected.review);
    const files = change.files.filter(file => !file.binary).map(file => ({ label: file.path, description: file.action, file }));
    const picked = await vscode.window.showQuickPick(files, { title: `Review #${selected.review}` });
    if(!picked)
    {
        return;
    }

    const [ before, afterText ] = await provider.contents(picked.file);
    const left = await vscode.workspace.openTextDocument({ content: before });
    const right = await vscode.workspace.openTextDocument({ content: afterText });
    await vscode.commands.executeCommand('vscode.diff', left.uri, right.uri, `${picked.label} · #${selected.review}`);
}
