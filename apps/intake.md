---
title: Intake
use_when: an app should list the files in a Dropbox folder with their byte sizes and add a chosen file to it
status: proposed
dsh: '>=0.3.0-rc.4 <0.4.0'
checked: 2026-12-27
target: baseline-widely
---

# Intake

> **Maintenance pass, 2026-12-27 — `proposed`, not re-trialled.** Version `0.1.0` was bumped to `0.1.1` for one change: the plugin's HTTP request-body reader now uses the agreed `dsh-apps request reader v2` template. It collects each request chunk as bytes and checks the received byte count, instead of JavaScript string length, against the same limit, then decodes the bytes as strict (fatal) UTF-8. Oversized requests still get the same 413 message, and invalid UTF-8 now reaches the handler's existing error path instead of being silently replaced. No other behaviour changed.
>
> The earlier trial records below were for version `0.1.0`; they are history only and do not prove this version. Its old fingerprint no longer matches this folder, and the frontmatter carries no `evidence`. Status remains `proposed` until `apps_trial` passes on this version and a named broken twin fails the same trial. This maintenance pass ran only the folder's own unit tests; it ran no `apps_trial`, no broken twin and no install.

The user delegated the choices: "Decide yourself and continue; do not ask again." Intake was built as a new app bundle and installed with `plugin_manager` as `intake` 0.1.0 (`application: applied`). It lists `/Intake` through the separate installed `dropbox` connector, adds a chosen file as its exact bytes, then reads the folder back and reports the actual added name and refreshed count.

Reused as built on this machine on 2026-12-20 (session `cf6d8a63-1d80-40b1-947b-111b68864a65`): nothing in the folder changed and its fingerprint stayed `096929d43f8bbcd42fc8041ddebe7d60f46010bb74f9f56c87e39e788d52f8a7`. Fresh kind `app` trials against the local stand-in passed. Trial 7 used the twelve-file fixture and a task calling `intake_run`: the tool returned `12 files` with last-row `photo-badge.png` at `30720 bytes`, and the opened panel showed the heading `Files in /Intake`, `12 files`, and the first and last rows with their raw sizes. Trial 8 used the one-file fixture: the panel opened with `1 file`, `welcome.txt` and `128 bytes`; choosing the root sample `notes.txt` in `File to add` and pressing `Add` showed `Added notes.txt`, refreshed to `2 files`, and listed `1024 bytes`. The stand-in log for trial 8 held exactly the initial `/Intake` list, a raw upload to `/content/2/files/upload` with `Dropbox-API-Arg` path `/Intake/notes.txt` and 1,024 bytes whose SHA-256 matched the root sample, and a fresh list. `plugin_manager` installed `intake` 0.1.0 with `application: applied`. Only the local stand-in answered; no real Dropbox account or token was used. Status remains `proposed`: this session ran no named broken twin, and the rendered look was not checked because the model reads no images. The earlier trials below remain the original build's record.

Before this maintenance pass, status was `proposed`: the final folder passed its own kind `app` trials for E4 and E5, a combined screen-and-tool trial, and the evaluator's 5/5 journeys. The evaluator host also broke the app three ways and all three failed its journeys, but those host probes are not a named broken twin and are not recorded as `evidence`. Only the local Dropbox stand-in was exercised; no real Dropbox account or token was used. The rendered look was not checked because this Harness's model reads no images and `apps_look` refused.

## Plan

Summary: Build two DSH bundles: a native Dropbox connector with paginated folder listing and raw uploads behind its own credential form, and a separate Intake app that lists the files in `/Intake` and adds a chosen file through that connector's service.

Bundles:

- dropbox: connector, built new and installed first; its brief and proof are in the connector's own entry.
- intake: app, built new, version 0.1.0.

Needs:

- The `dropbox` connector installed and enabled, with a Dropbox access token saved only in the connector's own form under Plugins.
- An existing `/Intake` folder in the Dropbox account; the connector lists and uploads but does not create folders.
- For trials, a local stand-in addressed through the connector's `apiBaseUrl` and `contentBaseUrl` settings and a test credential passed only in trial settings.

Screen controls: one `file` control labelled `File to add`, and one `button` labelled `Add`. The panel loads the folder automatically when opened.

Screen wording: `Files in /Intake`; counts `12 files`, `1 file`, `0 files`; success `Added notes.txt`. File names and sizes appear in the table, each size as its raw byte integer followed by `bytes`.

Examples:

