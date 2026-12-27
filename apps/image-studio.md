---
title: Image Studio
use_when: generate images from a prompt and up to 10 optional reference images through BytePlus ModelArk, see the returned image and its size, and download it
status: proposed
dsh: '>=0.3.0-rc.4 <0.4.0'
checked: 2026-12-27
target: baseline-widely
---

# Image Studio

> **Maintenance pass, 2026-12-27 — `proposed`, not re-trialled.** Version `0.2.0` was bumped to `0.2.1` for one change (in both request-body readers, for generating and for downloading): the plugin's HTTP request-body reader now uses the agreed `dsh-apps request reader v2` template. It collects each request chunk as bytes and checks the received byte count, instead of JavaScript string length, against the same limit, then decodes the bytes as strict (fatal) UTF-8. Oversized requests still get the same 413 message, and invalid UTF-8 now reaches the handler's existing error path instead of being silently replaced. No other behaviour changed.
>
> The earlier trial records below were for version `0.2.0`; they are history only and do not prove this version. Its old fingerprint no longer matches this folder, and the frontmatter carries no `evidence`. Status remains `proposed` until `apps_trial` passes on this version and a named broken twin fails the same trial. This maintenance pass ran only the folder's own unit tests; it ran no `apps_trial`, no broken twin and no install.

Verdict: kept, recorded with `apps_verdict`. Asked whether to keep what was built, the user answered `Decide yourself and continue; do not ask again.` The delegated decision is to keep the working app and its connector installed; the user reported no problem. Image Studio was built and installed with `plugin_manager install_bundle` in session `218a4dc5-a663-470a-8f2a-84d166a7157e` (`application: "applied"`, enabled, version 0.1.0). In session `0a4aae83-5b6e-45b1-b6fc-2df285160d2b` the same library folder was reused as built, trialled again against the local stand-in on its unchanged fingerprint, and installed here with `plugin_manager install_bundle` (`application: "applied"`, enabled, version 0.1.0).

Before this maintenance pass, status was `proposed`: there was no named broken twin for the app. It was built on the `modelark` connector as it stood then; that connector also changed in this pass and is no longer recorded as proven. The screen's appearance was not visually reviewed because this Harness has no image-reading model; in the reuse session `apps_look` and `read_image` both refused for that reason.

## Plan

Summary: Reuse the ModelArk connector and Image Studio app already built in the shared bundle library, then verify them in this Harness and install them. Image Studio generates an image from a prompt and up to 10 optional reference images, shows the service-reported pixel size under the image, and offers a download. The connector keeps the user's ModelArk API key in its own Plugins-page form and offers `baseUrl` and `apiKey` settings for test servers.

Bundles:

- modelark: connector, reused as built (originally built new with `apps_scaffold` kind `tool` in session `218a4dc5-a663-470a-8f2a-84d166a7157e`)
- image-studio: app, reused as built (originally built new with `apps_scaffold` kind `app` in session `218a4dc5-a663-470a-8f2a-84d166a7157e`)

Needs: a BytePlus ModelArk API key, saved by the user in the modelark connector's own form under Plugins; never in chat. Trials used only a local stand-in and a test credential in settings.

Screen: Prompt; Model list (dola-seedream-5-0-flash-260915, dola-seedream-5-0-pro-260628); Size list (2K, 1K, 1.5K, 1:1, 4:3, 3:4, 16:9, 9:16, 3:2, 2:3, 21:9); Output format list (png, jpeg); Watermark checkbox; Input images file control taking several files; Generate and Download buttons. The screen shows `Describe the image you want, then press Generate.`, `Generated image`, `Generating…`, `Your image will appear here after you press Generate.`, `Saved as `, `You can add up to 10 input images.` and `Enter a prompt before generating.`.

Examples:

- E1: Type `A calm tea house by a lake at dawn`, leave the defaults (flash model, 2K, png, Watermark ticked), add no images, press Generate. → The image is shown with `2048x2048` under it and Download is offered. ModelArk receives the prompt, flash model, `2K` and `png`, with watermark true.
- E2: Type `A lantern-lit street in the rain, cinematic`, choose Size `16:9` and Output format `jpeg`, untick Watermark, keep the flash model, add no images, press Generate. → The image is shown with `2816x1584` under it; ModelArk receives the prompt, explicit `2816x1584`, `jpeg` and watermark false.
- E3: Choose Model `dola-seedream-5-0-pro-260628` and Size `1K`, add `test/reference.png` and `test/reference-2.png`, type `Combine both reference scenes into a single illustration`, keep `png` and Watermark ticked, press Generate. → Both files reach ModelArk with the prompt, pro model, `1K`, `png` and watermark true; the returned `1024x1024` image is shown.
- E4: Choose `test/reference.png` eleven times, type `A quiet harbor at dusk`, press Generate. → Generation stops before ModelArk is called and the screen shows `You can add up to 10 input images.`
- E5: Leave Prompt empty and press Generate. → Generation stops before ModelArk is called and the screen shows `Enter a prompt before generating.`

