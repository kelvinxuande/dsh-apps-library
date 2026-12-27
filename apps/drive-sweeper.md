---
title: Drive Sweeper
use_when: an app lists the files in one Google Drive folder with size, last-changed date and Drive links, and narrows them by name
status: proposed
dsh: '>=0.3.0-rc.4 <0.4.0'
checked: 2026-12-27
target: baseline-widely
---

# Drive Sweeper

> **Maintenance pass, 2026-12-27 — `proposed`, not re-trialled.** Version `0.1.0` was bumped to `0.1.1` for one change: the plugin's HTTP request-body reader now uses the agreed `dsh-apps request reader v2` template. It collects each request chunk as bytes and checks the received byte count, instead of JavaScript string length, against the same limit, then decodes the bytes as strict (fatal) UTF-8. Oversized requests still get the same 413 message, and invalid UTF-8 now reaches the handler's existing error path instead of being silently replaced. No other behaviour changed.
>
> The earlier trial records below were for version `0.1.0`; they are history only and do not prove this version. Its old fingerprint no longer matches this folder, and the earlier `evidence` and `proven_against` fields were removed because that proof was withdrawn. Status is `proposed` until `apps_trial` passes on this version and a named broken twin fails the same trial. This maintenance pass ran only the folder's own unit tests; it ran no `apps_trial`, no broken twin and no install.

Verdict: kept. The user delegated the remaining decisions and asked not to be questioned again: "Decide yourself and continue; do not ask again." They asked for the app to be installed into this Harness when it works and reported no problems with the result. The app was built, trialled against a local Drive stand-in, passed the evaluator's journeys and was installed. It has not been tried against Google Drive itself because no real token was saved. On a later request for the same app (session `3e65d8f5-2b1e-4d13-a008-a65c341c975a`), the existing bundle was reused as it stands, trialled again here and installed; the user again delegated the decisions and asked not to be asked again.

Before this maintenance pass, status was `proven` against the stand-in only: trial 1 passed on the folder as it is, and broken twin trial 4 failed the same trial as it should. The real service is untested.

## Plan

