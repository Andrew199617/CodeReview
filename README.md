# Code Review CLI

A small Node.js CLI to run a GPT-powered code review on a Perforce changelist.

## Features
- Accepts a Perforce changelist number and a text file of review instructions.
- Pulls file lists and unified diffs via `p4` (must be available in PATH and authenticated).
- Sends each file diff with your instructions to an OpenAI GPT-5.0 mini model.
- Writes per-file Markdown reviews and a summary.

## Usage
1. Install dependencies
```
npm install
```
2. Copy `.env.example` to `.env` and set `OPENAI_API_KEY`.
3. Run the review:
```
node ./src/index.js --cl 123456 --instructions ./my_instructions.txt --out ./reviews
```

You can also pass `--model` to override the default model.

## Requirements
- Node.js 18+
- Perforce CLI (`p4`) configured (P4PORT, P4USER, P4CLIENT, etc). You must have access to the changelist.

## Outputs
- A new folder under `--out` (default: `./reviews/CL_<number>`) with:
  - `summary.md` - overall notes
  - one `<escaped-file-path>.md` per file reviewed

## Feature workspaces in VS Code

Use **Perforce: New Feature Workspace…**, or the branch icon next to Search in the **Perforce Code Review → Shelved Files** header. The form starts with just a feature name. Select **Continue** to load the full setup; the loading indicator stays inside the form. When no destination is configured, a compatible location is suggested in the editable destination field. Review the submitted baseline, selected paths, integration target and local directory, then choose **Create and Open**. Classic/task initialization submits only to the new feature destination. Sparse development creates its stream without population.

Choose **Save defaults** to remember the destination template, local parent directory, profile, seeding choices and setup commands in the source project's settings. The feature name and client are not saved as defaults. Future creations load these choices automatically; creation still requires reviewing the form. Save does not create server resources or change user/global settings.

Feature names can be descriptive, such as `fix-lighting`; no manual numbering is required. If the destination or local feature directory is occupied, creation selects `fix-lighting-2`, then `fix-lighting-3`, and so on. Clients use readable project and feature names such as `Imagine-fix-lighting`, with a numeric suffix only when that client name is occupied. The editable setup form shows the final names and paths. Edit the feature name, destination, client, local folder or profile, then select **Review changes** to validate and refresh the mappings before **Create and Open**. Source, mode and baseline are read-only. Availability is checked again before creation; existing resources are never reused automatically.

**Pause** in the creation progress view lets the current step finish safely, then waits before the next setup step. Select **Resume** to continue. Hiding the progress view keeps the operation running or paused; reopen it from the status bar. A paused setup keeps the shared operation lock. After a failure, **Retry** uses the saved progress, skips completed setup commands, and retries opening an already-ready workspace. Recovery still stops when existing resources or edits require manual inspection.

The new feature opens in a separate native VS Code window. Use **Perforce: Open Feature Workspace…** to return to a saved feature, **Inspect Feature Workspace…** to inspect its feature workspace record, or **Resume Feature Workspace…** after an interrupted sync. Starting an agent conversation in that window gives the agent the feature's folders and connection.

Set these in your `.code-workspace` settings, or the Settings editor. Feature settings resolve **workspace folder → workspace → user → defaults**. Conflicting folder configurations prompt for a source project. Nothing writes user settings.

