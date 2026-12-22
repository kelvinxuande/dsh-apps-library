---
title: BytePlus ModelArk image generation
use_when: generate an image with BytePlus ModelArk (Seedream 5.0 pro or flash) from a prompt and optional reference images
status: proven
evidence:
  - session: 0a4aae83-5b6e-45b1-b6fc-2df285160d2b
    trial: 1
    fingerprint: ba8f26a1bf1ac7ea1c5d643d5230239f2a27ccc0f7a946c6d5d684e58fd71171
    twin:
      trial: 8
      fingerprint: d947a5f22abc104ef4b592b297723a8426f531ea86a107ce7b75e1c782e6e57b
      broke: the broken copy drops the Authorization header from image generation calls
      failed_on: 'expected tool modelark_generate_image returned a result: NO (every call of it failed); expected text in the answer: NO'
  - session: 218a4dc5-a663-470a-8f2a-84d166a7157e
    trial: 10
    fingerprint: ba8f26a1bf1ac7ea1c5d643d5230239f2a27ccc0f7a946c6d5d684e58fd71171
    twin:
      trial: 11
      fingerprint: 51592c8fd9eb3bd678e0680dabd9465da8e3ad1b1db74841e16ed299a5aa7099
      broke: the broken copy drops the Authorization header from image generation calls
      failed_on: 'the tool call failed with HTTP 401, so neither the tool result nor the expected text was returned'
proven_against: stand-in
dsh: '>=0.3.0-rc.4 <0.4.0'
checked: 2026-12-20
---

BytePlus ModelArk image generation, built and installed on 2026-12-20. Proven against the local stand-in only: no trial reached the real service.

Reused as built from the shared library in session `0a4aae83-5b6e-45b1-b6fc-2df285160d2b`: trialled again against the local stand-in on the unchanged folder fingerprint `ba8f26a1bf1ac7ea1c5d643d5230239f2a27ccc0f7a946c6d5d684e58fd71171`, with its broken twin failing the same trial, then installed with `plugin_manager install_bundle` (`application: "applied"`, enabled, version 0.1.0).

Apps that use it: Image Studio (installed) calls the `modelark` service through `ctx.modelark.generateImage`; the connector knows nothing about that app.

<!-- brief: written by apps_plan when the user agreed to the plan; edit it through apps_plan -->
## Brief

As found on 2026-12-20, before the build. What the build then proved is under the headings below.

- **Service:** BytePlus ModelArk image generation, one operation: POST {baseUrl}/images/generations. The default baseUrl is https://ark.ap-southeast.bytepluses.com/api/v3 (the connector builds that path). A JSON request carries model, prompt, optional image as one string or an array of accessible URLs or data URLs (Seedream 5.0 pro/flash accept up to 10 reference images), size, output_format (png or jpeg), watermark (boolean), and response_format (url or b64_json). Success is {created, model, data:[{url or b64_json, size, output_format}], usage}; data[].size is the actual pixel dimensions such as 2048x2048 and is what the app displays. Seedream 5.0 pro/flash size is either a tier (1K, 1.5K, 2K) or explicit WxH within 921,600 to 4,624,220 total pixels and aspect ratio 1/16 to 16. The 2K aspect presets become explicit pixel sizes: 1:1 2048x2048, 4:3 2368x1776, 3:4 1776x2368, 16:9 2816x1584, 9:16 1584x2816, 3:2 2496x1664, 2:3 1664x2496, 21:9 3136x1344. Input images may be jpeg, png, webp, bmp, tiff, gif, heic or heif, each up to 30 MB, more than 14 px in each dimension, 196 to 36,000,000 total pixels and aspect ratio 1/16 to 16, sent as data:image/<lowercase subtype>;base64,<data>. The docs list dola-seedream-5-0-flash-260915 (default) and dola-seedream-5-0-pro-260628 as the two Seedream 5.0 models, with the same size tiers and png/jpeg support.
- **Auth:** API key authentication: Authorization: Bearer <API key> on every request. The user obtains a long-lived key from BytePlus ModelArk API Key Management and saves it in the connector's own form under Plugins, where it is kept in the Harness credential store. The connector reads the saved key at call time; its optional apiKey setting, when set, is used instead for test servers. Missing or invalid credentials receive HTTP 401 Unauthorized with error type AuthenticationError.
- **Limits:** The Seedream 5.0 pro/flash IPM rate limit is 500 images per minute per model version per account. Exceeding it returns HTTP 429 TooManyRequests with code ModelAccountIpmRateLimitExceeded; the reference states no Retry-After wait for this refusal, so the connector reports it and does not automatically resend a billed generation. Generated URLs expire within 24 hours, so the connector requests b64_json and also handles a URL response by fetching the bytes immediately. Prompts longer than the recommended 600 English words or 300 Chinese characters may lose detail but are not refused by length alone.
- **Stand-in:** A local Node HTTP stand-in beside the connector serves POST /images/generations at the address supplied by the connector's baseUrl setting for a trial. It accepts only Authorization: Bearer <configured test key>; a missing or different credential gets the documented 401 AuthenticationError JSON. It validates the JSON request shape from the reference: nonempty prompt and valid model, size tier or WxH within the documented range, output_format png or jpeg, boolean watermark, response_format url or b64_json, and at most 10 well-formed image data URLs with lower-case format. A malformed request gets HTTP 400 InvalidParameter. Success returns {created, model, data:[{b64_json (a real PNG), size, output_format}], usage}; size tiers map to 1K 1024x1024, 1.5K 1536x1536, 2K 2048x2048, and explicit WxH is returned unchanged. Each request is logged to a temporary-file path with method, path, authorization scheme and body fields, and each decoded input image's SHA-256, so the trial can check what reached the service. A designated test prompt can return 429 for checking error handling.
- **Sources:**
  - https://docs.byteplus.com/en/docs/modelark/image-generation-tutorial (service, limits, stand_in)
  - https://docs.byteplus.com/en/docs/modelark/seedream-5-0-pro (service, limits, stand_in)
  - https://docs.byteplus.com/en/docs/modelark/image-generation-api (service, auth, limits, stand_in)
  - https://docs.byteplus.com/en/docs/modelark/base-url-and-authentication (auth, service)
  - https://docs.byteplus.com/en/docs/modelark/error-codes (auth, limits, stand_in)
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
