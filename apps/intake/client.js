// Intake: the screen. It opens from its tile on the Apps page, in a panel as wide as the main
// column, and calls the host half through its route.
//
// Its controls are the ones the plan names, in the kinds it names, labelled with its words: every
// app trial checks them against the plan, and finds each one by the label you see below. Change a
// label only where the plan changed first.
//
// What the plan says this screen shows, which the host half's work must put on the page:
//   Files in /Intake
//   12 files
//   1 file
//   0 files
//   Added notes.txt
window.__ModuleLoader__.load({
  id: 'intake',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    // The host half's route: index.js registers the same path. A route of the app's own (a download, say) hangs below it.
    const ROUTE = '/intake/run';
    // The look kit: the classes a screen is built from, so it looks like a page of the Harness (the
    // playbook's guides/look.md lists them), and the line icons. It is this app's own, in
    // client.kit.js beside this file, which dsh fetches when the screen first opens: there is no need
    // to read or change it. Build the screen from its classes. Add a rule of your own only for what
    // it lacks, with dsh's theme tokens; apps_check refuses a colour that is not a token.
    let kit = null;
    const loadKit = () => kit ? Promise.resolve(kit) : require.async('./client.kit.js').then(k => (kit = k));
    const useKit = () => { const [k, setK] = React.useState(kit); React.useEffect(() => { let live = true; if (!k) loadKit().then(x => { if (live) setK(x); }); return () => { live = false; }; }, []); return k; };
    // The root every screen is wrapped in: the kit's rules apply only inside it.
    function KitRoot({ children }) {
      const k = useKit();
      return h('div', { className: 'apps-kit', 'data-app': 'intake' }, k ? h('style', null, k.css) : null, h('div', { className: 'k-page k-wide' }, children));
    }
    const Screen = (...children) => h(KitRoot, null, ...children);
    // A line icon for a button or an empty state, drawn in the text colour: Icon('copy'). The names are
    // client.kit.js's; one it lacks goes in ICONS, as the elements of a 24 by 24 line drawing.
    const ICONS = {};
    function KitIcon({ name }) {
      const k = useKit();
      return h('svg', { className: 'k-icon', viewBox: '0 0 24 24', 'aria-hidden': true, dangerouslySetInnerHTML: { __html: ICONS[name] ?? k?.icons[name] ?? '' } });
    }
    const Icon = name => h(KitIcon, { name });
    // A card's Copy button: it says so in its own words, since a plugin has no toast.
    function CopyButton({ text, label }) {
      const [copied, setCopied] = React.useState(false);
      const copy = async () => { try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { setCopied(false); } };
      return h('button', { type: 'button', className: 'k-button k-quiet k-small', onClick: copy }, Icon(copied ? 'check' : 'copy'), copied ? 'Copied' : label);
    }
    // Rows the host half answered with, as a table. Its headings are the keys of the first row, so
    // the operation names its own columns: `rows: [{ Company: 'Acme', Role: 'Frontend' }]`. A
    // number is read in a column of its own (k-num). An operation that answers nothing to list
    // leaves `rows` out, and the screen shows only what it said.
    const Rows = rows => h('table', { className: 'k-table' },
      h('thead', null, h('tr', null, Object.keys(rows[0]).map(column => h('th', { key: column, className: typeof rows[0][column] === 'number' ? 'k-num' : null }, column)))),
      h('tbody', null, rows.map((row, at) => h('tr', { key: at }, Object.keys(rows[0]).map(column => h('td', { key: column, className: typeof row[column] === 'number' ? 'k-num' : null }, String(row[column] ?? '')))))));
    // A file goes to the host half as base64 inside the request, so one request carries every value.
    const MOST = 1_000_000;
    const sent = file => file ? new Promise((done, fail) => {
      if (file.size > MOST) return fail(new Error(file.name + ' is larger than 1 MB'));
      const reader = new FileReader();
      reader.onerror = () => fail(new Error('could not read ' + file.name));
      reader.onload = () => done({ name: file.name, base64: String(reader.result).split(',')[1] ?? '' });
      reader.readAsDataURL(file);
    }) : null;
    function App() {
      const [values, setValues] = React.useState({ fileToAdd: null });
      // The folder as the host half last listed it: heading, count in words, and one row per file.
      const [listing, setListing] = React.useState(null);
      // The confirmation of the last successful Add, kept beside the refreshed listing.
      const [notice, setNotice] = React.useState('');
      const [error, setError] = React.useState('');
      const [busy, setBusy] = React.useState(false);
      const [loading, setLoading] = React.useState(true);
      const [over, setOver] = React.useState('');
      const set = (key, value) => setValues(was => ({ ...was, [key]: value }));
      const answer = async response => {
        let body = null;
        try { body = await response.json(); } catch {}
        if (!response.ok) throw new Error(body?.error ?? 'the app answered ' + response.status);
        return body;
      };
      // Opening the panel asks the host half for the folder at once; nothing needs pressing.
      React.useEffect(() => {
        let live = true;
        (async () => {
          try {
            const body = await answer(await fetch(ROUTE, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }));
            if (!live) return;
            if (!body || typeof body.summary !== 'string' || !Array.isArray(body.rows)) throw new Error('The app answered without a file listing.');
            setListing({ heading: body.heading, count: body.count ?? body.summary, rows: body.rows });
          } catch (problem) {
            if (live) { setListing(null); setError(problem.message); }
          } finally {
            if (live) setLoading(false);
          }
        })();
        return () => { live = false; };
      }, []);
      async function press(action) {
        if (!values.fileToAdd) { setNotice(''); setError('Choose a file to add first.'); return; }
        setBusy(true);
        setError('');
        setNotice('');
        try {
          const response = await fetch(ROUTE, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, fileToAdd: await sent(values.fileToAdd) }) });
          const body = await answer(response);
          if (!body || typeof body.summary !== 'string' || !Array.isArray(body.rows)) throw new Error('The app answered without a result.');
          setListing({ heading: body.heading, count: body.count ?? body.summary, rows: body.rows });
          setNotice(body.summary);
        } catch (problem) {
          setNotice('');
          setError(problem.message);
        } finally {
          setBusy(false);
        }
      }
      return Screen(
        h('p', { className: 'k-lead' }, "List the files in a Dropbox folder and add a chosen file to it."),
        h('form', { className: 'k-card k-stack', onSubmit: event => { event.preventDefault(); if (!busy && !loading) press("Add"); } },
          h('label', { className: 'k-drop' + (over === "fileToAdd" ? ' k-over' : ''), onDragEnter: () => setOver("fileToAdd"), onDragLeave: () => setOver(''), onDrop: () => setOver('') },
  Icon(values.fileToAdd ? 'file' : 'upload'),
  h('strong', null, values.fileToAdd ? values.fileToAdd.name : "File to add"),
  h('span', null, 'Choose a file or drop it here, up to 1 MB.'),
  h('input', { type: 'file', name: "fileToAdd", 'aria-label': "File to add", onChange: event => { set("fileToAdd", event.target.files[0] ?? null); setNotice(''); setError(''); } })),
          h('div', { className: 'k-row' },
            h('button', { type: 'submit', className: 'k-button', disabled: busy || loading }, "Add"),
            busy ? h('progress', { 'aria-label': 'Adding' }) : null)),
        error ? h('p', { className: 'k-error', role: 'status' }, error) : null,
        h('section', { className: 'k-card', 'aria-busy': loading || undefined },
          h('div', { className: 'k-head' },
            h('h3', { className: 'k-title' }, listing?.heading ?? 'Files in /Intake'),
            notice ? h(CopyButton, { text: notice, label: 'Copy' }) : null),
          loading ? h('div', { className: 'k-row' }, h('progress', { 'aria-label': 'Loading files' }), h('span', null, 'Loading files…')) : null,
          notice ? h('output', { 'aria-live': 'polite', className: 'k-result' }, notice) : null,
          !loading && listing ? h('output', { 'aria-live': 'polite', className: notice ? 'k-status' : 'k-result' }, listing.count ?? listing.summary) : null,
          !loading && listing?.rows?.length ? Rows(listing.rows) : null,
          !loading && listing && !listing.rows?.length ? h('div', { className: 'k-empty' }, Icon('file'), h('strong', null, 'No files in this folder yet'), 'Choose a file above and press Add to put it here.') : null));
    }
    // What the Apps page shows on this app's tile: one line, and the icon (the same drawing as icon.svg).
    App.app = { description: "List the files in a Dropbox folder and add a chosen file to it.", icon: "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 36 36\" width=\"36\" height=\"36\" fill=\"none\"><!-- Glyph \"inbox\" from Lucide (lucide.dev), ISC License --><style>svg{color:#0A0F18}@media (prefers-color-scheme:dark){svg{color:#FFFFFF}}</style><g transform=\"translate(6 6)\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2.5\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><polyline points=\"22 12 16 12 14 15 10 15 8 12 2 12\"/><path d=\"M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11\"/></g></svg>" };
    return {
      inject: ['slots'],
      apply(ctx) {
        // The Apps page (Apps Agent's) declares the slot "dsh-apps.apps" and shows a tile for each registration.
        // The id is this package's name: apps_trial opens the tile by it. dsh removes the registration,
        // and so the tile, when this app is turned off or uninstalled.
        ctx.slots.inject('dsh-apps.apps', () => ctx.slots.register({ name: 'dsh-apps.apps', id: 'intake', label: "Intake" }, App));
      },
    };
  },
});