| Setting | Meaning |
| --- | --- |
| `lgd.options.features.mode` | `auto` detects classic versus streams. `classic` creates a classic branch; `stream` creates sparse development; `tasks` creates a task stream. Configure `tasks` on a mainline workspace if that project uses a task workflow. |
| `lgd.options.features.source` | Array of open folder names or absolute paths. Empty means all folders in the current workspace. Include dependency folders explicitly. |
| `lgd.options.features.sourceMain` | Canonical branch or stream to integrate back into. Inferred from the source stream or a single classic source folder; required for multiple classic folders. This setting records the destination; it does not merge or submit to it. |
| `lgd.options.features.destination` | Existing classic feature directory, or a full stream name template using `${feature}`. The feature name is appended when the template token is absent. No depot is created. |
| `lgd.options.features.localDirectory` | Parent directory for feature checkouts. Relative paths and `${workspaceFolder}` resolve against the selected source workspace folder. Default: `p4-features` in the user's home directory. |
| `lgd.options.features.profile` | Optional profile name passed to VS Code's native workspace-opening command. Empty leaves profile selection to VS Code, normally the active profile; a configured new-window profile can take precedence. Specify a profile when it must be exact. |
| `lgd.options.features.charset` | Optional `P4CHARSET` override. The source configuration is otherwise detected. |
| `lgd.options.features.seedLocal` | Copy verified local content before downloading the remainder. Default: false. |
| `lgd.options.features.seedDirectory` | Optional alternate source client root, preserving client-relative paths. Empty uses the selected source folders. |
| `lgd.options.features.excludeUnsubmitted` | Default: true. Disable to copy source edits, additions and deletions as pending feature work. |
| `lgd.options.features.setupTasks` | Ordered `{ "folder": "Project", "command": "npm install" }` commands. Empty runs no commands. |

Example **classic** workspace settings:

```json
{
  "lgd.options.features.mode": "classic",
  "lgd.options.features.sourceMain": "//depot/Projects/Example",
  "lgd.options.features.destination": "//depot/Features/Example"
}
```

Example **sparse development** settings for an existing depth-one stream depot:

```json
{
  "lgd.options.features.mode": "stream",
  "lgd.options.features.sourceMain": "//Projects/example-main",
  "lgd.options.features.destination": "//Projects/example-${feature}"
}
```

Open a workspace on `Source Main` when creating stream features. Sparse development and task features are supported from mainline, development and release parents. Creating a feature while already in a task/sparse/virtual stream stops with instructions to open the parent workspace. A sparse feature stays in its parent's depot; tasks can use a different existing stream depot. Destination depth is validated against the server, so a depth-one depot requires a sibling name such as `example-fix`, rather than `example/features/fix`.

Only selected source folders enter the branch plan. Multiple folders preserve their paths relative to the source client root; single-folder classic features place that folder at the feature root. Stream features preserve their stream-relative paths. Overlapping folders, duplicate names, split/overlay/exclusion mappings, imported/remapped source folders, and folders from different clients are rejected rather than broadening the view. Open narrower source folders to resolve an ambiguous mapping. Required imports or complex dependency mappings need a future explicit mapping editor.

Creation records a fixed submitted baseline before confirmation. Sparse stream `Paths` and the server-generated `View`/`ChangeView` are checked before syncing. Classic/task population uses the pinned source changelist and the new client syncs initial branch revisions. Sparse mode **never runs `p4 populate`**. See Perforce's [sparse stream documentation](https://help.perforce.com/helix-core/server-apps/cmdref/current/Content/P4Guide/streams-sparse.html).

New sparse development features inherit the complete parent stream view using `share ...` at the reviewed baseline. Seeding and syncing include shared dependencies outside the selected editor folders, such as `C_Sharp/.editorconfig`. The selected folders control which projects open in the editor. Existing saved features retain their original scope when resumed; classic and task features still use the selected folders.

**Seed from local files** checks each candidate against the exact destination revision's Perforce digest, verifies the copied content, registers that revision, then syncs the remainder normally. Plain text and binary files are eligible; transformed types and unsupported line-ending policies fall back to downloading. Links are rejected. This does not copy build caches or dependency installations.

**Exclude unsubmitted changes** is enabled by default. Disable it to additionally copy source pending and offline changes into the feature and reconcile them as pending work. The source client remains unchanged. Unresolved source integrations block this copy. An interrupted pending-work copy requires inspection rather than automatic overwrite.

**Build and dependency setup** suggests package scripts and simple `.vscode/tasks.json` commands. Select a folder and command, or enter your own, and add it to the ordered list. Complex VS Code tasks with dependencies, arguments or options require an explicit equivalent command. The selected commands execute in the new feature after its editor files are written. Output uses the existing progress form. A failure preserves the feature; **Run Feature Setup Tasks…** explicitly retries unfinished commands and skips completed commands.

Submitted `.vscode` files, workspace settings, tasks, launch configurations and extension recommendations are carried into the generated workspace; explicit top-level credential settings are excluded. Absolute paths in project settings are not rewritten. Ignore-file portability remains project-specific.

