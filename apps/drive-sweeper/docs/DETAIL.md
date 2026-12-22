# Drive Sweeper

Lists every file in one Google Drive folder with its size, the date it last changed and a link that
opens it in Drive, and narrows the rows to names containing the text you type.

## Settings

Drive Sweeper is configured in this Harness's settings for the app (Plugins → Drive Sweeper). The
token is a secret; it is never written into the bundle or shown on the screen.

| Setting | What it is |
| --- | --- |
| `token` | A Google OAuth 2.0 access token with Drive read access, for example the `drive.readonly` scope. It is sent as `Authorization: Bearer <token>`. It must be created by you in Google's OAuth flow (or a test token from your stand-in). |
| `folderId` | The ID of the one folder to list. It ships blank. |
| `baseUrl` | Where the Drive API lives. Defaults to `https://www.googleapis.com/drive/v3`; point it at a compatible test server to try the app without Google. |

With `token` or `folderId` missing, the app says which setting is needed under Plugins and makes no
request. An invalid `baseUrl` is explained the same way. A refused token (401), refused access
(403), missing folder or endpoint (404), rate limit (429 or a rate-limit 403) and server failure
(5xx) each have their own message. Nothing is shown when a read fails partway through: errors are
reported without partial rows.

## What is listed

Opening the app reads the folder straight away. Each row is a file in that folder:

- **Name** — the file's name as Drive gives it.
- **Size** — whole kilobytes rounded to the nearest KB, with 1 KB = 1024 bytes and half a KB
  rounded up (12288 bytes shows `12 KB`). Google Docs, Sheets, Slides and other native Workspace
  files carry no byte size and show `—`, as does any file with no size field.
- **Last changed** — the file's `modifiedTime` as a readable calendar date in UTC, such as
  `Dec 18, 2026`.
- **Link** — an **Open in Drive** anchor whose `href` is the file's `webViewLink`, opening in a new
  tab. If Drive gives no usable `webViewLink`, the file's Drive address is built from its ID.

Folders (including subfolders of the configured folder) and anything in the bin are left out of
the rows and the count, both in the Drive query and again when replies are read. The count above
the rows says how many are shown, such as `12 files`, `3 files` or `1 file`.

## Narrowing and loading

Type into **Name contains** and press **Search** (or Enter). The rows narrow to files whose name
contains the typed text anywhere, ignoring case and surrounding spaces. Clearing the field and
pressing Search restores every file. While a read is running, the previous rows are cleared and
the screen says `Loading files from Google Drive…`. When a successful read has nothing to show,
the count reads `0 files` and the screen says `No files to show`. Errors replace the list rather
than sitting beside stale rows.

## How it reads Drive

The app calls `files.list` on `{baseUrl}/files`. A base ending in `/drive/v3` gets `/files`
appended; a full `…/files` address is used as given; a bare origin tries `/files` and then
`/drive/v3/files` if the first path is not found. The request is scoped to the configured folder:

```
'<folderId>' in parents and trashed = false and mimeType != 'application/vnd.google-apps.folder'
```

The folder ID is escaped for the single-quoted Drive query. The request names its response fields
explicitly (`nextPageToken,files(id,name,size,mimeType,modifiedTime,webViewLink,trashed),incompleteSearch`)
because `files.list` returns only an abbreviated file resource otherwise. It asks for
`supportsAllDrives=true`, `includeItemsFromAllDrives=true`, `corpora=allDrives` and `pageSize=100`.
Every `nextPageToken` is followed until a reply has none (the last page); a repeated token, or a
token of the wrong type, stops with an error. A reply marked `incompleteSearch: true`, malformed
JSON, an unexpected shape or an unreadable size or date stops with an error instead of showing a
partial list.

Rate-limit refusals (429, or 403 with a rate-limit reason or `RESOURCE_EXHAUSTED`) and 5xx replies
are retried up to three times per page. A usable `Retry-After` (seconds or an HTTP date) is
honored as given; otherwise the wait is exponential backoff with jitter, starting at 500 ms. A
requested wait longer than 60 seconds, or a fourth failure, is reported instead of waiting.

## Tool

`drive_sweeper` does the same work as the screen: it reads the configured folder and returns the
count as `summary` plus rows keyed `Name`, `Size`, `Last changed` and `Link`. Its optional
`nameContains` argument narrows by name the same way. Its answer for the agent is the count, then
one line per file with size, date and Drive link.

## Limits and privacy

The app only reads (`files.list`, GET); it never uploads, changes or deletes anything. The access
token is sent only in the `Authorization` header to the configured `baseUrl`, never in a URL or a
row. Results are not cached: opening the app and each Search read Drive afresh. The app lists only
files directly inside the one configured folder, not its subfolders. Google's per-user and
per-project list limits apply to real Drive calls.