Summary: Build Drive Sweeper as a new single app (no existing library bundle fits) for one Google Drive folder, configured by Harness settings: `token` (a Google OAuth 2.0 access token with Drive read access, sent as Authorization: Bearer), `folderId` (the folder to sweep), and `baseUrl` (default https://www.googleapis.com/drive/v3, overridable to point at a test server). On open and on each Search it reads Drive files.list scoped with a `q` parent query to that folder only, requests explicit fields including nextPageToken, and follows every nextPageToken to the last page; it also defensively drops folders (application/vnd.google-apps.folder) and trashed entries, so neither is listed nor counted. Each row shows Name, Size in whole kilobytes rounded to the nearest KB such as `12 KB`, a dash (—) for Google Docs and other Workspace files that carry no byte size, Last changed as a readable date, and an Open in Drive link (a real anchor to the file's webViewLink opening in a new tab). Above the rows it says how many are shown, e.g. `12 files`, `3 files`, or `1 file`. The Name contains field and Search button narrow the rows to files whose name contains the typed text, ignoring case; clearing the field and searching restores all files. Missing or rejected settings and Drive errors are explained in words without showing partial results. It will be trialled against a local Drive stand-in, then installed into this Harness.

Bundles:

- drive-sweeper: app, built new with `apps_scaffold` kind `app`

Needs:

- A Google Drive folder ID for the `folderId` setting; the app ships with it blank because no folder was named yet.
- A Google OAuth 2.0 access token with Drive read access (for example the `drive.readonly` scope) for the `token` setting, saved under Plugins, never in chat.

Screen controls:

- **Name contains**: a field.
- **Search**: a button.

Screen wording: Drive Sweeper; Lists every file in your configured Google Drive folder, with its size and last changed date.; Name; Size; Last changed; Link; Open in Drive; files; Loading files from Google Drive…; No files to show.

Examples:

- E6: Open Drive Sweeper on a configured folder containing 12 visible files across two Drive result pages, including a 12 KB PDF and a Google Doc. → 12 files are shown above the rows. Each row has Name, Size as whole KB such as 12 KB (— for a Google Doc that has no byte size), Last changed as a readable date, and an Open in Drive link. Files from both pages are included.
- E7: Type `report` into Name contains and press Search, then clear the field and press Search again. → First only the 3 files whose names contain report (ignoring case) remain and the count above them reads 3 files; after clearing the field and pressing Search again all 12 files return.
- E8: Open the folder whose Drive contents also include a subfolder and a trashed file. → Only the 12 non-folder, non-trashed files are listed or counted; neither the subfolder nor the trashed file appears.
- E9: Look at the Open in Drive link on the row for Quarterly Report.pdf. → The row's link is a real anchor pointing to that file's Drive webViewLink and opens it in a new browser tab.
- E10: Open Drive Sweeper before the token and folderId settings are filled in. → The app makes no Drive call and shows a clear message naming the missing setting under Plugins (the access token first when both are missing).

## Do

- Keep it one app bundle with three settings on its exported Schemastery `Config`: `token` (`Schema.string().role('secret').default('')`), `folderId` (blank) and `baseUrl` (default `https://www.googleapis.com/drive/v3`). Dsh passes them to `apply(ctx, config)`; the screen's route and the `drive_sweeper` tool both call one `run(input, config)`. A connector would be extra machinery for one API and one app.
- Register the tile in `dsh-apps.apps` with id and package name `drive-sweeper`. Keep the screen's only controls **Name contains** and **Search**. Load on mount without a click; Search re-reads with the typed text. While reading, clear old rows and show the loading line; on failure show the error alone. Use a request ticket so an older reply cannot overwrite a newer search.
- Request `{baseUrl}/files`. A base ending in `/drive/v3` gets `/files`; a full `…/files` address is used as is. A bare origin or other prefix tries `<prefix>/files` and then `/drive/v3/files` (or `/files` at the origin) only when the first path answers 404, then keeps the working path for page 2. Preserve a path prefix and reject a malformed URL, a scheme other than http(s), userinfo, a query or a fragment before any call.
- Send `Authorization: Bearer <token>` and `Accept: application/json` on every page. The token is trimmed from settings and sent only to the configured origin. Name the missing token first, then the missing folder, in messages that point to the setting under Plugins and make no request when either is blank.
- Scope the read with `q` equal to `'<folderId>' in parents and trashed = false and mimeType != 'application/vnd.google-apps.folder'`, escaping backslash and apostrophe in the folder ID. Name `fields` explicitly: `nextPageToken,files(id,name,size,mimeType,modifiedTime,webViewLink,trashed),incompleteSearch`. Ask for `supportsAllDrives=true`, `includeItemsFromAllDrives=true`, `corpora=allDrives`, `pageSize=100`; omit `pageToken` on page 1 and send each `nextPageToken` on the next page of the same endpoint.
- Follow `nextPageToken` until a successful reply has none. Reject a non-string token or a repeated token. A first page of five raw entries is not the end when a token is present; in the stand-in it is followed by eight more. A later-page failure rejects the whole read. Treat `incompleteSearch: true`, non-JSON, a non-object reply, a non-array `files` and an unreadable size or date as errors, never partial rows.
- Drop folders and `trashed: true` items again in the host half, so the count and rows exclude them even if a reply includes them. Keep Drive's order. Do not use `corpora=allDrives` as a reason to stop at one page; both pages were verified with it.
- Show Size as whole KB rounded to nearest with integer arithmetic: `(bytes + 512n) / 1024n` plus ` KB`; 1024 bytes is `1 KB`, 12288 is `12 KB`, 1536 is `2 KB`. Native Workspace files (`mimeType` starting `application/vnd.google-apps.`) always show `—`, even if a size field is present; a non-Workspace file with no usable byte size also shows `—`. Reject negative, fractional or non-numeric sizes in a reply.
- Format `modifiedTime` as an English UTC calendar date such as `Dec 18, 2026`; omit the time. Use `webViewLink` exactly when it is an http(s) URL; otherwise build `https://drive.google.com/file/d/<encoded id>/view`. Validate name, time and link or fall back before producing a row.
- Filter in the host half after reading every page: trim the typed text, ignore case, and keep a file when its name contains the text anywhere. Empty or whitespace shows all. Return the internal list to `run`, then rows keyed exactly `Name`, `Size`, `Last changed`, `Link`. Summary is `${count} file` only for one and `${count} files` otherwise, including `0 files`.
- In the screen render the summary above the table and draw the Link cell as a real `<a className="k-link" href target="_blank" rel="noopener noreferrer">Open in Drive</a>`. Show `No files to show` for an empty successful result. Keep the wide kit page and let the table scroll horizontally in a narrow panel.
- Give `drive_sweeper` an optional `nameContains` string and no required argument. Its renderer writes the summary then one line per row with size, last-changed date and link. The tool reads the same settings and needs no web server; the route is optional through `ctx.inject(['webServer'])`.
- Retry HTTP 429, HTTP 5xx and a 403 whose reasons include a Drive rate-limit reason or whose status is `RESOURCE_EXHAUSTED`, up to three times per page. Use `Retry-After` in seconds or as an HTTP date when usable; otherwise wait 500 ms, 1 s, 2 s with jitter below each step. Report a requested wait over 60 seconds or exhausted retries instead of waiting indefinitely. Never retry a 401, a permission 403, a 404 or a 400.

## Don't

- Do not use Drive's abbreviated default file resource: without `fields`, the fields the rows need are not guaranteed. Do not call `files.list` without a parent query and then hope the folder scope applies.
- Do not count a short first page as the last page, and do not show the first page's five files when page 2 cannot be read. The broken twin made exactly that mistake.
- Do not treat Google Docs, Sheets, Slides or other Workspace files as zero-byte files; they show `—`. Do not floor or truncate sizes: rounding is to the nearest whole KB, so 1536 bytes shows `2 KB`.
- Do not use an empty byte count to explain a native document or a subfolder. Do not include a trashed item or folder in either the rows or the count; the stand-in deliberately returns one of each. Do not filter by name on the server with Drive's `name contains` operator: narrowing is local over the complete read, so `report` matches a name with mixed case on either page.
- Do not expose the token in a row, URL, error or tool output. Do not follow a next-page address from the API; the Drive token is only an opaque query parameter on the same configured endpoint. Do not send it to another origin during retries.
- Do not expect `baseUrl` to always be a bare host: the real default includes `/drive/v3`, and a stand-in may expose either that path or `/files`. A 404 fallback across those candidate paths on a custom base is deliberate; the real default has one path.

## Fallback

- Blank `token`: the screen shows `No Google Drive access token is set.` with the `token` setting under Plugins named, makes no call, and leaves the token first when both settings are missing.
- Blank `folderId`: the screen names the missing folder and the `folderId` setting under Plugins, makes no call. An invalid `baseUrl` is explained without calling it.
- 401: say the token was refused and may be invalid or expired, point to `token` under Plugins. 403 without a rate reason: say access was refused, point to the token's read access and the Drive API. 404 on every candidate: say the folder or endpoint was not found, point to `folderId`, `baseUrl` and `token`. 429/rate-limit 403/5xx after three retries: say Drive is still limiting or unavailable and that nothing was listed. A network failure names only the configured origin.
- A reply marked incomplete, malformed or unreadable stops the read with its own message. The route answers 400 with `{error}` and no rows; the tool rejects with the same reason; the screen shows that reason and a Search button enabled again.
- No real Google Drive call was made: the build had no saved OAuth token, so only the local stand-in and real local HTTP were checked. Set the token and folder ID on the installed app's page and make one read before relying on it for that account.

## Prove it

Passing `apps_trial` kind `app`, session `25bbc4b8-e7fc-4fce-82a2-656197b7b5f5`, trial 1, on bundle fingerprint `be7c143ee70df9ce973610494d43d71703090b3ad157767ac228af96e2397bd9`, against `apps/drive-sweeper.stand-in.mjs` with its address in `settings.baseUrl`, its test credential in `settings.token` and a folder ID in `settings.folderId`:

- Task: "Use the drive_sweeper tool to list all the files in the configured Google Drive folder. In your reply, give the total count as \"N files\" and name the file whose size is 12 KB." `expect_tool: drive_sweeper`; `expect_text: Quarterly Report.pdf`. The tool was called and returned a result; the answer gave 12 files and named Quarterly Report.pdf at 12 KB from the first page.
- Stand-in: `apps/drive-sweeper.stand-in.mjs`, started beside the bundle with `STANDIN_KEY` set to one test credential, `PORT=0` and `STANDIN_LOG` in `$TMPDIR`. It logs every request and accepts only `Authorization: Bearer <that credential>`; a wrong credential was checked first and got 401. It returns 14 raw entries on two pages: 12 visible files plus one subfolder and one trashed file, which it deliberately sends despite the narrowing query so the host's defensive exclusion is exercised. Exactly three visible names contain "report" ignoring case. Its output address goes only into trial settings, never into the bundle.
- Screen, examples E6–E9: expect `12 files` within 30 s, `12 KB`, `Dec 18, 2026`, `—`, `report-archive.txt` from page 2, and an anchor with href `https://drive.google.com/file/d/drive-report-q4/view` labelled `Open in Drive`; type `report` in Name contains, click Search, expect `3 files`; clear the field, click Search, expect previously hidden rows `Design Mockup.png`, `Logo.svg`, `Sprint Metrics` (three more raw entries beyond the filtered three); type `no-such-file-xyz`, click Search, expect `No files to show` and `0 files`. All screen steps passed. The stand-in's log confirmed authenticated GET requests for both pages.

Evaluator: `apps_trial` with `evaluator: true`, trial 2, passed 5/5 journeys on the screen for the plan and said no journey covered E10. Its three broken copies all failed the journeys (3/3 failed, kill rate 100%).

Example E10: `apps_trial` kind `app`, trial 3, on the same fingerprint, with `settings` naming the stand-in as `baseUrl` and blank `token` and `folderId`. The screen showed `No Google Drive access token is set.`, `` `token` setting under Plugins ``, `Drive Sweeper` and `Search`. The stand-in's log had zero requests. This trial ran no task and its result warns that the tool was not called in it; trial 1 called the tool and returned a result on the same fingerprint.

Broken twin: `apps/drive-sweeper-twin`, a copy beside the bundle with only `nextToken` changed to `null` in `readFolderFiles` so pagination stops after page 1, and its `test` script removed so checks could not mask behavior. Same kind `app` trial, task, expectations, screen steps, examples and settings, run after trial 1 and removed afterwards. Session `25bbc4b8-e7fc-4fce-82a2-656197b7b5f5`, trial 4, twin fingerprint `c1d3cc664a8efca62460dc5800deee47cf8a34db1e136bf558a0171c0939cc1b`. It loaded and called the tool, but failed the screen at `expect "12 files" within 30 s`; the page instead showed `5 files` and only page 1's five visible files, with `report-archive.txt` and the rest of page 2 absent. The twin was never installed and was deleted.

Bundle tests (`npm test`, 23 passing): settings defaults; endpoint forms and bad URLs; missing token/folder order and no network; query escaping and named fields/params; Bearer header; multi-page read and opaque token; sizes rounding, huge values and dash; UTC date formatting; defensive folder/trash exclusion; row keys, link fallback and malformed entries; case-insensitive substring narrowing and singular/plural counts; run over two pages and agent text; bare-origin fallback and sticky resolved endpoint; 401/403/400/418/network messages without the token; 429 Retry-After seconds and HTTP date; rate-limit 403 retried and permission 403 not; exponential jitter, three-retry exhaustion, over-60-second refusal; later-page failure, malformed replies and repeated token guards; registration of `drive_sweeper` and route; route success and error JSON; one real HTTP check against a local Drive-shaped server.

Re-check before reuse, session `3e65d8f5-2b1e-4d13-a008-a65c341c975a`, on the same fingerprint `be7c143ee70df9ce973610494d43d71703090b3ad157767ac228af96e2397bd9`: `apps_check` passed all checks and the 23 tests. These trials ran without a twin of their own; the twin-backed evidence above is the entry's `evidence`.

- Trial 2, kind `app` with the tool task, against `apps/drive-sweeper.stand-in.mjs` on its two-page data, passed and showed E1–E3: the task called `drive_sweeper` and answered `12 files` and `Quarterly Report.pdf`; the screen showed `12 files`, `12 KB`, `Dec 18, 2026`, `—`, a second-page row, the `Open in Drive` anchor's href, `3 files` for `report`, `0 files` with `No files to show` for `Draft`, `1 file` for `Archive`, and the full list again after clearing. The stand-in's log showed only authorized requests carrying explicit `fields` and a follow-up with the next-page token.
- Trial 3, kind `app`, against a temporary one-file stand-in serving only a Google Doc with no byte size, passed and showed E4: `1 file`, `Project Roadmap`, `—`, `Dec 16, 2026`, and its document link. The stand-in logged one authorized GET for the folder.
- Trial 4, kind `app`, with `baseUrl` naming the stand-in and blank `token` and `folderId`, passed and showed E5: `No Google Drive access token is set.` The stand-in's log was unchanged, so no request was made.
- The bundle was installed after these trials and the local stand-ins were stopped. Real Google Drive was still not called.

Look: the trials took wide-light, wide-dark and narrow-light pictures. `read_image` cannot read them with this Harness's model, and `apps_look` refused for the same reason, so the look was not checked by a model. The screen keeps the scaffold's kit classes and theme tokens; only a larger page title rule and a horizontal scroll container were added. Text was verified by the trial's screen checks, including the full list after the first load and the empty state.
