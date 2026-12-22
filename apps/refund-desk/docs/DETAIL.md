# Refund Desk

Shows every charge in your Stripe account as a row, with a count above it and a full refund on each row that has not been refunded yet.

## Settings

- **`apiKey`** (secret): a Stripe secret key. It is sent with HTTP Basic authentication as the username with an empty password. Reading charges needs access to Charges; pressing Refund needs access to Refunds as well. A sandbox (`sk_test_…`) or live key works, and a restricted key with only those permissions is safer. The key is never shown on the screen, written into the bundle, or put in a charge's idempotency key.
- **`baseUrl`**: the Stripe API address. The default is `https://api.stripe.com`. Point it at a test server to try the app without touching Stripe; a trailing slash or `/v1` is accepted, and `http://127.0.0.1:…` works for a local stand-in. An address with a username, password, query or fragment is refused.

Save both in the app's settings under Plugins. With no `apiKey` the app says so before making any request. A key Stripe refuses (HTTP 401) is reported in words naming the setting, and no rows or count are shown.

## Screen

Opens from its tile on the Apps page and reads the charges straight away.

- **Count**: how many charges are shown, for example `12 charges`, `1 charge` or `0 charges`, above the rows. It counts refunded charges too.
- **Rows**, in Stripe's order (most recent first): the charge's **Description**, the customer's id under **Customer ID** (Stripe sends the id, not a customer object, and the app never expands it), and the **Amount** in dollars and cents. Stripe's integer minor units are converted exactly: `4500` is `$45.00`, `5` is `$0.05`, `123456` is `$1,234.56`. A charge without a description shows `No description`; one without a customer shows `No customer`.
- **Status**: a charge that is already refunded in full shows `Refunded` and has no button. Every other row (including a partially refunded one) has a quiet `Refund` button.
- **Refund**: sends `POST /v1/refunds` with a form-encoded body containing only `charge=<the charge id>` — no `amount`, so Stripe refunds the whole charge (or all that remains unrefunded). The row shows `Refunding…` while it waits and changes to `Refunded` only after Stripe confirms. A refusal keeps the row and its button and shows the reason. With no charges the screen reads `0 charges` and says `No charges found in this Stripe account.`

## What it sends

- **Listing**: `GET /v1/charges` with `Accept: application/json`, authenticated by `Authorization: Basic base64(apiKey + ":")`. No `limit` is sent, so Stripe's default page of 10 charges is used. While `has_more` is true, the next request adds `starting_after=<the id of the last charge on the previous page>`. Every page is read before anything is shown; a failed or malformed page fails the whole listing rather than showing a partial account. The order Stripe returns is kept.
- **Refund**: `POST /v1/refunds` with `Content-Type: application/x-www-form-urlencoded`, `charge=<encoded id>` and the same Basic authentication. Every refund request also carries `Idempotency-Key: refund-desk-full-<charge id>`, derived from the charge id so it is the same on the first attempt, on a second press after a failure, and on a retry after a dropped connection, even after the app restarts. It contains no key material or customer data.
- **Dropped connections**: a request whose connection fails is retried up to four times with short exponential backoff, sending the identical method, headers and body. For a refund that means the same Idempotency-Key, so Stripe's saved response is returned instead of a second refund. If all attempts fail, the row is not marked refunded; pressing Refund again is safe because it reuses the key. A successful reply whose body is missing still counts if Stripe answered 2xx. If Stripe refuses a repeat because the charge `charge_already_refunded`, the app reports it as refunded and shows `Refunded` on the row.
- **Rate limits**: HTTP 429 is not shown as a failure. The app waits the `Retry-After` time (delay-seconds or an HTTP-date) and repeats the same page or refund, up to eight retries; without a usable header it backs off exponentially. A throttled page never produces a partial list.
- **Errors**: HTTP 401 names the `apiKey` setting; 403 points to the key's permissions; 404 while listing points to `baseUrl`; other refusals include Stripe's error code and message when present. Unexpected reply shapes and repeated pagination cursors are refused without listing anything.

The Stripe API reference is at https://docs.stripe.com/api/charges/list, https://docs.stripe.com/api/refunds/create, https://docs.stripe.com/api/authentication, https://docs.stripe.com/api/idempotent_requests, https://docs.stripe.com/api/pagination and https://docs.stripe.com/api/errors.

## Tools

- `refund_desk_run`: the same operation as the screen. With no `action` (or `action: "list"`) it returns the count and every charge row, including each charge's `id`. With `action: "Refund"` and a `chargeId` from that listing it refunds that charge in full through the same form-encoded, idempotent POST as the screen. A refusal or refund error comes back as readable text.