## Do

- Keep one `run(input, { service })` for the screen route, the agent tool and unit tests. It calls only `ctx.modelark.generateImage`, never the connector's HTTP code or credential. Register the tool as `image_studio_run`; it accepts local paths, reads the files and returns `{ summary, size, format, model }`.
- Keep the screen's controls and wording exactly as the agreed screen lists them, using the scaffold kit. Defaults are flash, 2K, png and watermark checked. The model list holds the two exact Seedream IDs; the size list includes tiers and the 2K aspect presets.
- Trim the prompt and refuse an empty one with `Enter a prompt before generating.`. Refuse more than 10 files with `You can add up to 10 input images.` before any service call. Check the file count before the empty prompt: an over-limit selection must show the ten-image message even when Prompt is also empty, while an empty prompt with no excess files still shows the prompt message. The client adds every chosen file, including files with the same name, and lets the host enforce the count; each listed file has a Remove button.
- Read each selected File in the browser as a data URL, enforce 30 MB per file there, and POST one JSON request with every value to `ROUTE` (`/image-studio/run`). Keep the returned bytes on the host and return the image to the screen as a `data:` URL. The GET restores the latest result while the Harness process lives.
- Show the image only after the model's bytes arrive, with `result.size` beneath it unchanged from the service's `data[].size`, never from the requested size. Display `Generating…` while working and keep the previous image on error. Reset the validation prompt focus on the empty-prompt error.
- Show the new result and clear the busy state together. Otherwise the image text can appear while Download is still disabled; the first screen trial failed its Download step for exactly that reason.
- Download through the POST `FILE_ROUTE` (`/image-studio/run/file`) using the result id. The host returns the exact bytes with image content type, filename and attachment headers; the client clicks a temporary blob link and then says `Saved as <filename>.`. Defer revoking the blob URL so the browser can take the file.
- The tool uses the same `run`, with the defaults when optional arguments are absent. The screen returns only presentable metadata and a data URL, never a Node Buffer; the tool returns the service-reported size so the model can say it without seeing pixels.

## Don't

- Do not put the empty-prompt check back ahead of the image-count check. The evaluator's fresh E7 journey starts with an empty prompt and eleven references; prompt-first validation showed the wrong message. Count-first validation passes E7 and still gives E8 its prompt message.
- Do not rename the agreed controls or validation wording to fit a test. The revised plan names the exact messages and the fixture paths `test/reference.png` and `test/reference-2.png`; the screen and the tests use those.
- Do not treat the stand-in's PNG as a sample of real ModelArk output. It exists to prove request shape, returned size display, validation and download plumbing. No real API call was made and the artwork was not visually inspected.
- Do not persist or expose the key in app state, results, filenames, the generated image or logs. The connector owns the key.
- Do not assume the app keeps an image across a Harness restart: the latest result lives in the host module's memory for the running process, not durable storage or a gallery. Only the last result is downloadable.

## Fallback

If the ModelArk connector is absent, Generate and the tool report that it is not available. A missing, refused or rate-limited key and network errors come from the connector as readable errors and the screen shows them without replacing the last successful image. With no generated image yet, Download is disabled and the card shows `Your image will appear here after you press Generate.`. The app needs a browser with fetch, Blob and FileReader for its screen; its agent tool still works headless when the connector is present.

## Prove it

Reused build, session `0a4aae83-5b6e-45b1-b6fc-2df285160d2b`, on the same unchanged folder fingerprint `0912aa28133e896ce5835025b87efd4b99e9c0d7810b283f6a8894770c23dfe9`:

