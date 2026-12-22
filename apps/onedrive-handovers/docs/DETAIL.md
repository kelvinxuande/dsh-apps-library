# OneDrive Handovers

Choose a file and upload it to the `Handovers` folder in OneDrive. The same operation works from a
panel at the foot of the sidebar, from the app's tile on the Apps page, and from chat.

## Where to find it

- **Sidebar panel.** OneDrive Handovers sits in the sidebar footer, under Settings, while the sidebar
  is wide. A collapsed sidebar hides it; widening the sidebar brings back its selection and last
  answer. The panel also steps aside while the app's own tile is open, so there is only one file
  field at a time.
- **Apps page tile.** The **OneDrive Handovers** tile below Plugins opens the same panel as a
  centered view up to 480 px wide.
- **Chat.** The tool `onedrive_handovers_run` uploads a workspace file through the same operation.

The panel has two controls:

- **File to upload** — choose any file from the computer, of any type or size. There is no
  client-side size limit and no fixed request-body limit. The chosen filename appears under the
  label. Once an upload is confirmed the field is cleared and the browser's reference to the file
  is released; the completion line stays on screen, and the same file can be chosen again for a
  later upload. A failed upload keeps the file selected so it can be retried.
- **Upload** — sends it. The field and button are disabled while the upload is in flight.

The status line shows one of:

- `No file uploaded yet. Choose a file, then press Upload.` before anything is sent
- `Uploading…` while the file is being sent and the upload session runs
- `Uploaded notes.txt, 1024 bytes` when Microsoft Graph reports completion; a name conflict may
  rename the file, in which case the completed name and size are shown
- the reason, in words, when the file cannot be read, the connector is missing, or the upload
  fails. A previous success is cleared when a new upload starts, and no success is shown beside an
  error.

An empty file is allowed and reports `0 bytes`.

## Chat tool

`onedrive_handovers_run` takes:

- `fileToUpload` (required): the path of a workspace file, relative to the workspace or absolute.
  The basename is used as the OneDrive filename, which must not contain path separators, control
  characters or line breaks. The file must be a regular file; it may be of any size.
- `action` (optional): `Upload`; it may be left out.

It resolves to `{ summary, name, size }`: the completed name and size, and the line
`Uploaded <name>, <size> bytes`. A missing path, a directory or an unreadable file is reported
before the connector is called.

## How it works

The browser never talks to Microsoft Graph and holds no credential. It POSTs the chosen file
itself as the body of one same-origin request to `/onedrive-handovers/run`, with
`content-type: application/octet-stream` and the filename percent-encoded in `x-file-name`. The
bytes are not converted to JSON or base64, so the request is the same size as the file and there
is no fixed cap on it. The host half reads the request stream in order into one buffer and keeps
every byte, including none at all for an empty file. It decodes the filename and passes
`{ name, bytes }` to the shared operation. A request without a filename gets HTTP 400 and the
prompt to choose a file; a malformed encoded name or a body stream that fails while being read
gets HTTP 400 with a stable "could not be read" sentence.

The route and the chat tool both call the host half's one operation, `run`. `run` validates the
file, then calls `uploadFile({ name, bytes })` on the `microsoftGraph` service provided by the
Microsoft Graph connector. That connector owns the access token, the upload session, chunked
upload, retries and the wording of service errors. This app makes no HTTP request of its own and
keeps no copy of any Graph code. In particular, the app does not split files: it hands over the
whole file, and the connector sends every upload through a Graph upload session in sequential
fragments, non-final fragments being 327680 bytes (320 KiB).

The route answers a success with `{ summary, name, size }` and a failure with a non-2xx status and
`{ error }`. The browser shows `error` word for word, so a refused token appears as Microsoft
Graph's own message, for example: `Microsoft Graph refused the access token (HTTP 401). Check the
connector's token setting; it may be wrong or expired.` Other methods than POST get HTTP 405; a
missing filename, an unreadable request or a file the connector refuses gets 400, or the status
the connector's error carries.

## Requirements and settings

This app has no settings of its own. It needs the **Microsoft Graph** connector installed and
enabled under Plugins, with a valid delegated Microsoft Graph access token and the Graph base
address configured there. Without the connector, the panel stays usable but an upload tells the
user to install and enable it, and the chat tool is not offered. The connector's settings,
including its secret token, belong to the connector and are never shown or stored by this app.

The route exists where DSH runs its web server, which serves the panel. The chat tool also works in
a headless profile with the connector present.

## Sample files

The bundle folder carries four fixtures for its tests and trial journeys; they are not part of the
installed package and the app does not read them on its own.

- `notes.txt` — 1024 bytes of plain text, the small upload sample that exercises a single-fragment
  upload session.
- `handover.bin` — 995385 bytes of binary data, byte-for-byte the same fixture as the connector's
  large upload sample. It exercises the connector's four-fragment upload.
- `large-handover.bin` — 2500000 bytes of deterministic binary data (SHA-256 blocks of a counter
  prefix, truncated to length). It is larger than the app's former 1,000,000-byte cap and
  exercises an eight-fragment upload through the panel and the chat tool.
- `handover-checklist.txt` — 86 bytes of plain text, the workspace sample for the chat tool.
