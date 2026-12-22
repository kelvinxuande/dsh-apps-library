// Notes: a small panel at the foot of the sidebar, and the same panel on its Apps page tile. The
// user types a note in "New note" and presses "Add note"; the saved notes are listed below with
// their count. Every list and every added note comes from the host half's one operation through
// its route, so the panel and the agent's list_notes tool always read the same saved notes.
window.__ModuleLoader__.load({
  id: 'notes',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const ROUTE = '/notes/run';
    const EMPTY_MESSAGE = 'No notes yet. Type a note above, then press Add note.';
    const LOAD_FAILED = "Notes couldn't be loaded. Check that Notes is installed, then open it again.";
    const SAVE_FAILED = "The note couldn't be saved. Try again.";

    // The panel lives in the sidebar's footer, so it stays narrow and borrows the Harness's theme
    // tokens and the look kit's control sizes. It adds no colours, fonts or sizes of its own.
    const STYLE = `
.nt-panel {
  box-sizing: border-box;
  display: grid;
  gap: 10px;
  min-width: 0;
  margin: 0;
  padding: 12px;
  font-family: inherit;
  font-size: var(--dsh-content-font-size, 14px);
  line-height: 1.57;
  color: var(--dsw-alias-label-primary, inherit);
}
.nt-panel *, .nt-panel *::before, .nt-panel *::after { box-sizing: border-box; }
.nt-panel[data-surface="app"] { width: 100%; max-width: 480px; margin: 0 auto; padding: 24px 16px; gap: 14px; }
.nt-form { display: grid; gap: 6px; min-width: 0; margin: 0; }
.nt-label {
  display: block;
  margin: 0;
  font-size: 0.93em;
  line-height: 1.54;
  font-weight: 500;
}
.nt-input {
  display: block;
  width: 100%;
  min-width: 0;
  height: 36px;
  margin: 0;
  padding: 0 10px;
  font: inherit;
  font-weight: 400;
  line-height: 1.5;
  color: var(--dsw-alias-label-primary, inherit);
  background: var(--dsw-specific-input-major, transparent);
  border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.24));
  border-radius: var(--dsw-radius-md, 12px);
}
.nt-input:hover { border-color: var(--dsw-alias-border-l3, rgba(128, 128, 128, 0.4)); }
.nt-input[aria-invalid="true"] { border-color: var(--dsw-alias-state-error-primary, var(--dsw-alias-label-primary, inherit)); }
.nt-input:focus-visible, .nt-button:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, Highlight);
  outline-offset: 2px;
}
.nt-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; min-width: 0; padding-top: 2px; }
.nt-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 36px;
  padding: 0 16px;
  font: inherit;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  color: var(--dsw-alias-bg-base, white);
  background: var(--dsw-alias-label-primary, rgba(17, 17, 17, 0.92));
  border: 1px solid transparent;
  border-radius: var(--dsw-radius-md, 12px);
}
.nt-button:hover:not(:disabled) { opacity: 0.86; }
.nt-button:disabled { cursor: default; opacity: 0.55; }
.nt-progress { flex: none; width: 16px; height: 16px; margin: 0; accent-color: var(--dsw-alias-label-primary, currentColor); }
.nt-feedback { display: grid; gap: 4px; min-width: 0; }
.nt-feedback p { margin: 0; overflow-wrap: anywhere; }
.nt-count {
  font-size: 0.93em;
  line-height: 1.54;
  font-weight: 500;
  color: var(--dsw-alias-label-primary, inherit);
  font-variant-numeric: tabular-nums;
}
.nt-error {
  font-size: 0.93em;
  line-height: 1.54;
  color: var(--dsw-alias-state-error-primary, var(--dsw-alias-label-primary, inherit));
}
.nt-loading {
  font-size: 0.93em;
  line-height: 1.54;
  color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary, inherit));
}
.nt-empty {
  margin: 0;
  font-size: 0.93em;
  line-height: 1.54;
  color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary, inherit));
  overflow-wrap: anywhere;
}
.nt-list { display: grid; gap: 4px; min-width: 0; margin: 0; padding: 0; list-style: none; }
.nt-item {
  margin: 0;
  padding: 6px 10px;
  min-width: 0;
  font-size: 0.93em;
  line-height: 1.5;
  color: var(--dsw-alias-label-primary, inherit);
  background: var(--dsw-alias-bg-layer-1, transparent);
  border: 1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.16));
  border-radius: var(--dsw-radius-sm, 8px);
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
@media (pointer: coarse) {
  .nt-input { height: 44px; }
  .nt-button { height: 44px; }
}
`;

    const isSavedList = body => Boolean(body)
      && typeof body.summary === 'string'
      && Array.isArray(body.notes)
      && body.notes.every(note => note && typeof note.text === 'string');

    async function readJson(response) {
      try { return await response.json(); } catch { return null; }
    }

    // The sidebar stays on screen while an app tile is open. While a tile's view is mounted it
    // shows the one panel, so there are never two "New note" fields at once. Closing the tile
    // brings the sidebar panel back with its draft and list as they were.
    const appViews = { open: 0, listeners: new Set() };
    function announceAppViews() {
      for (const listener of appViews.listeners) listener();
    }
    function useAppViewOpen() {
      const [open, setOpen] = React.useState(appViews.open > 0);
      React.useEffect(() => {
        const listener = () => setOpen(appViews.open > 0);
        appViews.listeners.add(listener);
        listener();
        return () => { appViews.listeners.delete(listener); };
      }, []);
      return open;
    }

    // A working indicator appears only for a wait long enough to notice, and stays long enough to
    // read. A quick answer shows none, so nothing flashes.
    function useHeldBusy(active) {
      const [shown, setShown] = React.useState(false);
      const shownAt = React.useRef(0);
      React.useEffect(() => {
        let timer;
        if (active) {
          if (shown) return;
          timer = setTimeout(() => {
            shownAt.current = Date.now();
            setShown(true);
          }, 200);
        } else if (shown) {
          const remaining = 300 - (Date.now() - shownAt.current);
          timer = setTimeout(() => {
            shownAt.current = 0;
            setShown(false);
          }, Math.max(0, remaining));
        }
        return () => clearTimeout(timer);
      }, [active, shown]);
      return shown;
    }

    function NotesPanel({ wide, surface = 'sidebar' }) {
      const [text, setText] = React.useState('');
      // null until the saved notes arrive. After that, every answer from the host replaces it whole.
      const [result, setResult] = React.useState(null);
      const [loading, setLoading] = React.useState(true);
      const [saving, setSaving] = React.useState(false);
      const [error, setError] = React.useState('');
      const [invalid, setInvalid] = React.useState(false);
      const inputRef = React.useRef(null);
      const alive = React.useRef(true);
      const savingRef = React.useRef(false);
      // Counts answers that changed the saved list. An opening read that started before a note was
      // added must not put its older list on top of the newer one.
      const revision = React.useRef(0);
      const savingShown = useHeldBusy(saving);
      const appOpen = useAppViewOpen();

      React.useEffect(() => {
        alive.current = true;
        return () => { alive.current = false; };
      }, []);

      React.useEffect(() => {
        let live = true;
        const controller = new AbortController();
        const revisionAtStart = revision.current;
        (async () => {
          try {
            const response = await fetch(ROUTE, { method: 'GET', headers: { accept: 'application/json' }, cache: 'no-store', signal: controller.signal });
            const body = await readJson(response);
            if (!live) return;
            if (revision.current !== revisionAtStart) { setLoading(false); return; }
            if (!response.ok || !isSavedList(body)) {
              setError(body && typeof body.error === 'string' && body.error ? body.error : LOAD_FAILED);
              setLoading(false);
              return;
            }
            setResult(body);
            setLoading(false);
          } catch (problem) {
            if (!live || problem?.name === 'AbortError') return;
            if (revision.current === revisionAtStart) {
              setError(LOAD_FAILED);
              setLoading(false);
            }
          }
        })();
        return () => { live = false; controller.abort(); };
      }, []);

      // The sidebar is a narrow rail when collapsed: leave no room for a control that cannot fit.
      // The draft and the saved list survive a collapse while the panel stays mounted. When the
      // Apps page has the tile open, the tile's own view is the one that shows.
      if (surface === 'sidebar' && (wide === false || appOpen)) return null;

      function changeText(value) {
        setText(value);
        if (error) {
          setError('');
          setInvalid(false);
        }
      }

      async function handleSubmit(event) {
        event.preventDefault();
        if (event.isComposing || event.nativeEvent?.isComposing) return;
        if (savingRef.current) return;
        savingRef.current = true;
        setSaving(true);
        setError('');
        setInvalid(false);
        try {
          const response = await fetch(ROUTE, {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({ action: 'Add note', newNote: text }),
          });
          const body = await readJson(response);
          if (!alive.current) return;
          if (response.ok && isSavedList(body)) {
            revision.current += 1;
            setResult(body);
            setLoading(false);
            setText('');
            inputRef.current?.focus();
          } else {
            const message = body && typeof body.error === 'string' && body.error ? body.error : SAVE_FAILED;
            const wrongInput = response.status === 400;
            setError(message);
            setInvalid(wrongInput);
            if (wrongInput) inputRef.current?.focus();
          }
        } catch {
          if (alive.current) {
            setError(SAVE_FAILED);
            setInvalid(false);
          }
        } finally {
          savingRef.current = false;
          if (alive.current) setSaving(false);
        }
      }

      return h(React.Fragment, null,
        h('style', null, STYLE),
        h('section', { className: 'nt-panel', 'data-surface': surface, 'aria-label': 'Notes' },
          h('form', { className: 'nt-form', onSubmit: handleSubmit },
            h('label', { className: 'nt-label', htmlFor: 'notes-new-note' }, 'New note'),
            h('input', {
              ref: inputRef,
              id: 'notes-new-note',
              name: 'newNote',
              type: 'text',
              className: 'nt-input',
              autoComplete: 'off',
              value: text,
              onChange: event => changeText(event.target.value),
              'aria-invalid': invalid ? 'true' : 'false',
              'aria-describedby': invalid ? 'notes-error' : undefined,
            }),
            h('div', { className: 'nt-actions' },
              h('button', { type: 'submit', className: 'nt-button', disabled: saving }, 'Add note'),
              savingShown ? h('progress', { className: 'nt-progress', 'aria-label': 'Saving note' }) : null)),
          h('div', { className: 'nt-feedback', role: 'status' },
            error ? h('p', { id: 'notes-error', className: 'nt-error' }, error) : null,
            loading
              ? h('p', { className: 'nt-loading' }, 'Loading notes…')
              : result ? h('p', { className: 'nt-count' }, result.summary) : null),
          !loading && result && result.notes.length > 0
            ? h('ul', { className: 'nt-list', 'aria-label': 'Saved notes' },
              result.notes.map((note, index) => h('li', { key: index, className: 'nt-item' }, note.text)))
            : null,
          !loading && result && result.notes.length === 0
            ? h('p', { className: 'nt-empty' }, EMPTY_MESSAGE)
            : null));
    }

    // What the Apps page opens from this app's tile. It is the same panel, with its own state
    // while open; every answer still comes from the one host operation.
    function NotesApp() {
      React.useEffect(() => {
        appViews.open += 1;
        announceAppViews();
        return () => {
          appViews.open = Math.max(0, appViews.open - 1);
          announceAppViews();
        };
      }, []);
      return h(NotesPanel, { surface: 'app' });
    }
    // What the Apps page shows on this app's tile: one line, and the icon (the same drawing as icon.svg).
    NotesApp.app = { description: "Add notes in the sidebar and list them from chat.", icon: "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 36 36\" width=\"36\" height=\"36\" fill=\"none\"><!-- Glyph \"notebook-pen\" from Lucide (lucide.dev), ISC License --><style>svg{color:#0A0F18}@media (prefers-color-scheme:dark){svg{color:#FFFFFF}}</style><g transform=\"translate(6 6)\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2.5\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M13.4 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7.4\"/><path d=\"M2 6h4\"/><path d=\"M2 10h4\"/><path d=\"M2 14h4\"/><path d=\"M2 18h4\"/><path d=\"M21.378 5.626a1 1 0 1 0-3.004-3.004l-5.01 5.012a2 2 0 0 0-.506.854l-.837 2.87a.5.5 0 0 0 .62.62l2.87-.837a2 2 0 0 0 .854-.506z\"/></g></svg>" };

    return {
      inject: ['slots'],
      apply(ctx) {
        // A panel the request itself puts in the sidebar: the root-scoped footer slot shows it at
        // the foot of the sidebar, under Settings. dsh removes it when the app is turned off.
        ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
          name: 'sidebar.footer.action', id: 'notes',
        }, NotesPanel));
        // The Apps page declares "dsh-apps.apps" and opens a registered app from its tile. The
        // tile opens the same Notes view; it is there so a user also finds Notes among their apps.
        ctx.slots.inject('dsh-apps.apps', () => ctx.slots.register({
          name: 'dsh-apps.apps', id: 'notes', label: 'Notes',
        }, NotesApp));
      },
    };
  },
});
