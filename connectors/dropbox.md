---
title: Dropbox
use_when: "an app needs Dropbox for one account"
status: proven
evidence:
  - session: ab95eb71-2dfa-485e-b877-fac1ed00c809
    trial: 30
    fingerprint: 07cd292c0b5bd208e427f6e42211e2699942b9e08601c995c837a73b5647a6db
    twin:
      trial: 31
      fingerprint: 51da009d1a6406050de1c8a2db13a1c1a2224376af8419c1c6cfb8ff038edac9
      broke: pagination stops after the first page; the second page is never fetched
      failed_on: 'expected text in the answer: onboarding-checklist.txt (answered Brand Assets.zip)'
proven_against: stand-in
dsh: '>=0.3.0-rc.4 <0.4.0'
checked: 2026-12-20
---

The user delegated the choices: "Decide yourself and continue; do not ask again." Dropbox was built, trialled and installed in this Harness as `dropbox` 0.1.0. It is `proven` against the local stand-in only: the real Dropbox service was not called and no real access token was used. Kind `task` trial 30 passed on the final folder and the same task failed on the broken copy in trial 31. Other passing trials on the same final folder covered the missing-folder refusal, raw upload, the credential form, and a task that used both tools.

Reused as built on this machine on 2026-12-20 (session `cf6d8a63-1d80-40b1-947b-111b68864a65`): nothing in the folder changed and its fingerprint stayed `07cd292c0b5bd208e427f6e42211e2699942b9e08601c995c837a73b5647a6db`. Fresh trials against the same local stand-in passed. Kind `task` trial 1 listed the root across all pages for E1; trial 3 uploaded the 1,024-byte workspace file to `/Intake` for E2; trial 4 returned the HTTP 409 refusal for `/Missing Folder` for E3. Kind `app` trial 5 saved a test token through the connector's own form under Plugins and then listed the root; kind `app` trial 6 saved the token and then uploaded and read `/Intake` back with `dropbox_upload_file` and `dropbox_list_folder`, showing E2 again. `plugin_manager` installed `dropbox` 0.1.0 with `application: applied`. Trial 2, an earlier upload-task attempt, was flaky only because its expected path changed when the stand-in autorenamed a repeated run; asking the model to report the tool's own confirmation made trial 3 pass 3/3, with no bundle change. No real Dropbox request was made.

<!-- brief: written by apps_plan when the user agreed to the plan; edit it through apps_plan -->
## Brief

As found on 2026-12-20, before the build. What the build then proved is under the headings below.

