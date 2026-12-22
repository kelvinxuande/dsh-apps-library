// Release Notes: the screen. It opens from its tile on the Apps page, in a panel as wide as the main
// column, and calls the host half through its route.
//
// Its controls are the ones the plan names, in the kinds it names, labelled with its words: every
// app trial checks them against the plan, and finds each one by the label you see below. Change a
// label only where the plan changed first.
//
// What the plan says this screen shows, which the host half's work must put on the page:
//   Release Notes
//   pages
//   Published
window.__ModuleLoader__.load({
  id: 'release-notes',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    // The host half's route: index.js registers the same path. A route of the app's own (a download, say) hangs below it.
    const ROUTE = '/release-notes/run';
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
      return h('div', { className: 'apps-kit', 'data-app': 'release-notes' }, k ? h('style', null, k.css) : null, h('div', { className: 'k-page' }, children));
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
    // Reads the pages through the same operation the Publish button uses. `action: 'list'` is the
    // screen's opening read; Publish sends the button's name and the Title field.
    async function ask(payload) {
      const response = await fetch(ROUTE, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error ?? 'Release Notes could not reach its host route (HTTP ' + response.status + ').');
      return body;
    }
    function App() {
      const [values, setValues] = React.useState({ title: '' });
      // What the host half answered for the page list: countLabel ("12 pages"), rows of title and link.
      const [listed, setListed] = React.useState(null);
      // The Published <title> line after a successful publish, shown beside the form until the next action.
      const [notice, setNotice] = React.useState('');
      const [error, setError] = React.useState('');
      const [loading, setLoading] = React.useState(true);
      const [busy, setBusy] = React.useState(false);
      const set = (key, value) => setValues(was => ({ ...was, [key]: value }));
      // Opening the app reads the list, so the count and rows are there before anything is pressed.
      React.useEffect(() => {
        let live = true;
        ask({ action: 'list', title: '' })
          .then(body => { if (live) { setListed(body); setError(''); } })
          .catch(problem => { if (live) { setListed(null); setError(problem.message); } })
          .finally(() => { if (live) setLoading(false); });
        return () => { live = false; };
      }, []);
      async function press(action) {
        if (busy) return;
        setBusy(true);
        setError('');
        setNotice('');
        try {
          const body = await ask({ action, title: values.title });
          setListed(body);
          setNotice(body.summary ?? '');
        } catch (problem) {
          setError(problem.message);
        } finally {
          setBusy(false);
        }
      }
      const rows = Array.isArray(listed?.rows) ? listed.rows : [];
      const hasCount = Boolean(listed?.countLabel);
      return Screen(
        h('p', { className: 'k-lead' }, 'Every page in your Confluence space, with a link to open it. Publishing creates a new page titled as you type, with one paragraph: Drafted by Release Notes.'),
        h('form', { className: 'k-card k-stack', onSubmit: event => { event.preventDefault(); if (event.nativeEvent?.isComposing) return; press("Publish"); } },
          h('label', { className: 'k-field' }, "Title",
            h('input', { type: 'text', name: "title", autoComplete: 'off', className: 'k-input', value: values.title, onChange: event => set("title", event.target.value) })),
          h('div', { className: 'k-row' },
            h('button', { type: 'submit', className: 'k-button', disabled: busy }, "Publish"),
            busy ? h('progress', { 'aria-label': 'Publishing' }) : null),
          notice ? h('p', { className: 'k-result', role: 'status' }, notice) : null,
          error ? h('p', { className: 'k-error', role: 'status', style: { overflowWrap: 'anywhere' } }, error) : null),
        listed && listed.warning ? h('p', { className: 'k-hint', role: 'status' }, listed.warning) : null,
        hasCount || loading ? h('section', { className: 'k-card', 'aria-busy': loading || busy ? 'true' : 'false' },
          h('div', { className: 'k-head' },
            h('h3', { className: 'k-title' }, hasCount ? listed.countLabel : 'Pages'),
            busy ? h('span', { className: 'k-status' }, 'Publishing…') : null),
          loading ? h('p', { className: 'k-status' }, h('progress', { 'aria-label': 'Loading pages' }), 'Loading pages…') : null,
          !loading && hasCount && rows.length ? h('ul', { className: 'k-list', 'aria-label': 'Pages in this Confluence space' },
            rows.map((row, at) => h('li', { key: row.id || row.link || at },
              h('a', { className: 'k-link', href: row.link, target: '_blank', rel: 'noopener noreferrer', style: { overflowWrap: 'anywhere' } }, row.title)))) : null,
          !loading && hasCount && rows.length === 0 ? h('div', { className: 'k-empty' }, Icon('file'), h('strong', null, 'No pages in this space yet'), 'Publish the first one above.') : null) : null);
    }
    // What the Apps page shows on this app's tile: one line, and the icon (the same drawing as icon.svg).
    App.app = { description: "List every page in a Confluence space and publish a titled page with a Release Notes paragraph.", icon: "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 36 36\" width=\"36\" height=\"36\" fill=\"none\"><!-- Glyph \"notebook-pen\" from Lucide (lucide.dev), ISC License --><style>svg{color:#0A0F18}@media (prefers-color-scheme:dark){svg{color:#FFFFFF}}</style><g transform=\"translate(6 6)\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2.5\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M13.4 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7.4\"/><path d=\"M2 6h4\"/><path d=\"M2 10h4\"/><path d=\"M2 14h4\"/><path d=\"M2 18h4\"/><path d=\"M21.378 5.626a1 1 0 1 0-3.004-3.004l-5.01 5.012a2 2 0 0 0-.506.854l-.837 2.87a.5.5 0 0 0 .62.62l2.87-.837a2 2 0 0 0 .854-.506z\"/></g></svg>" };
    return {
      inject: ['slots'],
      apply(ctx) {
        // The Apps page (Apps Agent's) declares the slot "dsh-apps.apps" and shows a tile for each registration.
        // The id is this package's name: apps_trial opens the tile by it. dsh removes the registration,
        // and so the tile, when this app is turned off or uninstalled.
        ctx.slots.inject('dsh-apps.apps', () => ctx.slots.register({ name: 'dsh-apps.apps', id: 'release-notes', label: "Release Notes" }, App));
      },
    };
  },
});
