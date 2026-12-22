// Inventory: the screen. It opens from its tile on the Apps page, in a panel as wide as the main
// column, and calls the host half through its route.
//
// Its controls are the ones the plan names, in the kinds it names, labelled with its words: every
// app trial checks them against the plan, and finds each one by the label you see below. Change a
// label only where the plan changed first.
//
// What the plan says this screen shows, which the host half's work must put on the page:
//   parts
//   part
//   out of stock
//   Name
//   Quantity
//   Done
//   Not done
//   Loading stock…
//   No parts to show.
window.__ModuleLoader__.load({
  id: 'inventory',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    // The host half's route: index.js registers the same path. A route of the app's own (a download, say) hangs below it.
    const ROUTE = '/inventory/run';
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
      return h('div', { className: 'apps-kit', 'data-app': 'inventory' }, k ? h('style', null, k.css) : null, h('div', { className: 'k-page k-wide' }, children));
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
    // The Stock table: the three columns the operation names, in the order the plan gives them.
    // Quantity is read down its own right-aligned numeric column; Done and Not done are words.
    const StockTable = rows => h('table', { className: 'k-table' },
      h('thead', null, h('tr', null,
        h('th', { scope: 'col' }, 'Name'),
        h('th', { scope: 'col', className: 'k-num' }, 'Quantity'),
        h('th', { scope: 'col' }, 'Done'))),
      h('tbody', null, rows.map((row, at) => h('tr', { key: at },
        h('td', null, String(row.Name ?? '')),
        h('td', { className: 'k-num' }, String(row.Quantity ?? '')),
        h('td', null, h('span', { className: 'k-tag' }, String(row.Done ?? '')))))));
    // One request to the host half. Its error message is already written for the user.
    async function ask(onlyUnfinished) {
      let response;
      try {
        response = await fetch(ROUTE, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ onlyUnfinished }) });
      } catch (problem) {
        throw new Error('Could not reach Inventory. Try again.');
      }
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error ?? 'Inventory answered HTTP ' + response.status + '. Try again.');
      if (!body || typeof body.summary !== 'string' || typeof body.outOfStock !== 'string' || !Array.isArray(body.rows)) throw new Error('Inventory returned an answer it could not show. Try again.');
      return body;
    }
    // The first read of a slow connection keeps its working state for a readable spell, so a
    // result that was already waiting on a retry does not replace the progress message the
    // moment it arrives. A quick local read goes straight to its results.
    const SLOW_FIRST_LOAD_MS = 1500;
    const READABLE_PROGRESS_MS = 6500;
    function App() {
      // Whether the Only unfinished filter is active. Pressing the button again clears it.
      const [onlyUnfinished, setOnlyUnfinished] = React.useState(false);
      // The host half's answer: the two counts in words and the rows currently shown.
      const [result, setResult] = React.useState(null);
      const [error, setError] = React.useState('');
      const [busy, setBusy] = React.useState(true);
      const started = React.useRef(false);
      const latest = React.useRef(0);
      async function load(filter, firstLoad = false) {
        const request = ++latest.current;
        const began = Date.now();
        setBusy(true);
        setError('');
        setResult(null);
        try {
          const answer = await ask(filter);
          if (firstLoad) {
            const waited = Date.now() - began;
            if (waited >= SLOW_FIRST_LOAD_MS) {
              const remain = READABLE_PROGRESS_MS - waited;
              if (remain > 0) await new Promise(resolve => setTimeout(resolve, remain));
            }
          }
          if (request === latest.current) setResult(answer);
        } catch (problem) {
          if (request !== latest.current) return;
          setResult(null);
          setError(String(problem?.message ?? problem) || 'Could not load stock. Try again.');
        } finally {
          if (request === latest.current) setBusy(false);
        }
      }
      // Inventory opens showing every part: read every page once, without waiting for a press.
      React.useEffect(() => {
        if (started.current) return;
        started.current = true;
        load(false, true);
      }, []);
      function press() {
        const next = !onlyUnfinished;
        setOnlyUnfinished(next);
        load(next);
      }
      // The toggle stays usable while a read is under way: each press starts the read for the
      // state it selects, and only the newest answer is shown. An older answer is discarded.
      const button = h('button', { type: 'button', className: 'k-button', 'aria-pressed': onlyUnfinished, onClick: press }, "Only unfinished");
      return Screen(
        h('p', { className: 'k-lead' }, "See every part in the Stock table of your Airtable base, with how many parts are shown and how many are out of stock."),
        busy ? h('section', { className: 'k-card', 'aria-label': 'Stock' },
          h('div', { className: 'k-head' }, h('h3', { className: 'k-title' }, 'Stock'), button),
          h('p', { className: 'k-status', role: 'status' }, h('progress', { 'aria-label': 'Loading stock' }), 'Loading stock…')) : null,
        !busy && error ? h('section', { className: 'k-card', 'aria-label': 'Stock' },
          h('div', { className: 'k-head' }, h('h3', { className: 'k-title' }, 'Stock'), button),
          h('p', { className: 'k-error', role: 'alert' }, error)) : null,
        !busy && !error && result ? h(React.Fragment, null,
          h('div', { className: 'k-figures', role: 'group', 'aria-label': 'Stock summary' },
            h('div', { className: 'k-figure' }, h('span', null, 'Parts shown'), h('strong', null, result.summary)),
            h('div', { className: 'k-figure' }, h('span', null, 'Out of stock'), h('strong', null, result.outOfStock))),
          h('section', { className: 'k-card', 'aria-label': 'Stock' },
            h('div', { className: 'k-head' }, h('h3', { className: 'k-title' }, 'Stock'), button),
            result.rows.length ? StockTable(result.rows) : h('div', { className: 'k-empty' }, Icon('search'), h('strong', null, 'No parts to show.')))) : null);
    }
    // What the Apps page shows on this app's tile: one line, and the icon (the same drawing as icon.svg).
    App.app = { description: "See every part in the Stock table of your Airtable base, with how many parts are shown and how many are out of stock.", icon: "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 36 36\" width=\"36\" height=\"36\" fill=\"none\"><!-- Glyph \"boxes\" from Lucide (lucide.dev), ISC License --><style>svg{color:#0A0F18}@media (prefers-color-scheme:dark){svg{color:#FFFFFF}}</style><g transform=\"translate(6 6)\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2.5\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M2.97 12.92A2 2 0 0 0 2 14.63v3.24a2 2 0 0 0 .97 1.71l3 1.8a2 2 0 0 0 2.06 0L12 19v-5.5l-5-3z\"/><path d=\"m7 16.5-4.74-2.85\"/><path d=\"m7 16.5 5-3\"/><path d=\"M7 16.5v5.17\"/><path d=\"M12 13.5V19l3.97 2.38a2 2 0 0 0 2.06 0l3-1.8a2 2 0 0 0 .97-1.71v-3.24a2 2 0 0 0-.97-1.71L17 10.5z\"/><path d=\"m17 16.5-5-3\"/><path d=\"m17 16.5 4.74-2.85\"/><path d=\"M17 16.5v5.17\"/><path d=\"M7.97 4.42A2 2 0 0 0 7 6.13v4.37l5 3 5-3V6.13a2 2 0 0 0-.97-1.71l-3-1.8a2 2 0 0 0-2.06 0z\"/><path d=\"M12 8 7.26 5.15\"/><path d=\"m12 8 4.74-2.85\"/><path d=\"M12 13.5V8\"/></g></svg>" };
    return {
      inject: ['slots'],
      apply(ctx) {
        // The Apps page (Apps Agent's) declares the slot "dsh-apps.apps" and shows a tile for each registration.
        // The id is this package's name: apps_trial opens the tile by it. dsh removes the registration,
        // and so the tile, when this app is turned off or uninstalled.
        ctx.slots.inject('dsh-apps.apps', () => ctx.slots.register({ name: 'dsh-apps.apps', id: 'inventory', label: "Inventory" }, App));
      },
    };
  },
});