- **Service:** Dropbox for one account: list what is in a folder (including every cursor page) and upload one file to a folder. RPC listing is POST {apiBaseUrl}/2/files/list_folder with JSON args; continuation is POST {apiBaseUrl}/2/files/list_folder/continue with only the returned cursor. Upload is POST {contentBaseUrl}/2/files/upload with files.UploadArg JSON in the Dropbox-API-Arg header and the raw file bytes as the body. Defaults: apiBaseUrl https://api.dropboxapi.com and contentBaseUrl https://content.dropboxapi.com. Dropbox answers a path it cannot find with HTTP 409, not 404. The connector exposes a native dropbox service for other plugins and assistant tools for listing and uploading.
- **Auth:** OAuth 2.0 bearer token: the connector reads the access token from its token setting (or the token saved in its own credential form on the Dropbox page under Plugins, kept in the Harness credential store) and sends Authorization: Bearer <token> on both the JSON API and the content host. The user creates a Dropbox app in the App Console with the files.metadata.read and files.content.write scopes and generates an access token (or completes OAuth with those scopes). The connector never obtains, refreshes or stores the token in its code; a missing, blank or refused token is reported, never sent as an empty bearer. No token value belongs in the plan, an entry or chat.
- **Limits:** list_folder returns entries (files and direct subfolders), a cursor and has_more; when has_more is true, call list_folder/continue with the returned cursor until it is false, and a repeated cursor is treated as malformed. list_folder/continue takes only cursor, nothing else. Parallel continuation calls can hit rate limiting. HTTP 429 carries Retry-After (seconds or HTTP-date) and/or error.retry_after; wait that long before retrying the same request, bounded in retries and wait, then report a readable refusal. Single upload is limited to 150 MiB (157,286,400 bytes); larger files are refused before sending and upload sessions are out of scope. Upload arguments in the header must be ASCII-safe JSON, escaping non-ASCII and 0x7F as \uXXXX. Paths: the root is the empty string "", never "/"; other folder paths start with "/" and have no trailing slash or whitespace. 401 means a wrong or expired token; 403 means missing scope/permission; 409 path/not_found means the folder does not exist; other 409 conflicts and 5xx are reported with status and error_summary. No GET form exists for either operation. Redirects are not followed so the bearer token cannot leak.
- **Stand-in:** A local HTTP stand-in beside the bundle, configured only through trial settings apiBaseUrl, contentBaseUrl and token. It accepts only the documented POST routes and exact Authorization: Bearer test token; refuses GET, a wrong or missing token (401 invalid_access_token), malformed JSON or extra fields in list_folder/continue, and "/" as a root path (409 path/malformed_path). It pages a seeded folder into small cursor chunks, returns has_more and cursor, serves continuation only when the body is exactly the issued cursor, can answer a first continuation with HTTP 429 and Retry-After: 1 to prove the connector waits and retries, answers a missing folder with HTTP 409 error_summary path/not_found and error.path.tag not_found, and on the content host validates Dropbox-API-Arg is header-safe JSON with a valid destination path and checks the raw body, returning FileMetadata name/size (and applying autorename on a name conflict). It appends each request with method, address, headers/body summary and body SHA-256 to a log in the temporary folder. Ordinary mode serves a twelve-file /Intake fixture for the app; a trial-only evaluator mode assigns fixture states per fresh app opening without the bundles ever seeing it.
- **Sources:**
  - https://docs.dropboxapi.com/dropbox-api/docs/technical-reference/request-response-formats.md (service, auth, limits, stand_in)
  - https://docs.dropboxapi.com/dropbox-api/docs/get-started/authorization.md (auth)
  - https://docs.dropboxapi.com/dropbox-api/api-reference/user-endpoints/files/list-folder.md (service, limits, stand_in)
  - https://docs.dropboxapi.com/dropbox-api/api-reference/user-endpoints/files/list-folder-continue.md (service, limits, stand_in)
  - https://docs.dropboxapi.com/dropbox-api/api-reference/user-endpoints/files/upload.md (service, limits, stand_in)
<!-- /brief -->

## Do

- Keep the connector as the only holder of the Dropbox credential and API details. `token` is a secret setting read at each call, or the token saved through the connector's own form on the Dropbox page under Plugins. `apiBaseUrl` defaults to `https://api.dropboxapi.com` and `contentBaseUrl` defaults to `https://content.dropboxapi.com`; a trial may point either at a local stand-in. Never put a credential in an app, a plan, an entry or chat.
- Use `ctx.dropbox` or the two native tools: `dropbox_list_folder` takes `folder` (default `""` for the root), and `dropbox_upload_file` takes `folder`, `name` and either workspace `path` or raw `bytes`. The service throws on failure; the list tool returns a structured refusal for a missing folder instead of throwing.
- List with POST `{apiBaseUrl}/2/files/list_folder` and JSON `{"path": folder, "recursive": false}`. Root is `""`, never `"/"`; other folders are normalized to a leading slash and no trailing slash. While `has_more` is true, POST only `{"cursor": "<returned cursor>"}` to `{apiBaseUrl}/2/files/list_folder/continue`; reject a repeated or missing cursor and return no partial listing. Return `{ folder, count, pages, entries }`, keeping folders and files (files carry `size`).
- On HTTP 429 honor `Retry-After` (seconds or HTTP-date) or `error.retry_after`, waiting that long plus a small slack before retrying the identical request, bounded to 5 retries and 120 s. Do not retry permanent 4xx refusals or follow redirects. Map 401 to a readable token explanation, 403 to the required scopes, and other failures to status plus `error_summary` without echoing the token.
- Treat HTTP 409 with `path/not_found` as Dropbox's missing-folder answer, not as a 404 or an unexpected server error. The tool returns `{ refused: true, status: 409, folder, message }` and no count, entries or pages; the message names the folder and HTTP 409. The service and low-level functions still throw a `DropboxError` for callers that need to catch it.
- Upload one file with POST `{contentBaseUrl}/2/files/upload`, `Content-Type: application/octet-stream`, raw bytes as the body, and ASCII-safe `Dropbox-API-Arg` JSON containing the destination path plus `mode` and `autorename`. Escape non-ASCII and 0x7F as `\\uXXXX` in the header. Refuse files above 150 MiB (157,286,400 bytes) before sending. The content host is separate: an upload never goes to `apiBaseUrl`, and listing never goes to `contentBaseUrl`.
- Return the uploaded file's actual `name`, byte `size`, `folder` and `path`; Dropbox may autorename a collision. Keep the credential form route and locale from the scaffold so a user can save or replace the token under Plugins.

