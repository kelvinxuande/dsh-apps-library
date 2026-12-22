# Receipt Filer

Lists the unread Gmail messages that carry an attachment, newest first, with the sender's email address, the subject and when each arrived.

## Screen

Opens from its tile on the Apps page and reads the mailbox straight away; there is nothing to press.

It shows:

- Receipt Filer
- Unread Gmail messages with attachments, newest first.
- Loading receipts…
- a count such as 12 receipts, 1 receipt or 0 receipts
- Sender
- Subject
- Arrived
- No unread receipts with attachments.

A missing or refused token, a rejected request, a rate limit that outlasts a few retries or an unreadable reply appears as a message in place of the count and rows. A failed read never leaves partial rows on the screen.

## Tools

- `receipt_filer`: lists the same receipts, with their count, for a chat. It takes no parameters; the mailbox is the one configured in the app's settings.

## Settings

- `token` (secret): a current Gmail OAuth 2.0 access token with the `gmail.readonly` scope. It is sent only to the configured `baseUrl` as `Authorization: Bearer <token>`. Save it in the `token` setting under Plugins. The app never shows it or writes it into a message.
- `baseUrl`: the Gmail API base. It defaults to `https://gmail.googleapis.com/gmail/v1` and may point at a compatible local test server. A bare origin, a base ending in `/gmail/v1`, or a full `.../users/me/messages` collection address is accepted.

## What it reads

1. `messages.list` with `q=is:unread has:attachment` and `maxResults=500`, following every `nextPageToken` to the last page. The list returns only message ids; `resultSizeEstimate` is ignored and the count comes from the messages actually read.
2. One `messages.get` for each listed id, with `format=metadata` and only `From` and `Subject` in `metadataHeaders`. No request uses `format=full`, `format=raw` or `format=html`, and no message body, part, attachment or thread is fetched.
3. The sender address is taken from the `From` header (the address inside angle brackets when there is a display name); arrival time comes from `internalDate`, never from a `Date` header. Rows are sorted newest first by that timestamp.
4. Any failure stops the whole read, so the screen and the tool see either the full count and rows or an error message, never a partial list.

Gmail rate limits and temporary server failures are retried up to three times, honoring `Retry-After` when present and otherwise backing off from 500 ms. A refusal longer than 60 seconds is reported rather than waited out. A 401 is never retried.
