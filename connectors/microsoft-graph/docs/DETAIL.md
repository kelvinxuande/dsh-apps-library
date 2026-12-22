# Microsoft Graph

A native Microsoft Graph connector for the signed-in user's OneDrive. It lists files in a folder and uploads files to the `Handovers` folder. The native tools and the `microsoftGraph` service call the same functions.

## Settings

- `token`: a delegated Microsoft Entra access token for Microsoft Graph. It is a secret setting, read at each call. Create an app registration in Microsoft Entra, obtain a delegated token for the signed-in user (for example through MSAL/OAuth) with `Files.Read` to list and `Files.ReadWrite` to upload, and set it as `token`. The connector does not obtain or refresh tokens.
- `baseUrl`: the Graph root, defaulting to `https://graph.microsoft.com/v1.0`. A bare host gets `/v1.0`.

A missing or blank token is refused before any request. Graph's HTTP 401 is reported as a wrong or expired token, and HTTP 403 as missing permission. The bearer token is sent only to the configured Graph root; upload-session fragment requests never carry it.

## Tools and service

- `microsoft_graph_list_files` (`folder` optional, default `Handovers`): lists every file in the folder across all `@odata.nextLink` pages, skipping folders and OneNote packages. Returns `{ folder, count, files }` where each file has `name`, `size` and any available `id`, `lastModifiedDateTime` and `webUrl`. Use `/` or `root` for the drive root.
- `microsoft_graph_upload_file` (`path` required): reads a workspace file and uploads its bytes to `Handovers` through Microsoft Graph. Returns `{ name, size, message, id? }`; `message` is `Uploaded <name>, <size> bytes` from the completed driveItem.

The `microsoftGraph` service provides `listFiles(folder?)` and `uploadFile({ name, bytes })`. `bytes` may be a `Buffer`, `Uint8Array` or `ArrayBuffer`. `uploadFile` returns the same completion object as the tool, including `message`. The `OneDrive Handovers` app uses this service.

## Upload behavior

Every upload creates an upload session with `POST /me/drive/root:/Handovers/{file}:/createUploadSession`, the bearer token and a JSON item using `@microsoft.graph.conflictBehavior: "rename"`. The returned pre-authenticated `uploadUrl` is then sent raw bytes in order, one PUT at a time. Each PUT has `Content-Range: bytes first-last/total` and `Content-Length`, and never an `Authorization` header.

Each non-final fragment is exactly 327680 bytes (320 KiB); the final fragment is the remainder. The reported name and size come from the completed driveItem, so a server-side rename is shown accurately. An empty or malformed final success reply falls back to the sent name and total byte count. Nothing creates the `Handovers` folder implicitly; the folder must already exist.

HTTP 429 and temporary 500, 502, 503 or 504 replies are retried up to five times per request, waiting `Retry-After` or exponential backoff (500 ms doubling), and refusing a requested wait over 120 seconds. A fragment retry repeats the same range. A 404 on a fragment restarts the whole upload from a new session, up to twice. HTTP 409 conflicts and 507 insufficient-storage replies are reported with Graph's error name and message, without retrying.