## Don't

- Do not use GET for either operation, send the bearer token to a redirected location, log or return the token, or treat a blank token as an empty bearer.
- Do not send `recursive: true`, extra fields on `list_folder/continue`, a numeric page parameter, or `"/"` for the root. The stand-in refuses those as Dropbox's contract does.
- Do not return the first page as if it were the whole folder. That is the broken twin: the root fixture has 11 entries over three pages, and stopping after page one answers only the first five.
- Do not attempt upload sessions for large files, copy the connector's request code into an app, or let an app read the token. Intake calls the `dropbox` service only.

## Fallback

- No saved or configured token: make no request and say that no Dropbox access token is saved, naming the Dropbox form under Plugins. A refused or expired token reports HTTP 401 and the same place to check; missing scopes report HTTP 403.
- A missing `/Intake` folder is reported as HTTP 409 with a readable refusal, never as an empty folder. The connector lists and uploads only; it does not create folders, so the user must create `/Intake` in Dropbox first.
- Real-service check not done. At handover only the local stand-in had answered. To use the real service, create a Dropbox app with `files.metadata.read` and `files.content.write`, save its access token in the connector's own form under Plugins, keep both base URLs at their defaults, ensure `/Intake` exists, then run one least-cost real read.

## Prove it

- Final connector fingerprint `07cd292c0b5bd208e427f6e42211e2699942b9e08601c995c837a73b5647a6db`; no bundle file changed after these trials. All trials used the local stand-in beside the bundle with its address and a test credential supplied only through trial settings. `npm test` passed 27 tests and `apps_check` passed on the final folder.
- Pagination, passing trial 30 (kind `task`, passed 3/3): "Use the Dropbox connector's listing tool to read every entry in the root folder. Then reply with only the exact name of the last entry in the list the tool returned, and nothing else." `expect_tool: dropbox_list_folder`, `expect_text: onboarding-checklist.txt`. The answer was `onboarding-checklist.txt`, the last entry on page three. The log showed the initial POST and both continuation POSTs for each run, with only returned cursors; the first continuation was answered 429 and retried after the advertised wait.
- Broken twin trial 31 (same task, settings and expectations, failed 0/3): a copy that breaks after the first page returned only the first five entries; the answer was `Brand Assets.zip`, so `expect_text: onboarding-checklist.txt` failed. The stand-in log showed only the initial list call and no continuation. The twin was deleted after the run.
- Raw upload, trial 10 (kind `task`, passed 3/3): uploading the 1,024-byte workspace sample `notes.txt` to `/Intake` returned name `notes.txt` and size 1024. The content-host log showed the exact bytes and SHA-256, the `/Intake/notes.txt` path, `autorename`, and no upload on the API host.
- Missing folder, trial 8 (kind `task`, passed 3/3): asking for `/Missing Folder` sent JSON path `/Missing Folder`; the stand-in answered HTTP 409 `path/not_found`; the tool returned a structured refusal whose text said Dropbox could not find the folder and named HTTP 409, with no entries or count.
- Credential form and both tools, trial 16 (kind `app`, passed 3/3): the screen saved a test token in the connector's own form under Plugins, showed that the token was saved, then the task uploaded `notes.txt` through `dropbox_upload_file` and read `/Intake` back through `dropbox_list_folder`; `expect_tool: dropbox_upload_file`, `expect_text: /Intake/notes.txt`. The earlier form-only trial 11 also passed on the same fingerprint.
- Not checked: the real Dropbox API, a real token's scopes or expiry, and a live `/Intake` folder. No `real: true` trial was run because no real credential was available.
