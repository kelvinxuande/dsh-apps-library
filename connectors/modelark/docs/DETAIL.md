# ModelArk image generation

Generate one image at a time through BytePlus ModelArk (Seedream 5.0 flash, Seedream 5.0 pro or newer Seedream 5.5) from a prompt and up to 10 optional reference images.

## API key

Create a long-lived API key in the BytePlus ModelArk console's API Key Management, then save it in the form below. It is kept in this Harness's credential store as `MODELARK_API_KEY`, never in the bundle or in the chat. Calls go to `https://ark.ap-southeast.bytepluses.com/api/v3/images/generations` with `Authorization: Bearer <key>`.

## Tool

- `modelark_generate_image`: generates an image and reports the model, pixel size and output format the service returned. Choose `dola-seedream-5-0-flash-260915` (default), `dola-seedream-5-0-pro-260628` or the newer `dola-seedream-5-5-261028`; a size tier (`1K`, `1.5K`, `2K`), a 2K ratio preset (`1:1`, `4:3`, `3:4`, `16:9`, `9:16`, `3:2`, `2:3`, `21:9`) or explicit dimensions; `png` (default) or `jpeg`; and whether to add the watermark (on by default). Reference images can be https URLs or base64 image data URLs.

Both models take the same 2K preset dimensions. Explicit dimensions need 921,600 pixels or more: Seedream 5.0 allows up to 4,624,220 pixels, while Seedream 5.5 allows up to 8,294,400 pixels with 16:9 at most 3840x2160. Aspect ratios must be from 1:16 to 16:1.

## Service for apps

The plugin provides the `modelark` service. Its `generateImage` operation takes the same options and returns the image bytes, MIME type, service-reported size and format. The key stays in this connector.
