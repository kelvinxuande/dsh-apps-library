# Inventory

See every part in the Stock table of your Airtable base, with how many parts are shown and how many are out of stock.

Inventory uses the **Airtable** connector. Open Plugins and make sure Airtable is installed and enabled, with your personal access token saved there and the connector's `baseId` set to the base that holds your Stock table. The app never reads or stores the token itself.

## Screen

Opens from its tile on the Apps page and loads stock automatically.

- While the whole table is being read it shows **Loading stock…**. Rows and figures appear only after every page has arrived. A first load that takes longer than about a second and a half keeps that progress message on screen for a few seconds, so a wait spent behind a rate-limit retry is readable rather than flashing past; a fast read shows its results straight away.
- Above the rows, **Parts shown** counts the parts on screen as `137 parts` (or `1 part`), and **Out of stock** counts the shown parts whose Quantity is zero as `5 out of stock`. Both figures are plain digits and always describe the rows currently shown.
- The Stock table shows each part's **Name**, **Quantity** and **Done**: `Done` only when Airtable's checkbox value is exactly `true`, otherwise `Not done` (Airtable omits an unticked checkbox).
- **Only unfinished** narrows the table to parts that are not done and recalculates both figures. Press it again to show every part.
- If there are no rows to show, the screen says `No parts to show.`
- If the read fails, the screen shows the readable reason in an alert and no rows or counts. Check the token setting for the Airtable connector under Plugins when Airtable refuses it.

## Reading the Stock table

Each part is matched by its field name, ignoring surrounding spaces and letter case; other fields are ignored.

- A missing, null or blank **Quantity** counts as zero. Numeric text such as `"12.5"` is read as a number. A quantity that is not a finite number stops the whole read with a message naming the part, rather than showing a guessed count.
- Airtable reads the whole table through the connector, one opaque-offset page at a time. A failed or unreadable page fails the whole answer: Inventory never shows a partial table or partial counts.

## Tools

- `inventory_run`: does the same work as the screen. Pass `onlyUnfinished: true` for only the parts that are not done; omit it or pass `false` for every part. It returns both count strings and the shown rows as `{ summary, outOfStock, rows }`, each row holding `{ Name, Quantity, Done }`.
