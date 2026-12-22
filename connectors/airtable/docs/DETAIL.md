# Airtable

Read every Stock record from one Airtable base through the Airtable Web API, read-only.

## Before you use it

Create an Airtable personal access token with the `data.records:read` scope and access to your base. Save it in the **Personal access token** field on **Plugins → Airtable**; it is kept in the Harness's credential store under `AIRTABLE_PERSONAL_ACCESS_TOKEN` and is never shown again. The connector's `baseId` setting must be the ID of the base that holds the `Stock` table. `baseUrl` defaults to `https://api.airtable.com` and is changed only for a test server. A trial may supply `token` in its settings instead of the saved token.

## Tool

`airtable_list_stock_records` takes no arguments. It reads the `Stock` table through `GET {baseUrl}/v0/{baseId}/Stock` with `pageSize=100`, sending `Authorization: Bearer <token>`. It follows each opaque `offset` unchanged until a reply has no offset, so short pages do not end the read. It returns `count`, `pages`, and every raw record (`id`, `createdTime`, `fields`). Its readable answer lists the count, the pages, and each record's fields as JSON.

The read is read-only. Records and fields come back as Airtable sent them: an omitted field (such as an unticked `Done` checkbox) stays omitted, and a numeric `Quantity: 0` stays zero. Extra fields are passed through.

Requests from one connector instance are serialized and their starts are spaced about 205 ms apart. On HTTP 429 the connector waits the full `Retry-After` duration (delta-seconds, including decimals, or an HTTP-date) plus a small timer slack, then resends the identical request for the same page. A missing or unreadable header waits one second. One page is retried this way at most 20 times. If it is still refused, or any other page fails, the whole read fails with a readable reason and returns no partial records.

A missing or blank token is refused before any request. HTTP 401 reports that Airtable refused the personal access token and points to the `token` setting for the Airtable connector under Plugins; the token is never echoed. A malformed page, a missing `fields` object, or a repeated offset is refused instead of returning a partial or looping list.

## Service

The connector provides the `airtable` service with `listStockRecords()`, the same operation its tool calls. The Inventory app reads stock only through this service and never sees the token.