Generated `.code-workspace` files live in the new checkout root and use the stream or branch name, for example `test.code-workspace`. Folder entries are relative to that root. Existing files are not overwritten. The editor and CLI share recovery records in `~/.codereview/features`. The extension imports older CodeReview records from its profile storage without replacing existing shared records. A new `.p4config` stores only the connection fields. If that name already exists in submitted project files, a unique config filename is used instead. Integrated terminals receive its `P4CONFIG` and connection explicitly. External terminals should set `P4CONFIG` to the filename recorded in the feature workspace record. Authentication continues to use existing Perforce configuration/tickets; no password is copied into the new connection file.

Creation and recovery open a separate progress form with an activity log, current operation, elapsed time, and a bar showing completed setup steps. Downloaded file activity appears as Perforce reports it. The log remains available on success or failure. Hiding the progress form does not cancel setup.

Generated workspaces use the standard Perforce connection keys. If synced folders contain connection settings, setup updates those existing keys in the feature checkout, preserving unrelated settings and comments. Tracked settings files are opened for edit in the feature client; the source workspace is untouched.

Failures keep their feature workspace record, isolated directory and any created server resources. Existing directories, clients and depot destinations are never intentionally reused. **Resume** supports an interrupted sync after client creation, verifies the client/stream ownership and mapping, and stops if pending or modified files exist. Failures during stream creation/population, or partial editor-file creation, require inspection and manual recovery of the recorded feature resources. There is no automatic merge watcher, integration-to-main, or submit-to-main command. Retirement is an explicit, guarded action described below.

Local desktop workspaces are supported; remote/virtual VS Code workspaces are not. Creation requires Workspace Trust and the installed `p4` CLI. Sparse/task behavior was integration-tested with P4 Server 2025.2 and P4 CLI 2024.1; older servers can reject unsupported forms without falling back to full population.

### Developing and testing

Use `#SRC/` for project module imports, including JSDoc types and tests, and keep the `.js` extension. For example: `import { PerforceService } from '#SRC/Shared/PerforceService.js';`. The alias maps to `src/` through native Node package imports in `package.json`; `jsconfig.json` provides the matching editor path mapping. Extension-host JavaScript needs no build step or custom loader. The React webview uses JSX and is bundled separately. Use `node:` imports for Node built-ins, such as `node:fs` and `node:path`.

The feature setup and Codex prompt form lives in `src/Features/form/`: React components own the UI, `formState.js` preserves edited and focused fields while defaults load, and `useFeatureForm.js` handles structured messages from the extension. Styles remain in `FeatureForm.css`.

Run `npm run build:webview` after installing dependencies. It bundles React, JSX, and CSS into `dist/`; no CDN or remote scripts are used. `npm run watch:webview` rebuilds on source changes (reopen the form to load the new bundle). The extension debugger builds automatically before launch, and VSIX packaging/publishing builds through `vscode:prepublish`. Generated bundles are ignored by Git and included in the package. React and the build tools are development dependencies because React ships inside the bundle.

JSX uses the same full ESLint configuration and custom rules as JavaScript, including fix-on-save and callback spacing. Run `npm run test:form` for the extension controller and bundled React DOM tests.

Run `npm test` for the functional tests in `tests/`. ESLint rule tests are kept separately in `tests/eslint/`; run them with `npm run test:eslint`. The ESLint tests do not load the VS Code fixture. To include end-to-end tests, set `P4D_TEST_BINARY` to an official `p4d` executable and run `npm test` again. Those tests start a new server on a random loopback port, write fixtures only under `artifacts/tests/`, and stop their own server afterward. They never connect to an existing personal or company server. They exercise classic, sparse and task creation, one/multiple source folders, source edits, newer submits after planning, collisions and interrupted-sync recovery.

Package without publishing with `npm run package -- --out artifacts/packages/code-review-perforce.vsix` after creating `artifacts/packages`. Runtime dependencies are included in the package; test data, `.env`, reviews and development tools are excluded. Use an Extension Development Host to inspect the header icon and command palette before installing in the project's intended profile.

### Shared Perforce connection settings