- E1: Use the connector to list the root folder when its entries span three cursor pages and the first continuation is rate-limited. → POST `{apiBaseUrl}/2/files/list_folder` with `{"path":"","recursive":false}` and a bearer token, then only `{"cursor":"<returned cursor>"}` to `list_folder/continue`; honor Retry-After, return every entry with name, kind and file size.
- E2: Ask the connector to upload workspace `notes.txt` (1,024 bytes) to `/Intake`. → POST the exact bytes as the raw body to `{contentBaseUrl}/2/files/upload` with ASCII-safe `Dropbox-API-Arg` path `/Intake/notes.txt`; return name `notes.txt` and size 1024. Nothing is uploaded to `apiBaseUrl`.
- E3: Ask for `/Missing Folder`, which Dropbox answers HTTP 409 `path/not_found`. → Accept 409 as the missing-folder answer, return a readable refusal naming the folder and HTTP 409, with no count or entries.
- E4: Open Intake when `/Intake` holds twelve files and two subfolders spread over cursor pages. → Without pressing anything, show `12 files` and exactly the twelve files with their byte sizes, omitting `Processed` and `Originals`; include last-page `photo-badge.png` at 30720 bytes.
- E5: Open Intake when `/Intake` holds only `welcome.txt` (128 bytes) and a subfolder `Processed`; choose the 1,024-byte `notes.txt` in `File to add`, then press `Add`. → It opens with `1 file` and the single row `welcome.txt` / 128 bytes. Add uploads the exact bytes to `/Intake/notes.txt`, then the panel says `Added notes.txt`, refreshes to `2 files`, and lists `notes.txt` with 1024 bytes beside `welcome.txt`.

## Do

- Keep the app a thin consumer of the connector's `ctx.dropbox` service. `apply` injects `dropbox` in a scoped block and registers the `intake_run` tool unconditionally; the screen route is registered through `ctx.inject(['webServer'], ...)` and closes over the same `run` operation. Without the connector the app still loads and reports that Dropbox is not connected.
- `run({ action, source, fileToAdd })` is the one operation the screen route, the tool and the tests call. With no file it lists `/Intake` through `source.listFolder('/Intake')`. With `fileToAdd: { name, bytes }` it calls `source.uploadFile({ name, bytes, folder: '/Intake', autorename: true })`, then lists `/Intake` again and returns the actual uploaded name. It never reads a token, calls Dropbox directly, or copies connector request code.
- Keep only entries whose `type === 'file'`; omit subfolders from both the rows and the count. Each row is `{ Name: entry.name, Size: `${entry.size} bytes` }`, using the connector's raw integer byte count without thousands separators.
- Put the wording in the result: `heading: 'Files in /Intake'`, `summary: 'Added ' + uploaded.name` after an upload, and `count: '1 file'` only for exactly one file or `<n> files` otherwise, including `0 files`. On a listing without an upload, `summary` is the count. Refresh rows come from the post-upload read, not from guessing that a new file was appended under the requested name.
- The screen POSTs `{}` on mount to `/intake/run`. Pressing `Add` sends the chosen file's bytes as base64 JSON; the host decodes them to a Buffer and enforces a bounded JSON body. On success the screen replaces the listing with the refreshed result, shows `Added <actual name>` and the refreshed count, and clears any earlier notice when a new file is chosen. On failure it shows the readable error, clears the success notice and keeps the previous listing. While busy or loading, `Add` is disabled and progress is shown. Zero files is a successful state with `No files in this folder yet`.
- Expose `intake_run` with optional `fileToAdd` (a workspace file path) and optional `action`. With no arguments it lists. A path is resolved against the execution workspace, read as raw bytes and passed to the same `run`; a missing or non-regular file gives a clear error. The tool returns `{ heading, summary, count, rows }` and renders those lines, so chat and the screen agree.
- Refuse an unknown action, and refuse `Add` with no chosen file as `Choose a file first.` A connector refusal such as a missing `/Intake` folder propagates as a readable error and never becomes an empty successful listing.

## Don't

- Do not list or count subfolders, sort away the connector's returned order, or format byte sizes with commas, units or rounding. The agreed screen shows raw integers followed by `bytes`.
- Do not announce the requested file name before the upload answers: Dropbox may autorename a collision, and the success line and refreshed rows must use the returned name.
- Do not append a local row as a substitute for the refresh. The proof requires a fresh list call after the upload.
- Do not pass the token, API bases or raw Dropbox requests into this app. They belong to the connector and its credential form.
- Do not omit the root sample `notes.txt`: evaluator uploads resolve `notes.txt` against the bundle root. A copy only under `test/` is not found by those journeys. The root sample and `test/notes.txt` are the same 1,024-byte fixture and contain no secret.

