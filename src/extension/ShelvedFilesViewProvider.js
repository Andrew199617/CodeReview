import { PerforceService } from '#SRC/Shared/PerforceService.js';
import { getShelvedViewHtml } from '#SRC/extension/webviewHtml.js';

export class ShelvedFilesViewProvider
{
    constructor(context)
    {
        this.context = context;
        this.perforce = new PerforceService();
        this.webviewView = undefined;
    }

    resolveWebviewView(webviewView)
    {
        this.webviewView = webviewView;
        const webview = webviewView.webview;
        webview.options = { enableScripts: true };
        webview.html = getShelvedViewHtml(webview);

        webview.onDidReceiveMessage(async msg =>
        {
            if(!msg || typeof msg !== 'object')

            {
                return;
            }

            if(msg.type === 'fetch')
            {
                await this._handleFetch(msg.cl);
            }
        });
    }

    async _handleFetch(input)
    {
        const webview = this.webviewView?.webview;
        if(!webview)

        {
            return;
        }

        const cl = Number(String(input || '').trim());
        if(!Number.isFinite(cl) || cl <= 0)
        {
            webview.postMessage({ type: 'error', message: 'Please enter a valid changelist number.' });
            return;
        }

        try
        {
            webview.postMessage({ type: 'status', message: `Querying p4 for CL ${cl} (shelved)...` });
            const out = await this.perforce.getDescribeSummaryOutput(cl, true);

            const files = [];
            const seen = new Set();
            const fileSummaryPattern = /^\.\.\.\s+(?<depotPath>\/\/\S+?)#(?<revision>\d+)\s+(?<action>\w+)/;
            for(const line of out.split(/\r?\n/))
            {
                const matches = line.match(fileSummaryPattern);
                if(matches)
                {
                    const match = matches.groups.depotPath;
                    if(!seen.has(match))
                    {
                        seen.add(match);
                        files.push(match);
                    }
                }
            }

            webview.postMessage({ type: 'results', cl, files });
        }
        catch(err)
        {
            const message = err && err.message ? err.message : String(err);
            webview.postMessage({ type: 'error', message });
        }
    }
}
