---
title: BytePlus ModelArk image generation
use_when: generate an image with BytePlus ModelArk (Seedream 5.0 pro or flash) from a prompt and optional reference images
status: proposed
dsh: '>=0.3.0-rc.4 <0.4.0'
checked: 2026-12-27
---

> **Maintenance pass, 2026-12-27 — `proposed`, not re-trialled.** Version `0.2.0` was bumped to `0.2.1` for one change: the plugin's HTTP request-body reader now uses the agreed `dsh-apps request reader v2` template. It collects each request chunk as bytes and checks the received byte count, instead of JavaScript string length, against the same limit, then decodes the bytes as strict (fatal) UTF-8. Oversized requests still get the same 413 message, and invalid UTF-8 now reaches the handler's existing error path instead of being silently replaced. No other behaviour changed.
>
> The earlier trial records below were for version `0.2.0`; they are history only and do not prove this version. Its old fingerprint no longer matches this folder, and the earlier `evidence` and `proven_against` fields were removed because that proof was withdrawn. Status is `proposed` until `apps_trial` passes on this version and a named broken twin fails the same trial. This maintenance pass ran only the folder's own unit tests; it ran no `apps_trial`, no broken twin and no install.

BytePlus ModelArk image generation, built and installed on 2026-12-20. The earlier build was proven against the local stand-in only: no trial reached the real service.

Reused as built from the shared library in session `0a4aae83-5b6e-45b1-b6fc-2df285160d2b`: trialled again against the local stand-in on the unchanged folder fingerprint `ba8f26a1bf1ac7ea1c5d643d5230239f2a27ccc0f7a946c6d5d684e58fd71171`, with its broken twin failing the same trial, then installed with `plugin_manager install_bundle` (`application: "applied"`, enabled, version 0.1.0).

Apps that use it: Image Studio (installed) calls the `modelark` service through `ctx.modelark.generateImage`; the connector knows nothing about that app.

<!-- brief: written by apps_plan when the user agreed to the plan; edit it through apps_plan -->
## Brief

As found on 2026-12-26, before the build. What the build then proved is under the headings below.

- **Service:** BytePlus ModelArk image generation: POST {baseUrl}/images/generations, with default baseUrl https://ark.ap-southeast.bytepluses.com/api/v3. The build already calls this for Seedream 5.0 flash (`dola-seedream-5-0-flash-260915`) and pro (`dola-seedream-5-0-pro-260628`); add the newer Dola-Seedream 5.5 model ID `dola-seedream-5-5-261028` as a third choice. The JSON request carries model, prompt, optional image as one string or an array of URLs or data URLs (5.5 supports text-to-image, single-image-to-image and multi-reference-to-image with up to 10 references), size, output_format (png or jpeg), watermark (boolean) and response_format. For 5.5, size is a tier (`1K`, `1.5K`, `2K`; default `2K`) or explicit widthxheight; total pixels must be 921,600 to 8,294,400 and aspect ratio 1/16 to 16, with 16:9 capped at 3840x2160. The documented 2K reference dimensions match the existing presets, such as 16:9 to 2816x1584. 5.5 supports png (default) and jpeg. Success is {created, model, data:[{b64_json or url, size, output_format}], usage}; data[].size is the actual dimensions to show unchanged.
- **Auth:** API key authentication: `Authorization: Bearer <API key>` on every request. The user creates a long-lived key in BytePlus ModelArk API Key Management and saves it in the connector's own form under Plugins, where it is kept in the Harness credential store and read at each call. The optional apiKey setting is only a test-server override. Missing or invalid credentials receive HTTP 401.
- **Limits:** Seedream 5.5 has a default rate limit of 50 images per minute (IPM): accounts with 5.5 enabled at or after 21:00 UTC+8 on November 30, 2026 have 50 IPM; accounts enabled earlier kept their previous limit through December 4, 2026 and then move to 50 IPM from December 5, 2026. Existing Seedream 5.0 pro/flash remain at the previously documented 500 IPM per model version per account. Seedream 5.5 accepts at most 10 reference images; inputs may be jpeg, png, webp, bmp, tiff, gif, heic or heif, each up to 30 MB, more than 14 px in each dimension, 196 to 36,000,000 total pixels and aspect ratio 1/16 to 16. Prompts over the recommended 600 English words or 300 Chinese characters may lose detail. Generated URLs expire within 24 hours, so the connector asks for b64_json and fetches a URL result immediately. Do not automatically resend a billed generation after a 429 or timeout.
- **Stand-in:** The existing local Node stand-in answers POST /images/generations for the trial. Extend it to accept the third model ID `dola-seedream-5-5-261028`, to validate the same JSON request shape (model, nonempty prompt, valid size, output_format, boolean watermark, response_format, up to 10 well-formed reference data URLs), and to return a real fixture image with service-reported size and format. For 5.5 it should accept explicit dimensions through 8,294,400 total pixels and enforce the 16:9 cap. It accepts only `Authorization: Bearer <configured test key>` and logs each request's model, prompt, size, output format, watermark and each decoded reference's SHA-256. It is not real ModelArk output.
- **Description:** None found: BytePlus publishes this API reference as HTML documentation; no public OpenAPI or other machine-readable specification was found on the pages read.
- **Sources:**
  - https://docs.byteplus.com/en/docs/modelark/seedream-5-5 (service, limits, stand_in)
  - https://docs.byteplus.com/en/docs/modelark/image-generation-api (service, auth, limits, stand_in)
