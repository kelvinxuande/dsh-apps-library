# Inbox Triage

Shows the unread messages in your Outlook Inbox, newest first, with an "N unread" count above them and a Mark read button on each row.

## Settings

- **`token`** (secret): a delegated Microsoft Graph access token for the signed-in Outlook mailbox. It is sent as `Authorization: Bearer <token>` and is never shown on the screen or written into the bundle. Listing needs `Mail.Read` (or `Mail.ReadBasic`); pressing Mark read needs `Mail.ReadWrite`.
- **`baseUrl`**: the Microsoft Graph API root. The default is `https://graph.microsoft.com/v1.0`. Change it only to point the app at a test server; a bare server address is also tried with Graph's `/v1.0` prefix.

Save both under Plugins for Inbox Triage. An empty token is reported before any request is sent, and a refused token is reported in words without listing anything.

## Screen

Opens from its tile on the Apps page and reads the Inbox straight away.

- **Count**: how many unread Inbox messages there are, for example `12 unread`, `1 unread` or `0 unread`, above the rows.
- **Rows**, newest first: the sender's name (**From**), the **Subject**, and when the message **Arrived** in the reader's local date and time.
- **Mark read**: one quiet button per row. It sends `PATCH /me/messages/{id}` with `{"isRead":true}`. Only after Graph confirms does the row disappear and the count fall. If the request fails, the row and count stay and the reason is shown. With nothing unread, the count reads `0 unread` and the list has no rows.

## What it reads

`GET /me/mailFolders/inbox/messages` with `$filter=isRead eq false`, a trimmed `$select` and `$top=100`. Only the Inbox is listed: read messages and unread messages in other folders are absent. Every page named by `@odata.nextLink` is read (Graph's default page is 10 messages), and messages are checked and sorted here by `receivedDateTime` descending. Listing sends no `$orderby`, because Graph restricts which properties may be ordered and requires an ordered property to also be filtered in the same order.

Every request carries the bearer token from settings. HTTP 429 is retried after waiting the `Retry-After` time it names (seconds or an HTTP-date); when no usable header is present the app backs off exponentially. A burst is waited out for up to 12 retries on any page, listing or mark-read. A throttled page is never shown as a partial list.

The Graph API reference is at https://learn.microsoft.com/en-us/graph/api/user-list-messages and https://learn.microsoft.com/en-us/graph/api/message-update; throttling is described at https://learn.microsoft.com/en-us/graph/throttling.

## Tools

- `inbox_triage`: lists the unread Inbox messages with the same count and rows as the screen, including each message's id. Pass that `messageId` to mark the message read in Outlook through the same PATCH as the screen.
