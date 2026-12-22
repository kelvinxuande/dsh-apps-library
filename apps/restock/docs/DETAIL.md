# Restock

See every product in your Shopify store with its in-stock quantity, and narrow the list to stock below a level you choose.

Restock is an app for the Harness, opened from its **Restock** tile on the Apps page (below Plugins in the sidebar). It reads the store through the **Shopify** connector; it has no Shopify code or credential of its own.

## Before you open it

Save a Shopify Admin API access token with the `read_products` scope in the Shopify connector's form on **Plugins → Shopify**. If your store is not the placeholder host, set the connector's `baseUrl` to your own `https://your-store.myshopify.com` address. Restock reports the connector's readable error, and shows no rows or count, if Shopify refuses the token or the connector is missing.

## Screen

Opening Restock loads the whole store at once, with no click needed. While it reads the first page and the pages after it, the screen says **Loading products…** with a progress indicator. Then it shows the count above the rows, in plain digits with no thousands separator: `1001 products`, `1 product`, `0 products`. Each row has the product's **Title** and its **In stock** quantity, a whole number from Shopify's `totalInventory`. Nothing in the store is changed.

The controls are:

- **Below**: the stock level to narrow the list to. Leave it empty for every product, or type zero or a positive whole or decimal number, such as `20` or `2.5`.
- **Apply**: reads the current level and shows only products whose stock is strictly less than it. `Below 20` keeps a product with `19` and removes one with exactly `20`; zero stock is kept by any positive level. The count above the rows updates to the number kept. Enter changes does the same as pressing Apply.

If no products match, the count reads `0 products` and the screen says **No products are below this level.** A level that is not a non-negative number is refused in words beside the form, without calling Shopify. If a later read fails, the old rows and count are cleared and the error is shown instead; no partial or stale list is presented as current.

Rows are shown in the order Shopify returns them, across every page at 250 per page. The connector serializes the GraphQL calls and paces them by Shopify's reported query cost, including waiting out a `THROTTLED` reply in an HTTP 200 body.

## Tool

`restock_run` does the same work as the screen through the Shopify connector service. Its optional `below` is the same level as the screen's field; leave it out (or empty) for every product. It returns the plain-digit `summary`, the matching `rows` keyed `Title` and `In stock`, and a `notice` when nothing matches. Its readable answer repeats the count and rows, for example `40 products` followed by each `Title | quantity in stock`.
