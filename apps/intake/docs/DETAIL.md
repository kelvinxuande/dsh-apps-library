# Intake

List the files directly in Dropbox's `/Intake` folder and add a chosen file to it, through the installed Dropbox connector. The app never reads a token or calls Dropbox itself: it uses the connector's `dropbox` service, so both the screen and the assistant's tool go through one set of requests.

## Before you open it

Install and enable the Dropbox connector and save a Dropbox access token with `files.metadata.read` and `files.content.write` in its form under Plugins. The folder `/Intake` must already exist in that Dropbox account. Without the connector, the app still opens and its callers say that the connector is not installed or enabled.

## Screen

Intake is on the Apps page, below Plugins in the sidebar. Opening it asks the connector for `/Intake` immediately; nothing has to be pressed to see the folder.

- **Files in /Intake** heads the listing card. The count is written `0 files`, `1 file`, `12 files`, and so on, counting files only. Each row gives the file's name and its byte size as a plain integer followed by `bytes` (for example, `welcome.txt` and `128 bytes`).
- Subfolders are omitted from the rows and from the count. All cursor pages are included, so files from later pages appear too.
- **File to add** is a file field that also accepts a drop. It takes up to 1 MB. The chosen file's name shows in the field.
- **Add** uploads the chosen file's exact bytes into `/Intake`, keeping its original name. A taken name is auto-renamed by Dropbox. On success the panel shows `Added <returned name>` (for example, `Added notes.txt`), then shows the refreshed count and rows with the new file included. Choosing another file clears the old confirmation.
- While opening, the card shows a progress indicator and `Loading files…`. While adding, the button is disabled and a progress indicator labelled `Adding` sits beside it.
- A failure (a missing or refused token, a missing folder, a network error) is shown in words in the panel. A failed opening does not claim `0 files`, and a failed Add clears any previous `Added` confirmation and leaves the last successful listing alone.

## Assistant tool

`intake_run` calls the same operation as the screen.

- Omit `fileToAdd` (and `action`) to list `/Intake`. The result gives the heading, the count and one row per file with `Name` and `Size`, and the rendered text lists every file as `<name> — <size> bytes`.
- Give `fileToAdd` as the path of a workspace file (optionally with `action: "Add"`) to upload it. The tool reads that file and hands its name and bytes to the connector's `uploadFile` with `folder: "/Intake"` and `autorename: true`. After the upload it lists the folder again. Its success reads `Added <returned name>`, the refreshed count, and the refreshed rows; a failed upload is reported as an error, never as `Added`.
- The tool reads files relative to the session workspace and refuses a missing path, a path that is not a regular file, or an empty path. It uses no browser route in a headless session.

## Made of

The connector's `listFolder('/Intake')` supplies every entry over all cursor pages. Intake keeps only entries whose type is `file`, preserves Dropbox's order, and formats each size without rounding or thousands separators. A successful `uploadFile` resolves to the file name Dropbox actually recorded (including any auto-renamed name); Intake uses that for `Added …`. The host half is one operation, `run`, called by the screen's `/intake/run` route and by `intake_run`.