CodeReview reads `perforce.client`, `perforce.user` and `perforce.port`; you do not need duplicate LGD values. These shared settings are registered by your Perforce extension, not by CodeReview, to avoid duplicate-registration warnings. If you use CodeReview without another Perforce extension, use the registered `lgd.options.perforceClient`, `lgd.options.perforceUser` and `lgd.options.perforcePort` settings for connection configuration. `lgd.options.reviewUsers` remains the separate list of users to review. Explicit LGD connection values are optional overrides, not deprecated aliases. At each scope, a configured LGD value wins over the standard value; folder scope wins over workspace, then user scope. The registered empty LGD defaults do not override configured standard values. Changing either set of connection settings refreshes the review service connection. New workspace files write the standard keys; setup also updates existing folder connection settings to the feature client using normal configuration precedence.

The form suggests a destination compatible with the current source, which can be edited before creation. A classic project cannot use a stream depot without a separate migration to a mainline stream. **Save defaults** stores a reusable `${feature}` destination template in project settings; merely editing or canceling the form does not save it.

### Retire and delete

Use the existing **…** menu in the Shelved Files header, then **Delete Feature Workspace…**. The feature selector puts features containing the active workspace folders first. Retired records remain inspectable but are excluded from active actions.

Deletion checks client/stream ownership and mappings, checked-out files (including other clients on the branch), pending and shelved changelists, unresolved integrations, offline edits, missing tracked files, and nonignored untracked files anywhere in the feature root. Resolve offline work by submitting it, moving it elsewhere, or ignoring disposable files in `.p4ignore`. Ignored files are removed with the checkout. Only unchanged, fingerprinted CodeReview-generated files are automatically recognized as safe to remove; edits to those files block deletion.

Choose local checkout/client removal to keep the Perforce branch. The optional branch deletion submits normal file deletions and removes the stream specification where supported; **depot history is preserved**. Outstanding submitted integrations back to the source require an additional explicit confirmation. Checks run again after confirmation. Failures retain a retirement record with completed steps for manual recovery. No force client deletion or obliterate is used.

### Command line and skill

Run `npm run feature -- --help`, `node src/Features/feature-cli.js --help`, or the installed `code-review-feature` executable. The CLI exposes `list`, `inspect`, `create`, `open`, `discover`, `tasks`, `resume`, `check-delete` and `retire` using the same services and registry as VS Code. Mutation commands preview by default and require `--apply`; creation with setup tasks also requires `--run-tasks`. Progress is written to stderr and results are JSON on stdout.

See [the CodeReview feature skill](.agents/skills/codereview-features/SKILL.md) for the creation input schema and operation guidance. The `.agents/skills` location is shared by Codex and Copilot. The skill is worker-only; Copilot users should select `p4-feature-orchestrator`, which delegates to `p4-feature-worker`, and Codex follows the same delegation boundary from `AGENTS.md`. The editor and CLI use a shared operation lock. Locks left by a process that has stopped are recovered automatically. Active locks report their process ID and start time. Locks with an unreadable or unverifiable owner are kept for inspection.

P4Features is not a runtime dependency. Its older Imagine records and saved workspace files are not automatically migrated; preserve them until those existing features have been explicitly migrated or retired.

### Start Codex after feature setup

The optional **Start with Codex** section accepts a multiline initial prompt. After all setup commands succeed, the new feature window launches an interactive Codex CLI terminal. It checks `codex login status` and runs interactive `codex login` only when credentials are missing. Prompts are passed as literal arguments without a shell. The session uses the feature's Perforce connection and works in its single project folder, or the checkout root when the workspace contains multiple folders.

Node.js and the official Codex CLI must be available on PATH, and CodeReview must be loaded in the target VS Code profile. When developing the extension, the new window receives the same extension development path. Workspace Trust is required. Automatic launch happens once; closing and reopening the workspace does not repeat the prompt. Use **Perforce: Start Feature Codex Prompt** from the feature window to retry after installing the CLI or completing login. Leaving the box empty does not start Codex. **Save defaults** also saves the prompt for reuse.

The prompt remains in the local CodeReview feature registry, together with a launch request file. It is not added to the Perforce branch or executed as a setup shell command. CLI-created features can supply `settings.codexPrompt` and start it by opening the generated workspace in VS Code.

