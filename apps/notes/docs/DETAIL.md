# Notes

Add notes in a small panel at the foot of the sidebar, and ask the agent in chat what the notes are.

## Panel

The panel sits at the foot of the sidebar, under Settings. It also opens from the **Notes** tile on the Apps page, so it can be found among the other apps. While the tile's view is open the sidebar instance hides, leaving one panel on screen; closing the tile brings the sidebar one back. When the sidebar is collapsed to its rail it hides, and the draft and saved notes are there again when it widens.

- **New note**: a single-line field to type a note in.
- **Add note**: a button that saves it. Enter in the field does the same.

The panel shows the count (`0 notes`, `1 note`, `2 notes`, ...), and the saved notes are listed under the form in the order they were added, oldest first. Leading and trailing spaces are trimmed; the same text added twice is two notes. Empty or whitespace-only input is refused with `Type a note first, then press Add note.` and changes nothing. With no notes saved it shows `No notes yet. Type a note above, then press Add note.`

Notes are saved in the Harness's schema-validated storage, so they survive closing the app, reopening it and restarting the Harness. They belong to the Harness profile and are not shared between machines.

## Tool

- `list_notes`: read-only. Lists the saved notes oldest first, with their count and each note's text. It reads the same saved notes the panel shows and never adds, edits or deletes one. There is no write tool: only the user adds notes through the panel.