## Fallback

- Connector not installed or disabled: the app still opens and a list or add attempt says Dropbox is not connected. Install and enable the `dropbox` connector, then save its token under Plugins.
- No token or a refused token: the connector's readable message appears in the app's error area; no partial or fabricated listing is shown. The success notice is cleared on failure.
- Missing `/Intake`: the connector's HTTP 409 missing-folder refusal is shown; create `/Intake` in Dropbox or check the account and token.
- No real Dropbox call was made in this build. For real use, install and enable `dropbox`, save a real access token with `files.metadata.read` and `files.content.write` in its own form under Plugins, ensure `/Intake` exists, and open Intake from its tile on the Apps page. Opening it then proves the live account, folder and token.

## Prove it

Final folder fingerprint `096929d43f8bbcd42fc8041ddebe7d60f46010bb74f9f56c87e39e788d52f8a7`, session `ab95eb71-2dfa-485e-b877-fac1ed00c809`. All trials below ran on that fingerprint; no bundle file changed after them. Test settings and credentials were supplied only to trials and never written into the bundle.

- Stand-in: `connectors/dropbox.stand-in.mjs` beside the connector, never inside either bundle. It is dependency-free Node HTTP on loopback, accepts only the trial test credential and serves the documented POST routes with cursor pages. Ordinary mode has a twelve-file `/Intake` fixture for E4 and a `one` fixture for E5. A trial-only evaluator mode assigns fixtures per fresh app opening from a schedule outside both bundles. Each request is appended to a temporary log under `$TMPDIR`.
- E4, trial 25 (kind `app`, screen steps only, passed): the tile opened the app automatically and showed heading `Files in /Intake` and `12 files`; each of the twelve rows had the exact file name and raw byte size, from `welcome.txt` / `128 bytes` through `photo-badge.png` / `30720 bytes`. Both subfolders were absent. The `npm test` suite also checks the twelve-row projection independently of the browser.
- E5, trial 27 (kind `app`, passed, with `service_log` checked): the panel opened with `1 file` and `welcome.txt` / `128 bytes`. Choosing `notes.txt` in `File to add` and pressing `Add` showed `Added notes.txt`, refreshed to `2 files`, and listed `welcome.txt` then `notes.txt` / `1024 bytes`. The stand-in log contained exactly three requests: initial list `/Intake`, raw content-host POST `/content/2/files/upload` with `Dropbox-API-Arg` path `/Intake/notes.txt`, `mode: add`, `autorename: true`, 1,024 raw bytes whose SHA-256 matched the sample, then a fresh list `/Intake`. No API-host upload occurred.
- Tool coverage, trial 26 (kind `app` with a task and the same screen checks, passed 3/3): the task asked to use `intake_run` to list `/Intake` without adding anything and include `welcome.txt`; `expect_tool: intake_run`, `expect_text: welcome.txt`. The model called the tool, reported 12 files including the last row, and the screen still showed `12 files` and the last-page row. The tool reads real workspace bytes when `fileToAdd` is supplied; unit tests cover that path with the fixture, including autorename and the refreshed listing.
- Evaluator, trial 24 (`apps_trial` with `evaluator: true` on the final folder, passed): 5/5 held-out journeys on the app's screen. The host's three deliberately broken copies failed all their journeys (3 failed, 0 passed, kill rate 100%); these probes are not a named broken twin. An earlier evaluator run on the previous fingerprint stopped at the missing root sample `notes.txt`; adding the byte-identical sample at the bundle root and retrialling on the new fingerprint resolved it without changing app logic or the agreed plan.
- Unit and static checks: `npm test` passed all 10 tests and `apps_check` passed on the final folder. Tests cover twelve-row projection and folder omission, zero and singular counts, raw sizes, upload with autorename and refresh, missing file or invalid action, connector absence and error propagation, tool list/add parity, the route and its JSON/base64 errors, and loading without the connector.
- Not checked: the real Dropbox service, a real token and `/Intake`, and the rendered appearance in wide light, wide dark and narrow light. Pictures were taken but not visually reviewed. No named broken twin was run for Intake, so the entry remains `proposed`.
