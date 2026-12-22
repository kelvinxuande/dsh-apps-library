# Shopify

Read every product's title and in-stock quantity from a Shopify store's Admin GraphQL API, paced by Shopify's reported query cost.

## Setting it up

1. Create a custom app in your Shopify admin (Settings → Apps and sales channels → Develop apps) with the **read_products** access scope, install it on the store, and copy its Admin API access token.
2. Open **Plugins → Shopify** and save the token in the connector's form. It is kept in this Harness's credential store as `SHOPIFY_ACCESS_TOKEN`, never shown again and never sent to the chat. A trial can instead pass `accessToken` in its own settings; a saved token is used when that setting is empty.
3. The connector's `baseUrl` setting defaults to the real store-host pattern, `https://your-store.myshopify.com`. Set it to your own store address, such as `https://acme-rocks.myshopify.com`. The connector appends `/admin/api/2026-10/graphql.json`; an address that already ends in `/graphql` or `/graphql.json` (a local test server) is used as given.

Each call sends the token in the `X-Shopify-Access-Token` header and reads the Admin GraphQL API version 2026-10. It only makes read queries; it changes nothing in the store.

## Tool

- `shopify_list_products` (no arguments): reads every page of `products(first: 250, after: $cursor)` with each product's `id`, `title` and `totalInventory` (Shopify's integer quantity in stock), following `endCursor` while `hasNextPage` is true. It returns the count, the page count and every product's title and in-stock quantity. The count is written in plain digits (`1001 products`, `1 product`), and each row is printed as `Title | 7 in stock`.

The Restock app uses the same operation through the connector's `shopify` service, not a second copy of the API call.

## Cost, pacing and failures

Shopify charges Admin GraphQL calls by query cost. The connector serializes its calls and remembers the `throttleStatus` from `extensions.cost` on every answer: `maximumAvailable`, `currentlyAvailable` and `restoreRate`. It projects the bucket forward at the restore rate and waits, with a 100 ms safety margin, until the bucket should hold the last reported `requestedQueryCost` (at most 1000 points before any report) for the next page.

A throttled call is HTTP 200 with `errors[].extensions.code` equal to `THROTTLED`, not HTTP 429. The connector reads the reported cost, waits for the missing points to return at `restoreRate`, and resends the identical page. If the report cannot show a positive wait it backs off for one second. It never retries immediately and bounds throttled retries at 12 (13 tries of a page in all). Unexpected HTTP 429 or 503 answers honour `Retry-After` (seconds or an HTTP date), falling back to one second, and are bounded too.

A missing or blank token is refused before any request with a message naming `accessToken`. An invalid, expired or revoked token (HTTP 401) or a missing scope (HTTP 403 or GraphQL `ACCESS_DENIED`) is reported in readable words naming `accessToken` and the Plugins page, without echoing the token. Any other HTTP or GraphQL error, malformed product data, a missing cost report, a missing or repeated cursor on a later page rejects the entire read: no partial product list is returned.
