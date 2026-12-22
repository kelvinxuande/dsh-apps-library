# Show HN Digest

Today's top 20 Show HN posts, best first, each with a two-line summary written by the Harness's own model.

## What it shows

The digest is built from the Hacker News connector's `showStories` service. Only live stories with a title, posted since local midnight and before the next local midnight, are considered. They are ordered by points, highest first, and the best 20 are kept. Each row shows its rank, title, points, comment count, a link to the project (or to its Hacker News discussion when the post is text-only) and a link to the Hacker News discussion.

The list appears immediately, with `20 posts` above it, and does not wait for the model. A status beside the count reads how many summaries are ready. When all are done it ends in `saved for next time` after writing them, or `saved summaries loaded` when every one came back from storage on reopening. Each summary has two lines: the first says what the project is, the second what it does or why it is useful. Summaries are requested from the Harness's selected default model through its `llm` service. While a summary is being written its row reads `Summarising…`. If the model puts both sentences on one line, they are split into the two lines; any other answer that is not two short sentences fails that one summary with the reason.

If one summary fails, the list stays, that row reads `Summary unavailable` with the reason and a **Retry** button. Retry asks the model for that one post again; the other rows and their saved summaries are untouched. Failures are not saved. While there is nothing to retry, the same control sits disabled beside the status so the screen's one control always has a place.

Successful summaries are stored in the Harness's `show_hn_digest` storage domain, keyed by post id, with the title, lines and time written. Opening the digest again shows every saved summary as it is, without calling the model for it.

## Tools

- `show_hn_digest`: returns the digest as text for a chat: the count, every post best first with its title, points, comments, project link and Hacker News discussion, then its two-line summary or the reason it is unavailable. Missing summaries are written through the Harness model, at most three at a time, and saved; saved ones are reused.

The screen's route and the tool both call the same `run` operation in `index.js`.

## Settings

The connector is configured on its own page. This app needs no settings from the user. Two optional string settings exist only for trials and are empty in normal use:

- `trialFailSummaryOnceFor`: comma-separated post ids whose first summary attempt is made to fail before the model is called.
- `trialRefuseSummaryFor`: comma-separated post ids, or `*`, whose unsaved summaries always fail before the model is called. Saved summaries still show.
- `trialRefuseAfterFirstFor`: comma-separated post ids, or `*`, for which any request to write a summary again after this run already saved one is refused before the model is called. Reopening still shows the saved summaries; the guard proves that showing them does not ask the model again.