<!-- /brief -->

## Do

- Register the host tool `modelark_generate_image` and provide the same operation as the `modelark` service (`generateImage(input)`). Image Studio and any later app call the service; the connector knows nothing about any app.
- Keep the scaffold's key form and credential route. Read the key at call time from the Harness credential store (`MODELARK_API_KEY`); `apiKey` in settings is only a test override. The optional `baseUrl` defaults to the documented BytePlus address.
- Send `POST {baseUrl}/images/generations` with `Authorization: Bearer <key>` and JSON `{model, prompt, size, output_format, watermark, response_format: 'b64_json', image?}`. One reference goes as a string, several as an array; URLs pass through and local bytes become canonical lower-case `data:image/<mime>;base64,...`.
- Accept the usual input spellings: tier aliases such as `1k` and `2k`, ratio names such as `16:9` or `16x9`, and format aliases such as `jpg` and `JPG`. Map the 2K ratio presets to the documented explicit dimensions, such as 16:9 to `2816x1584`; pass explicit `WxH` and tiers through.
- Validate before spending a call: nonempty prompt, one of the two Seedream 5.0 models, allowed size and format, boolean watermark, at most 10 references, and reference signatures and sizes. Sniff the returned bytes for their MIME type; return the service-reported `size` unchanged.
- Report HTTP 401/403 as a credential refusal, 429 as a rate-limit refusal without automatic resend, and 400 as an invalid or sensitive prompt. Fetch a URL result immediately without sending the API key to that URL.

## Don't

- Do not call the output checked against BytePlus: all evidence is from the stand-in. The stand-in returns a real PNG it draws itself and echoes the requested format; it is not a sample of the service's art or a guarantee of the bytes a real JPEG request returns.
- Do not automatically retry a billed generation after a timeout or a 429. Report it and let the user decide.
- Do not put the key in the bundle, an entry, a log or the chat. The user saves it in the connector's own form under Plugins.

## Fallback

Without a saved key the tool says the key is missing and where to save it. A refused key, exhausted IPM limit or network failure comes back as a readable tool error; no image is invented and no second request is sent. Apps should show that error as returned.

## Prove it

Final folder fingerprint `ba8f26a1bf1ac7ea1c5d643d5230239f2a27ccc0f7a946c6d5d684e58fd71171`, session `218a4dc5-a663-470a-8f2a-84d166a7157e`.

Reused build, session `0a4aae83-5b6e-45b1-b6fc-2df285160d2b`, on the same unchanged folder fingerprint:

- `apps_trial` kind `task`, trial 1: the model called `modelark_generate_image` for a default generation and answered with the returned `2048x2048`. Passed 3/3. Settings held only the local stand-in address and a test credential; the stand-in logged the default flash model, `2K`, `png`, watermark true and no references.
- Broken twin `modelark-twin`, trial 8, fingerprint `d947a5f22abc104ef4b592b297723a8426f531ea86a107ce7b75e1c782e6e57b`: the same trial, task, settings and stand-in. The copy loaded and called `modelark_generate_image`, but both calls failed with `ModelArk refused the API key (HTTP 401)` because the copy omitted the Authorization header. The trial failed 0/3 on `expected tool modelark_generate_image returned a result: NO` and `expected text in the answer: NO`. The twin folder was deleted; the original was never changed.
- `apps_trial` kind `app`, trial 3: the Plugins-page form passed every screen step, from clicking `ModelArk image generation` and typing a test credential into `API key`, through `Save key`, to `An API key is saved`. The task half also passed, calling `modelark_generate_image` and reporting `2048x2048`. The task half used the trial's `apiKey` setting because it has its own credential store, separate from the browser profile the form wrote to. Trial 2 had called the tool successfully but failed only `expect_text` because the answer wrote the size as `2048 × 2048`; trial 3 used `expect_text: 2048` and passed 3/3.
- Installed with `plugin_manager install_bundle`: `application: "applied"`, enabled, version 0.1.0. Still not checked against the real BytePlus service: only the local stand-in answered, and no real credential was saved or used.

- `apps_trial` kind `task`, trial 10: asked the model to generate "A calm tea house in the rain" with defaults and repeat the tool summary. Passed 3/3, calling `modelark_generate_image`; the final answer was `ModelArk generated an image with dola-seedream-5-0-flash-260915. Returned size: 2048x2048. Format: png.` Settings supplied only the stand-in address and a test credential.
- The same trial on `modelark-twin`, trial 11, loaded the tool and called it, but failed 0/3 with `ModelArk refused the API key (HTTP 401)` because the broken copy omitted the Authorization header. Broken copy folder fingerprint `51592c8fd9eb3bd678e0680dabd9465da8e3ad1b1db74841e16ed299a5aa7099`.
- An earlier `apps_trial` kind `app` passed 3/3 using the form under Plugins: saved a test key through the API key field, saw the saved status, then generated an image through the tool. Connector unit tests: 11 passing. `apps_check` passed.
- Not checked against the real service: no real credential was saved or used. The user can save a BytePlus ModelArk API key in the connector form under Plugins and run one minimal real trial.
