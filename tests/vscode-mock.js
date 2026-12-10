import { registerHooks } from 'node:module';

/** @description Minimal VS Code module exports supplied to tests running outside the extension host. */
const vscodeMock = 'export class ThemeIcon { constructor(id) { this.id = id; } } export class EventEmitter { event = () => ({ dispose() {} }); fire() {} dispose() {} } export const Uri = { file: fsPath => ({ scheme: "file", fsPath }) }; export const workspace = {}; export const window = {}; export const commands = {}; export const StatusBarAlignment = { Left: 1, Right: 2 }; export const ViewColumn = { Active: -1 }; export const ConfigurationTarget = { Global: 1, Workspace: 2, WorkspaceFolder: 3 };';
registerHooks({
    resolve(specifier, context, nextResolve)
    {
        if(specifier === 'vscode')
        {
            return { url: `data:text/javascript,${encodeURIComponent(vscodeMock)}`, shortCircuit: true };
        }

        return nextResolve(specifier, context);
    }
});
