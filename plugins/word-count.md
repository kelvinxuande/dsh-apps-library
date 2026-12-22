---
title: Word count
use_when: a small panel in the sidebar that counts the words in typed text
status: proposed
dsh: '>=0.3.0-rc.4 <0.4.0'
checked: 2026-12-20
target: baseline-widely
---

# Word count

A small panel at the foot of the sidebar that counts the words in typed text. No settings, credentials, host code, or network calls.

## Do

- Register the component in the root-scoped list slot `sidebar.footer.action` with id `word-count`, and inject `@deepseek-ai/dsh-client-ui-sidebar` in `package.json` under `dsh.client`.
- Render nothing when the slot passes `wide: false`, which is the collapsed 56 px rail. Keep the draft and result in the component's React state while it stays mounted.
- Label the field **Words to count** with a real `<label for>` and make it a `<textarea>`: newlines are whitespace that separates words. Give it `autocomplete="off"`.
- Submit the form with the **Count** button. Count whitespace-separated runs after trimming the text, so leading, trailing and repeated spaces, tabs and newlines add no words. Punctuation stays attached to its token.
- Show `1 word` for one and `${count} words` otherwise, including `0 words` for an empty or whitespace-only field. Use `Intl.NumberFormat('en')` for the numeral. Before counting, the single polite status line says `Type some text, then press Count.`
- Style the panel with the Harness's `--dsw-*` theme tokens and the look kit's control sizes (36 px controls, 44 px under `pointer: coarse`, em-based type), so it follows light and dark themes and the content font size.

## Don't

- Do not register this interactive panel in `conversation.composer.dock` or on the Apps page: the request places it beside the chat, under Settings.
- Do not count lines instead of words or treat a newline as part of a token. An `<input type="text">` strips newlines and gives the wrong count for multiline input.

## Fallback

None. The count is synchronous and local; missing theme tokens fall back inside each `var()`.

## Prove it

Passing `apps_trial` kind `app` on bundle fingerprint `02a2b1a4d818e22c9c997f1b235f8fe7f1b7fab26e6ff1d703f422df65ec516b`, session `78857978-5f34-4005-a6f2-d6eb6be33e66`:

- Trial 1 (E1): type `The quick brown fox`, click `Count`, expect `4 words`.
- Trial 2 (E2): type `One two\nthree\n\n   four   `, click `Count`, expect `4 words`.
- Trial 3 (E3, E4): type `Hello`, click `Count`, expect `1 word`; replace with spaces, click `Count`, expect `0 words`.

Status is `proposed`: the screen trials passed, but no broken-twin trial was run for this plugin. The trial's pictures were taken, but the model available here could not read images, so the look was not checked by a model.

After those trials, a maintainer added `package-lock.json`, which `npm ci` needs. The plugin's own files are unchanged, but the folder's fingerprint is no longer the one trialled.
