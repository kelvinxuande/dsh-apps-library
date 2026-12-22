# Dropbox

List every file and folder in one Dropbox folder, following every cursor page, and upload a workspace file to a Dropbox folder through the Dropbox API. Other plugins can use the same operations through the `dropbox` service.

## Access token

The connector needs a Dropbox access token with `files.metadata.read` (to list) and `files.content.write` (to upload). Create an app in the Dropbox App Console with those scopes, then save an access token in the form on this page under Plugins. It is kept in the Harness credential store as `DROPBOX_ACCESS_TOKEN`, never written into a settings file and never shown again. Each call reads the token that is saved at that moment.

The `token` setting is a secret and exists only for a trial: a value given there is used in place of the saved one. Leave it empty in normal use.

## Settings

- `apiBaseUrl` defaults to `https://api.dropboxapi.com`, which serves `POST /2/files/list_folder` and `POST /2/files/list_folder/continue`.
- `contentBaseUrl` defaults to `https://content.dropboxapi.com`, which serves `POST /2/files/upload`.

Both accept HTTP(S) addresses with an optional path prefix and no query or fragment. Redirects are refused so the bearer token is not forwarded.

## Tools

- `dropbox_list_folder` — optional `folder`; omit it, or give `/`, for the root. The root travels as `""`, never `/`. Returns every entry with its type, name and optional path/id; files also have their byte size. A folder Dropbox cannot find comes back as a readable refusal result, `{ refused: true, status: 409, folder, message }` with no entries or count — never as an empty folder, and not as an exception.
- `dropbox_upload_file` — required workspace `path`, optional `folder` (default the root) and `autorename` (default true). The original file name becomes the Dropbox file name. The raw bytes travel as the request body with `Content-Type: application/octet-stream` and the arguments as ASCII-safe JSON in `Dropbox-API-Arg`. Files over 150 MiB (157,286,400 bytes) are refused before sending. The returned name and size are what Dropbox recorded; by default a taken name receives Dropbox's new name, such as `notes (2).txt`, and `autorename: false` asks for a conflict refusal instead.

HTTP 429 is waited out for its `Retry-After` (seconds or an HTTP date) or `error.retry_after`, then retried a bounded number of times. Other refusals and network failures are reported in words with the HTTP status and `error_summary` where Dropbox supplied one; a token is never included.

## Service

Apps ask for `ctx.dropbox`:

- `listFolder(folder)` resolves to `{ folder, count, pages, entries }`, and rejects with a readable error when Dropbox refuses the call (a missing folder is `HTTP 409`).
- `uploadFile({ name, bytes, folder, autorename })` accepts a Buffer, typed array or ArrayBuffer and resolves to `{ name, size, folder, path, id?, rev? }`. `autorename` defaults to true; pass false to refuse a taken name.