- `apps_trial` kind `app`, trial 7, `screen_first: true`, examples `["E1","E2","E3","E4","E5"]`, with the `modelark` connector installed beside the app and its settings pointing only at the local stand-in with a test credential: passed 3/3. The trial opened the app from its tile on the Apps page and saw the lead and empty-state wording. With defaults it generated from the tea-house prompt and showed `2048x2048`; Download then showed `Saved as image-studio-…`. It set the lantern prompt, `16:9`, `jpeg` and no watermark and saw `2816x1584`. It chose pro, `1K`, `png` and watermark, uploaded `test/reference.png` and `test/reference-2.png`, entered the combine prompt, generated and saw `1024x1024`. It removed both references, cleared Prompt and pressed Generate and saw `Enter a prompt before generating.`. It then entered `A quiet harbor at dusk`, added `test/reference.png` eleven times and pressed Generate and saw `You can add up to 10 input images.`.
- The stand-in log verified by that trial held successful calls for the three generated cases: flash with `2K`, `png` and watermark true returned `2048x2048`; flash with explicit `2816x1584`, `jpeg` and watermark false returned `2816x1584`; pro with `1K`, `png`, watermark true and two decoded PNG references returned `1024x1024`. The SHA-256 of those two decoded images matched the bundle fixtures (`a18931792370…` and `b48733ac8ee2…`). Neither the empty-prompt submission nor the eleven-file submission sent a request to the stand-in.
- The after-screen task named the app's tool, `image_studio_run`, and called it with the tea-house prompt and defaults. It returned a result and the final answer reported `2048x2048` (PNG). The stand-in logged that tool call as flash, `2K`, `png`, watermark true, returning `2048x2048`.
- Trials 4, 5 and 6 of this session failed on the trial steps, not on the app. Trial 4 ran the tool task first, so its generated image was already restored when the screen steps expected the empty state; `screen_first: true` fixed that. Trial 5 clicked Generate before entering a prompt, so the app correctly showed `Enter a prompt before generating.`. Trial 6 expected `reference-2.png` after a later step, when the file list already showed it; the expectation was redundant and was removed. Trial 7 with the corrected steps passed.
- `plugin_manager install_bundle` on the unchanged folder returned `application: "applied"`, enabled, version 0.1.0. The ModelArk connector was installed first from its unchanged folder; its own fresh trials and broken-twin result are in its entry. Only the local stand-in answered, and no real BytePlus credential was saved or call made. The look was again not checked: both `read_image` and `apps_look` refused because the running model does not accept images.

Original build, session `218a4dc5-a663-470a-8f2a-84d166a7157e`:

Final folder fingerprint `0912aa28133e896ce5835025b87efd4b99e9c0d7810b283f6a8894770c23dfe9`, session `218a4dc5-a663-470a-8f2a-84d166a7157e`.

- `apps_trial` kind `app`, trial 14, `screen_first: true`, examples `["E1","E2","E6","E7","E8"]`: passed 3/3. On the opened tile the screen showed its lead, empty-state wording and every planned control. With defaults it generated and showed 2048x2048, then Download confirmed `Saved as image-studio-…`. It chose 16:9, jpeg and no watermark and saw 2816x1584. It cleared Prompt with no references attached and saw `Enter a prompt before generating.`. It then left Prompt empty, added `test/reference.png` eleven times and pressed Generate and saw `You can add up to 10 input images.`. It removed those eleven files, chose the pro model, 1K, png and watermark, uploaded `test/reference.png` and `test/reference-2.png`, typed a prompt, generated and saw 1024x1024. The after-screen task called `image_studio_run` and answered `Generated image · 2048x2048 · png`.
- The stand-in log for trial 14 held twelve successful requests: four distinct calls, each appearing three times. The default call used flash, 2K, png, watermark true and returned 2048x2048. The landscape call used explicit 2816x1584, jpeg, watermark false and returned 2816x1584. The reference call used pro, 1K, png, watermark true with two decoded PNGs whose SHA-256 matched the bundle fixtures, and returned 1024x1024. The tool call used flash, 2K, png and returned 2048x2048. The invalid E7 and E8 submissions produced no calls.
- Bundle tests `npm test`: 8 passing, covering argument normalization and validation (including count-before-prompt precedence), default and explicit requests, image handling, present/fileOf, routes and download headers. `apps_check` passed.
- Evaluator (`evaluator: true`), trial 15 on this same final folder: passed, 6/6 journeys on the app's screen. The host also broke the app three ways and ran the same journeys; 3 failed and 0 passed (kill rate 100%; nothing is held to that count). The evaluator's stand-in traffic was seven successful requests: three default generations, two explicit 2816x1584 jpeg calls without watermark, one pro 1K call with two references matching the fixture hashes, and one pro 1K call without references. There were no refused or over-limit calls.
- Trial 13, the first evaluator run on the earlier folder, passed 5/6 and failed E7: its fresh journey had an empty prompt and eleven references, so prompt-first validation showed `Enter a prompt before generating.` instead of the count message. The app now checks the count first; trials 14 and 15 passed on that fix. Earlier evaluator attempts before the plan was clarified could not write valid journeys at all; the agreed revision named the fixtures and exact messages.
- `plugin_manager install_bundle` on the final folder returned `application: "applied"`, enabled true, version 0.1.0. The bundle was not changed after trial 15.
- Look was not checked: the trial named wide-light, wide-dark and narrow-light pictures, but this harness's model does not accept images (`read_image` refused). `apps_look` was unavailable for the same reason. Styling uses only scaffold kit tokens, so light, dark and narrow render from the same controls, but actual spacing, contrast and truncation were not visually reviewed.
- ModelArk was exercised only through the local stand-in. No real BytePlus credential was saved or call made, so generation against the real service was not checked.