Failed feature creation can also be deleted, including failures before client creation or sparse-baseline verification. Cleanup checks the resources that actually exist and still blocks checked-out, shelved, unresolved, modified, or unignored offline files. After successful deletion, the saved feature record and Codex request are removed; a minimal deletion marker prevents older profiles from importing the record again. Choose branch deletion to also remove an empty owned stream; submitted depot history is preserved.

The Codex prompt supports screenshots pasted directly from Snipping Tool with Ctrl+V, or PNG/JPEG/WebP files selected with **Attach image**. Removable thumbnails appear above the prompt. CodeReview imposes no image-count cap. Originals up to 100 MiB and 64 million decoded pixels can be prepared locally; these safeguards bound image-decoder memory, and Codex providers may impose their own constraints. Large images are compressed first, then proportionally resized when necessary, aiming for 10 MiB without cropping or reducing resolution below half the source. The target is best effort so screenshot text takes priority over forcing every copy below 10 MiB. Alpha and displayed orientation are preserved. Animated WebP copies retain every frame and their timing. Oversized animated PNGs require a smaller exported animation or individual frames because the local PNG decoder exposes only the default frame. Image preparation runs in extension hosts with Node.js 20.9 or newer. Older supported VS Code hosts use the console Node.js runtime on PATH already required for Codex; that runtime must be 20.9 or newer. Missing or incompatible runtimes produce an installation recovery message. When Codex starts after setup, CodeReview saves complete prepared copies under the feature working folder in `artifacts/codex/<feature-id>/` and passes their absolute paths with the CLI image option. Original attachment data remains in the feature record. Images belong to the current feature and are not copied into Save defaults. Unchanged attachment files are recognized during feature cleanup; edited attachments are preserved by the normal offline-file checks.

The Perforce sidebar has separate **Shelved Files** and **Features** sections. Features refresh from the shared registry across windows. Ready rows offer Open, Prompt with Codex, and Delete icons; failed rows offer Resume and Delete. Right-click a feature for inspection, setup tasks, and the saved Codex prompt. Row actions use that feature directly, without another feature picker. **Prompt with Codex** reuses screenshot paste and attachment thumbnails, then starts a new interactive Codex session in the selected feature window. Existing feature commands remain available in the Command Palette.

### Consistent if-chain formatting

The custom `consistent-if-chain` ESLint rule treats an entire `if / else if / else` chain as one unit. Completely unbraced chains containing ordinary statements remain compact. A branch that directly controls `return`, `break`, `continue`, or `throw` always requires expanded Allman braces, including standalone guards and labeled break/continue statements. When any branch uses braces or directly controls one of these exits, every branch must use an expanded block with Allman braces, including chains without a final `else`. Nested chains are checked independently. All-braced inline chains are expanded as well. The existing `padding-line-between-statements` rule supplies the blank line after an expanded chain before the next statement; no additional padding rule is needed. Its existing exception for a following `break` is retained.

```js
if(ready)
{
    run();
}
else if(retry)
{
    repeat();
}
else
{
    stop();
}
```

Autofix changes branch boundaries, retains comments and statement contents (including multiline template literals), keeps same-line trailing comments with their statements, and preserves existing JavaScript line endings. It does not rewrite indentation inside existing statement contents; the project's `indent` rule handles that separately. Legacy unbraced function declarations (including those under unbraced nested conditionals, labels, or loops) are reported without an autofix because wrapping them can change scope. The companion `curly-except-if` rule delegates other statements to ESLint's built-in `curly` rule, retaining mandatory braces for loops.

Run `node --test tests/eslint/consistent-if-chain.test.js` for focused coverage, or `npm run test:eslint` for all custom-rule tests.

The `blank-line-after-multiline-callback` rule adds one blank line after a complete statement containing a multiline function argument, including calls assigned to `const`, `let`, or `var` and exported variable declarations. The spacing is before the following statement, regardless of its type; comments are preserved.

The `consistent-chained-call-newline` rule keeps fluent method chains either entirely on one line or with each subsequent call on its own line. When a chain spans multiple lines (including its arguments), calls after the first are separated automatically. It replaces the depth-based `newline-per-chained-call` setting, preserves comments, and leaves independent chains inside arguments to be checked separately.
