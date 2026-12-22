// OneDrive Handovers: a small panel at the foot of the sidebar, and the same panel on its Apps page
// tile. The browser only chooses a file and shows the answer. The host half owns the one operation,
// `run`; it hands the bytes to the Microsoft Graph connector, which talks to OneDrive. No token and
// no Graph request lives here.
//
// The controls are the ones the plan names: "File to upload" and "Upload". The panel shows:
//   No file uploaded yet. Choose a file, then press Upload.
//   Uploading…
//   Uploaded notes.txt, 1024 bytes
window.__ModuleLoader__.load({
  id: 'onedrive-handovers',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const ROUTE = '/onedrive-handovers/run';
    const EMPTY_MESSAGE = 'No file uploaded yet. Choose a file, then press Upload.';
    const BUSY_MESSAGE = 'Uploading…';
    const UNCONFIRMED = "The upload couldn't be confirmed. Check the Handovers folder in OneDrive, then try again.";
    const UNREACHABLE = "The app couldn't be reached. Check that OneDrive Handovers is still running, then try again.";

    // The panel lives in the sidebar's footer, so it stays narrow and borrows the Harness's theme
    // tokens and control sizes. It adds no colours, fonts or sizes of its own.
    const STYLE = `
.oh-panel {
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
.oh-panel *, .oh-panel *::before, .oh-panel *::after { box-sizing: border-box; }
.oh-panel[data-surface="app"] { width: 100%; max-width: 480px; margin: 0 auto; padding: 24px 16px; gap: 14px; }
.oh-form { display: grid; gap: 10px; min-width: 0; margin: 0; }
.oh-drop {
  position: relative;
  display: grid;
  gap: 2px;
  min-width: 0;
  margin: 0;
  padding: 10px 12px;
  cursor: pointer;
  color: var(--dsw-alias-label-primary, inherit);
  background: var(--dsw-specific-input-major, transparent);
  border: 1px dashed var(--dsw-alias-border-l3, rgba(128, 128, 128, 0.4));
  border-radius: var(--dsw-radius-md, 12px);
}
.oh-drop:hover { border-color: var(--dsw-alias-label-secondary, var(--dsw-alias-border-l3, rgba(128, 128, 128, 0.4))); }
.oh-drop:focus-within {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, Highlight);
  outline-offset: 2px;
}
.oh-file {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  margin: 0;
  padding: 0;
  opacity: 0;
  cursor: pointer;
}
.oh-file:disabled { cursor: default; }
.oh-drop-title { display: block; min-width: 0; font-size: 0.93em; line-height: 1.54; font-weight: 500; }
.oh-drop-hint {
  display: block;
  min-width: 0;
  overflow-wrap: anywhere;
  font-size: 0.93em;
  line-height: 1.54;
  color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary, inherit));
}
.oh-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; min-width: 0; }
.oh-button {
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
.oh-button:hover:not(:disabled) { opacity: 0.86; }
.oh-button:disabled { cursor: default; opacity: 0.55; }
.oh-button:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, Highlight);
  outline-offset: 2px;
}
.oh-feedback { display: grid; min-width: 0; }
.oh-feedback p { margin: 0; overflow-wrap: anywhere; font-size: 0.93em; line-height: 1.54; }
.oh-empty { color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary, inherit)); }
.oh-busy { color: var(--dsw-alias-label-secondary, inherit); }
.oh-result { color: var(--dsw-alias-label-primary, inherit); font-weight: 500; }
.oh-error { color: var(--dsw-alias-state-error-primary, var(--dsw-alias-label-primary, inherit)); }
@media (pointer: coarse) {
  .oh-button { height: 44px; }
}
`;

    async function readJson(response) {
      try { return await response.json(); } catch { return null; }
    }

    const isUploaded = body => Boolean(body)
      && typeof body.summary === 'string' && body.summary.length > 0
      && typeof body.name === 'string'
      && Number.isInteger(body.size) && body.size >= 0;

    // The sidebar stays on screen while an app tile is open. While the tile's view is mounted it
    // shows the one panel, so there are never two file fields at once. Closing the tile brings the
    // sidebar panel back with its selection and last answer as they were.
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

    function HandoversPanel({ wide, surface = 'sidebar' }) {
      const [file, setFile] = React.useState(null);
      const [busy, setBusy] = React.useState(false);
      // Only one of these is shown at a time: a fresh panel invites a file, a running upload says
      // so, a success gives the connector's line, and a failure gives the reason with no claim of
      // success beside it.
      const [result, setResult] = React.useState('');
      const [error, setError] = React.useState('');
      const busyRef = React.useRef(false);
      const alive = React.useRef(true);
      const inputRef = React.useRef(null);
      const appOpen = useAppViewOpen();
      const inputId = surface === 'app' ? 'oh-file-app' : 'oh-file-sidebar';

      React.useEffect(() => {
        alive.current = true;
        return () => { alive.current = false; };
      }, []);

      // The sidebar is a narrow rail when collapsed: leave no room for a control that cannot fit.
      // The selection and answer survive a collapse while the panel stays mounted.
      if (surface === 'sidebar' && (wide === false || appOpen)) return null;

      function choose(event) {
        if (busyRef.current) return;
        setFile(event.target.files && event.target.files[0] ? event.target.files[0] : null);
        setResult('');
        setError('');
      }

      async function handleSubmit(event) {
        event.preventDefault();
        if (event.isComposing || event.nativeEvent?.isComposing) return;
        if (busyRef.current) return;
        const chosen = file;
        if (!chosen) { setResult(''); setError('Choose a file first, then press Upload.'); return; }
        busyRef.current = true;
        setBusy(true);
        setResult('');
        setError('');
        try {
          // The chosen File is the request body itself, so its bytes reach the host half unchanged
          // and there is no base64 expansion or size limit here. The name rides in a header.
          let encodedName;
          try {
            encodedName = encodeURIComponent(chosen.name);
          } catch {
            if (alive.current) setError(`The file ${chosen.name} could not be read. Choose it again.`);
            return;
          }
          let response;
          try {
            response = await fetch(ROUTE, {
              method: 'POST',
              headers: {
                'content-type': 'application/octet-stream',
                accept: 'application/json',
                'x-file-name': encodedName,
              },
              body: chosen,
            });
          } catch {
            // A browser network error's own text ("Failed to fetch") does not tell the user what to do.
            if (alive.current) setError(UNREACHABLE);
            return;
          }
          const body = await readJson(response);
          if (!alive.current) return;
          if (response.ok && isUploaded(body)) {
            setResult(body.summary);
            // The upload is confirmed, so let go of the browser's File and clear the field. The
            // result stays on screen, and the same file can be chosen again for a later upload.
            setFile(null);
            if (inputRef.current) inputRef.current.value = '';
          } else {
            const reason = body && typeof body.error === 'string' && body.error ? body.error : null;
            setError(reason ?? (response.ok ? UNCONFIRMED : `Upload failed (HTTP ${response.status}). Try again.`));
          }
        } finally {
          busyRef.current = false;
          if (alive.current) setBusy(false);
        }
      }

      return h(React.Fragment, null,
        h('style', null, STYLE),
        h('section', { className: 'oh-panel', 'data-surface': surface, 'aria-label': 'OneDrive Handovers', 'aria-busy': busy ? 'true' : 'false' },
          h('form', { className: 'oh-form', onSubmit: handleSubmit, noValidate: true },
            h('label', { className: 'oh-drop', htmlFor: inputId },
              h('span', { className: 'oh-drop-title' }, 'File to upload'),
              h('span', { className: 'oh-drop-hint' }, file ? file.name : 'Choose any file, of any size.'),
              h('input', {
                id: inputId,
                ref: inputRef,
                name: 'fileToUpload',
                type: 'file',
                className: 'oh-file',
                'aria-label': 'File to upload',
                disabled: busy,
                onChange: choose,
              })),
            h('div', { className: 'oh-actions' },
              h('button', { type: 'submit', className: 'oh-button', disabled: busy }, 'Upload'))),
          h('div', { className: 'oh-feedback', role: 'status', 'aria-live': 'polite' },
            error
              ? h('p', { className: 'oh-error' }, error)
              : busy
                ? h('p', { className: 'oh-busy' }, BUSY_MESSAGE)
                : result
                  ? h('p', { className: 'oh-result' }, result)
                  : h('p', { className: 'oh-empty' }, EMPTY_MESSAGE))));
    }

    // What the Apps page opens from this app's tile: the same panel and operation, with its own
    // state while open. The sidebar's copy stays mounted but hidden meanwhile.
    function HandoversApp() {
      React.useEffect(() => {
        appViews.open += 1;
        announceAppViews();
        return () => {
          appViews.open = Math.max(0, appViews.open - 1);
          announceAppViews();
        };
      }, []);
      return h(HandoversPanel, { surface: 'app' });
    }
    // What the Apps page shows on this app's tile: one line, and the icon (the same drawing as icon.svg).
    HandoversApp.app = { description: "Upload a file to OneDrive Handovers from the sidebar or chat.", icon: "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 36 36\" width=\"36\" height=\"36\" fill=\"none\"><!-- Glyph \"file-up\" from Lucide (lucide.dev), ISC License --><style>svg{color:#0A0F18}@media (prefers-color-scheme:dark){svg{color:#FFFFFF}}</style><g transform=\"translate(6 6)\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2.5\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z\"/><path d=\"M14 2v5a1 1 0 0 0 1 1h5\"/><path d=\"M12 12v6\"/><path d=\"m15 15-3-3-3 3\"/></g></svg>" };

    return {
      inject: ['slots'],
      apply(ctx) {
        // The root-scoped footer slot puts the upload panel at the foot of the sidebar, under
        // Settings. dsh removes it when the app is turned off or uninstalled.
        ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
          name: 'sidebar.footer.action', id: 'onedrive-handovers',
        }, HandoversPanel));
        // The Apps page declares "dsh-apps.apps" and opens a registered app from its tile. The
        // tile opens the same panel, so the app is also found among the user's apps.
        ctx.slots.inject('dsh-apps.apps', () => ctx.slots.register({
          name: 'dsh-apps.apps', id: 'onedrive-handovers', label: 'OneDrive Handovers',
        }, HandoversApp));
      },
    };
  },
});
