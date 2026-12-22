// Restock: the screen. It opens from its tile on the Apps page, in a panel as wide as the main
// column, and calls the host half through its route.
//
// Its controls are the ones the plan names, in the kinds it names, labelled with its words: every
// app trial checks them against the plan, and finds each one by the label you see below. Change a
// label only where the plan changed first.
//
// What the plan says this screen shows, which the host half's work must put on the page:
//   products
//   product
//   Title
//   In stock
//   Loading products…
//   No products are below this level.
window.__ModuleLoader__.load({
  id: 'restock',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    // The host half's route: index.js registers the same path. A route of the app's own (a download, say) hangs below it.
    const ROUTE = '/restock/run';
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
      return h('div', { className: 'apps-kit', 'data-app': 'restock' }, k ? h('style', null, k.css) : null, h('div', { className: 'k-page k-wide' }, children));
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
    // Rows the host half answered with, as a table. Its headings are the keys of the first row, so
    // the operation names its own columns: `rows: [{ Company: 'Acme', Role: 'Frontend' }]`. A
    // number is read in a column of its own (k-num). An operation that answers nothing to list
    // leaves `rows` out, and the screen shows only what it said.
    const Rows = rows => h('table', { className: 'k-table' },
      h('thead', null, h('tr', null, Object.keys(rows[0]).map(column => h('th', { key: column, className: typeof rows[0][column] === 'number' ? 'k-num' : null }, column)))),
      h('tbody', null, rows.map((row, at) => h('tr', { key: at }, Object.keys(rows[0]).map(column => h('td', { key: column, className: typeof row[column] === 'number' ? 'k-num' : null }, String(row[column] ?? '')))))));
    // One request to the host half. Its error message is already written for the user.
    async function ask(action, below) {
      const response = await fetch(ROUTE, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, below }) });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error ?? 'Restock answered HTTP ' + response.status + '. Try again.');
      if (!body || typeof body.summary !== 'string' || !Array.isArray(body.rows)) throw new Error('Restock returned an answer it could not show. Try again.');
      return body;
    }
    function App() {
      const [values, setValues] = React.useState({ below: '' });
      // The host half's answer: its plain-digit count (`summary`), its rows, and the empty notice.
      const [result, setResult] = React.useState(null);
      const [error, setError] = React.useState('');
      const [busy, setBusy] = React.useState(true);
      const started = React.useRef(false);
      const latest = React.useRef(0);
      const set = (key, value) => setValues(was => ({ ...was, [key]: value }));
      async function load(action, below) {
        const request = ++latest.current;
        setBusy(true);
        setError('');
        setResult(null);
        try {
          const answer = await ask(action, below);
          if (request === latest.current) setResult(answer);
        } catch (problem) {
          if (request !== latest.current) return;
          setResult(null);
          setError(String(problem?.message ?? problem) || 'Could not load products. Try again.');
        } finally {
          if (request === latest.current) setBusy(false);
        }
      }
      async function press(action, below) {
        return load(action, below);
      }
      // Restock opens showing the whole store: read every page once, without waiting for a click.
      React.useEffect(() => {
        if (started.current) return;
        started.current = true;
        load("Apply", '');
      }, []);
      return Screen(
        h('p', { className: 'k-lead' }, "See every product in your Shopify store with its in-stock quantity, and narrow the list to stock below a level you choose."),
        h('form', { className: 'k-card k-stack', onSubmit: event => {
          if (event.nativeEvent?.isComposing) return;
          event.preventDefault();
          // The field itself is the source of truth at submit time: a fast replacement of the
          // threshold followed immediately by Apply must not read the previous render's value.
          const field = event.currentTarget.elements.namedItem("below");
          press("Apply", field && typeof field.value === 'string' ? field.value : values.below);
        } },
          h('label', { className: 'k-field' }, "Below",
            h('input', { type: 'text', name: "below", autoComplete: 'off', inputMode: 'decimal', spellCheck: false, className: 'k-input', value: values.below, onChange: event => set("below", event.target.value) })),
          h('div', { className: 'k-row' },
            h('button', { type: 'submit', className: 'k-button' }, "Apply"))),
        error ? h('p', { className: 'k-error', role: 'status' }, error) : null,
        busy ? h('section', { className: 'k-card', 'aria-label': 'Products' },
          h('p', { className: 'k-status', role: 'status' }, h('progress', { 'aria-label': 'Loading products' }), 'Loading products…')) : null,
        !busy && result ? h('section', { className: 'k-card', 'aria-label': 'Products' },
          h('output', { 'aria-live': 'polite', 'aria-label': 'Products shown', className: 'k-result k-title' }, result.summary),
          result.rows.length ? Rows(result.rows) : h('div', { className: 'k-empty' }, Icon('search'), h('strong', null, result.notice ?? 'No products are below this level.'))) : null);
    }
    // What the Apps page shows on this app's tile: one line, and the icon (the same drawing as icon.svg).
    App.app = { description: "See every product in your Shopify store with its in-stock quantity, and narrow the list to stock below a level you choose.", icon: "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 36 36\" width=\"36\" height=\"36\" fill=\"none\"><!-- Glyph \"package\" from Lucide (lucide.dev), ISC License --><style>svg{color:#0A0F18}@media (prefers-color-scheme:dark){svg{color:#FFFFFF}}</style><g transform=\"translate(6 6)\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2.5\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M11 21.73a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73z\"/><path d=\"M12 22V12\"/><polyline points=\"3.29 7 12 12 20.71 7\"/><path d=\"m7.5 4.27 9 5.15\"/></g></svg>" };
    return {
      inject: ['slots'],
      apply(ctx) {
        // The Apps page (Apps Agent's) declares the slot "dsh-apps.apps" and shows a tile for each registration.
        // The id is this package's name: apps_trial opens the tile by it. dsh removes the registration,
        // and so the tile, when this app is turned off or uninstalled.
        ctx.slots.inject('dsh-apps.apps', () => ctx.slots.register({ name: 'dsh-apps.apps', id: 'restock', label: "Restock" }, App));
      },
    };
  },
});
