// Refund Desk: the screen. It opens from its tile on the Apps page, in a panel as wide as the main
// column, and calls the host half through its route.
//
// Its controls are the ones the plan names, in the kinds it names, labelled with its words: every
// app trial checks them against the plan, and finds each one by the label you see below. Change a
// label only where the plan changed first.
//
// What the plan says this screen shows, which the host half's work must put on the page:
//   Description
//   Customer ID
//   Amount
//   Status
//   Refund
//   Refunded
//   12 charges
//   1 charge
//   0 charges
//   Loading charges…
//   Refunding…
//   No charges found in this Stripe account.
//   No Stripe API key is set. Add your secret key to the `apiKey` setting under Plugins, then reopen Refund Desk.
//   Stripe refused the API key (HTTP 401). Check the `apiKey` setting under Plugins, then reopen Refund Desk.
window.__ModuleLoader__.load({
  id: 'refund-desk',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    // The host half's route: index.js registers the same path. A route of the app's own (a download, say) hangs below it.
    const ROUTE = '/refund-desk/run';
    // The look kit: the classes a screen is built from, so it looks like a page of the Harness (the
    // playbook's guides/look.md lists them), and the line icons. It is this app's own, in
    // client.kit.js beside this file, which dsh fetches when the screen first opens: there is no need
    // to read or change it. Build the screen from its classes. Add a rule of your own only for what
    // it lacks, with dsh's theme tokens; apps_check refuses a colour that is not a token.
    let kit = null;
    const loadKit = () => kit ? Promise.resolve(kit) : require.async('./client.kit.js').then(k => (kit = k));
    const useKit = () => { const [k, setK] = React.useState(kit); React.useEffect(() => { let live = true; if (!k) loadKit().then(x => { if (live) setK(x); }); return () => { live = false; }; }, []); return k; };
    // The count is the card's heading; amounts line up on the right, and the status column sits at
    // the card's edge. On a narrow panel each row becomes a two-line block so no control is cut off.
    // Only layout and type weight are added; colours come from the kit's theme tokens.
    const STYLES = `
.apps-kit[data-app="refund-desk"] .refund-count { margin: 0; font-size: 1.54em; font-weight: 500; line-height: 1.4; font-variant-numeric: tabular-nums; }
.apps-kit[data-app="refund-desk"] .refund-table td.refund-description { font-weight: 500; overflow-wrap: anywhere; }
.apps-kit[data-app="refund-desk"] .refund-table td.refund-customer { overflow-wrap: anywhere; color: var(--dsw-alias-label-secondary, inherit); font-variant-numeric: tabular-nums; }
.apps-kit[data-app="refund-desk"] .refund-table th.refund-amount,
.apps-kit[data-app="refund-desk"] .refund-table td.refund-amount { padding-right: 24px; white-space: nowrap; font-variant-numeric: tabular-nums; }
.apps-kit[data-app="refund-desk"] .refund-table td.refund-amount { font-weight: 500; }
.apps-kit[data-app="refund-desk"] .refund-table th.refund-status,
.apps-kit[data-app="refund-desk"] .refund-table td.refund-status { padding-right: 0; text-align: right; white-space: nowrap; }
.apps-kit[data-app="refund-desk"] .refund-confirm { border-color: var(--dsw-alias-border-l2, rgba(128,128,128,0.24)); }
.apps-kit[data-app="refund-desk"] .refund-confirm dd.refund-remaining { font-weight: 500; font-variant-numeric: tabular-nums; }
@container (max-width: 620px) {
  .apps-kit[data-app="refund-desk"] .refund-table thead { display: none; }
  .apps-kit[data-app="refund-desk"] .refund-table,
  .apps-kit[data-app="refund-desk"] .refund-table tbody { display: block; width: 100%; }
  .apps-kit[data-app="refund-desk"] .refund-table tr { display: grid; grid-template-columns: minmax(0, 1fr) auto; column-gap: 12px; row-gap: 4px; padding: 12px 0; border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(128,128,128,0.14)); }
  .apps-kit[data-app="refund-desk"] .refund-table tbody tr:first-child { padding-top: 0; }
  .apps-kit[data-app="refund-desk"] .refund-table tbody tr:last-child { padding-bottom: 0; border-bottom: 0; }
  .apps-kit[data-app="refund-desk"] .refund-table td { display: block; min-width: 0; padding: 0; border: 0; }
  .apps-kit[data-app="refund-desk"] .refund-table td.refund-description { grid-column: 1; grid-row: 1; }
  .apps-kit[data-app="refund-desk"] .refund-table td.refund-amount { grid-column: 2; grid-row: 1; padding-right: 0; text-align: right; font-size: 0.93em; }
  .apps-kit[data-app="refund-desk"] .refund-table td.refund-customer { grid-column: 1; grid-row: 2; font-size: 0.86em; line-height: 1.5; }
  .apps-kit[data-app="refund-desk"] .refund-table td.refund-customer::before { content: attr(data-label) " "; color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary, inherit)); }
  .apps-kit[data-app="refund-desk"] .refund-table td.refund-status { grid-column: 2; grid-row: 2; align-self: center; padding: 0; text-align: right; }
}
`;
    // The root every screen is wrapped in: the kit's rules apply only inside it.
    function KitRoot({ children }) {
      const k = useKit();
      return h('div', { className: 'apps-kit', 'data-app': 'refund-desk' }, k ? h('style', null, k.css) : null, h('style', null, STYLES), h('div', { className: 'k-page' }, children));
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
    const bodyHint = value => String(value?.message ?? value ?? 'Try again.');
    // Once Stripe confirms, the pressed button is replaced by the word Refunded. Keep it in place
    // for a moment after confirmation so the browser can finish the click and focus change on the
    // control the user actually pressed, rather than having it disappear mid-click.
    const REFUND_CONFIRMED_HOLD_MS = 250;

    // One charge per row: its description, customer id and amount, then either the Refund button
    // or the word Refunded once the refund is confirmed. No other action is offered on a row.
    // Pressing Refund only opens the confirmation below; it never writes to Stripe by itself.
    function Rows({ rows, locked, onRefund }) {
      return h('table', { className: 'k-table refund-table' },
        h('thead', null,
          h('tr', null,
            h('th', { scope: 'col' }, 'Description'),
            h('th', { scope: 'col' }, 'Customer ID'),
            h('th', { scope: 'col', className: 'k-num refund-amount' }, 'Amount'),
            h('th', { scope: 'col', className: 'refund-status' }, 'Status'))),
        h('tbody', null, rows.map(row => h('tr', { key: row.id, 'data-charge-id': row.id, 'data-refunded': row.refunded ? 'true' : 'false' },
          h('td', { className: 'refund-description' }, row.Description),
          h('td', { className: 'refund-customer', 'data-label': 'Customer ID' }, row['Customer ID']),
          h('td', { className: 'k-num refund-amount' }, row.Amount),
          h('td', { className: 'refund-status' },
            row.refunded
              ? h('span', { className: 'k-tag' }, 'Refunded')
              : h('button', {
                type: 'button',
                className: 'k-button k-quiet k-small',
                disabled: locked,
                title: `Review a refund of ${row.Amount} for ${row.id} in full`,
                onClick: () => onRefund(row),
              }, 'Refund'))))));
    }

    // The confirmation shown after a read-only preview and before anything is written. It names
    // the exact target the host read from Stripe: the charge id, the currency and the remaining
    // amount in that currency (also in Stripe's integer minor units). Cancel only closes this
    // panel; it sends no refund request. Only Confirm refund asks the host to write, carrying the
    // preview's matching confirmation code.
    function ConfirmPanel({ preview, busy, onConfirm, onCancel }) {
      const currency = String(preview.currency).toUpperCase();
      return h('div', { className: 'k-card refund-confirm', role: 'alertdialog', 'aria-modal': 'false', 'aria-labelledby': 'refund-confirm-title', 'aria-describedby': 'refund-confirm-detail', 'data-confirm-charge': preview.chargeId },
        h('h2', { id: 'refund-confirm-title', className: 'k-title' }, 'Confirm refund'),
        h('dl', { className: 'k-pairs' },
          h('dt', null, 'Charge ID'), h('dd', { className: 'refund-confirm-charge' }, preview.chargeId),
          h('dt', null, 'Currency'), h('dd', { className: 'refund-confirm-currency' }, currency),
          h('dt', null, 'Remaining amount'), h('dd', { className: 'refund-remaining' }, preview.remainingAmount)),
        h('p', { id: 'refund-confirm-detail', className: 'k-hint' }, `Refund the remaining ${preview.remainingAmount} ${currency} (${preview.remaining} minor units) on charge ${preview.chargeId} in full? Nothing is sent to Stripe until you confirm.`),
        h('div', { className: 'k-row' },
          h('button', { type: 'button', className: 'k-button k-small', disabled: busy, onClick: event => { if (event.nativeEvent?.isTrusted) return onConfirm(preview); }, 'data-refund-confirm': preview.chargeId }, 'Confirm refund'),
          h('button', { type: 'button', className: 'k-button k-quiet k-small', disabled: busy, onClick: onCancel }, 'Cancel')));
    }

    function App() {
      // The host half's latest listing: its count ("12 charges") and the rows beneath it.
      const [result, setResult] = React.useState(null);
      const [loading, setLoading] = React.useState(true);
      // The id of the charge whose refund write is in flight, and of the one whose read-only
      // preview is being fetched. `confirming` holds the preview the user is asked to confirm.
      const [busyId, setBusyId] = React.useState(null);
      const [previewId, setPreviewId] = React.useState(null);
      const [confirming, setConfirming] = React.useState(null);
      const [error, setError] = React.useState('');
      // A synchronous guard for a second press that arrives before React has disabled the buttons.
      const busyRef = React.useRef(null);

      // Opening the app reads every page of charges straight away: there is nothing to fill in first.
      React.useEffect(() => {
        let live = true;
        (async () => {
          try {
            const response = await fetch(ROUTE, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'list' }) });
            let body = null;
            try { body = await response.json(); } catch { body = null; }
            if (!live) return;
            if (response.ok && body && typeof body.summary === 'string' && Array.isArray(body.rows)) {
              setResult({ summary: body.summary, rows: body.rows });
            } else {
              setError(body?.error ?? `Refund Desk could not load charges (HTTP ${response.status}). Try again.`);
            }
          } catch (problem) {
            if (live) setError(`Could not reach Refund Desk's host. ${bodyHint(problem)}`);
          } finally {
            if (live) setLoading(false);
          }
        })();
        return () => { live = false; };
      }, []);

      // Pressing Refund first asks the host for a read-only preview of the charge as it stands now.
      // Nothing is written here. When the preview answers, the confirmation panel shows its exact
      // charge id, currency and remaining amount. A refusal or a charge with nothing left to refund
      // shows the reason and opens no confirmation.
      async function preview(row) {
        if (busyRef.current !== null) return;
        busyRef.current = row.id;
        setPreviewId(row.id);
        setError('');
        try {
          const response = await fetch(ROUTE, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'preview', chargeId: row.id }) });
          let body = null;
          try { body = await response.json(); } catch { body = null; }
          if (!response.ok) throw new Error(body?.error ?? `Refund Desk could not preview the refund for ${row.id} (HTTP ${response.status}). No refund was sent; try again.`);
          if (!body || body.chargeId !== row.id || typeof body.confirmation !== 'string' || !body.confirmation || typeof body.currency !== 'string' || !body.currency || !Number.isSafeInteger(body.remaining) || body.remaining <= 0 || typeof body.remainingAmount !== 'string' || !body.remainingAmount) {
            throw new Error('Refund Desk did not return complete refund details. No refund was sent; try again.');
          }
          setConfirming({ chargeId: body.chargeId, currency: body.currency, remaining: body.remaining, remainingAmount: body.remainingAmount, confirmation: body.confirmation });
        } catch (problem) {
          setError(bodyHint(problem));
        } finally {
          busyRef.current = null;
          setPreviewId(null);
        }
      }

      // Cancel closes the confirmation and sends nothing: no refund request, no other message.
      function cancelRefund() {
        if (busyRef.current !== null) return;
        setConfirming(null);
        setError('');
      }

      // Only pressing Confirm refund in the confirmation panel reaches this write. The request
      // carries the preview's exact confirmation code, which the host checks against the charge
      // as it stands now before posting the refund. Only after Stripe confirms does the row change
      // to Refunded; a refusal keeps the row and its button as they were and closes the panel.
      // Every retry for the same charge reuses one Idempotency-Key on the host.
      async function refund(previewed) {
        if (busyRef.current !== null) return;
        if (!previewed || !confirming || previewed.chargeId !== confirming.chargeId || previewed.confirmation !== confirming.confirmation) return;
        busyRef.current = previewed.chargeId;
        setBusyId(previewed.chargeId);
        setError('');
        try {
          const response = await fetch(ROUTE, { method: 'POST', headers: { 'content-type': 'application/json', 'x-refund-decision': 'confirm' }, body: JSON.stringify({ action: 'Refund', chargeId: previewed.chargeId, confirmation: previewed.confirmation }) });
          let body = null;
          try { body = await response.json(); } catch { body = null; }
          if (!response.ok) throw new Error(body?.error ?? `Refund Desk could not refund ${previewed.chargeId} (HTTP ${response.status}). Try again.`);
          if (!body || body.refundedId !== previewed.chargeId) throw new Error('Refund Desk did not confirm that Stripe refunded the charge. The row was kept; try again.');
          await new Promise(resolve => setTimeout(resolve, REFUND_CONFIRMED_HOLD_MS));
          setResult(was => {
            if (!was) return was;
            const rows = was.rows.map(item => item.id === previewed.chargeId ? { ...item, Status: 'Refunded', refunded: true } : item);
            return { ...was, rows };
          });
          setConfirming(null);
        } catch (problem) {
          setConfirming(null);
          setError(bodyHint(problem));
        } finally {
          busyRef.current = null;
          setBusyId(null);
        }
      }

      const rows = result?.rows ?? [];
      return Screen(
        h('section', { className: 'k-card', 'aria-busy': loading || busyId !== null || previewId !== null ? 'true' : undefined },
          loading ? h('p', { className: 'k-status' }, h('progress', { 'aria-label': 'Loading charges' }), 'Loading charges…') : null,
          previewId !== null ? h('p', { className: 'k-status', role: 'status' }, h('progress', { 'aria-label': 'Checking the remaining amount' }), 'Checking the remaining amount…') : null,
          busyId !== null ? h('p', { className: 'k-status', role: 'status' }, h('progress', { 'aria-label': 'Refunding charge' }), 'Refunding…') : null,
          error ? h('p', { className: 'k-error', role: 'alert' }, error) : null,
          result ? h('output', { className: 'k-result refund-count', 'aria-live': 'polite' }, result.summary) : null,
          confirming ? h(ConfirmPanel, { preview: confirming, busy: busyId !== null, onConfirm: refund, onCancel: cancelRefund }) : null,
          result && rows.length ? h(Rows, { rows, locked: busyId !== null || previewId !== null || confirming !== null, onRefund: preview }) : null,
          result && !rows.length ? h('div', { className: 'k-empty' }, 'No charges found in this Stripe account.') : null));
    }
    // What the Apps page shows on this app's tile: one line, and the icon (the same drawing as icon.svg).
    App.app = { description: "Shows Stripe charges with their descriptions, customer ids and amounts, previews the exact remaining amount in its currency, and refunds a charge in full only after you confirm, with an idempotency key.", icon: "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 36 36\" width=\"36\" height=\"36\" fill=\"none\"><!-- Glyph \"receipt\" from Lucide (lucide.dev), ISC License --><style>svg{color:#0A0F18}@media (prefers-color-scheme:dark){svg{color:#FFFFFF}}</style><g transform=\"translate(6 6)\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2.5\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M12 17V7\"/><path d=\"M16 8h-6a2 2 0 0 0 0 4h4a2 2 0 0 1 0 4H8\"/><path d=\"M4 3a1 1 0 0 1 1-1 1.3 1.3 0 0 1 .7.2l.933.6a1.3 1.3 0 0 0 1.4 0l.934-.6a1.3 1.3 0 0 1 1.4 0l.933.6a1.3 1.3 0 0 0 1.4 0l.933-.6a1.3 1.3 0 0 1 1.4 0l.934.6a1.3 1.3 0 0 0 1.4 0l.933-.6A1.3 1.3 0 0 1 19 2a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1 1.3 1.3 0 0 1-.7-.2l-.933-.6a1.3 1.3 0 0 0-1.4 0l-.934.6a1.3 1.3 0 0 1-1.4 0l-.933-.6a1.3 1.3 0 0 0-1.4 0l-.933.6a1.3 1.3 0 0 1-1.4 0l-.934-.6a1.3 1.3 0 0 0-1.4 0l-.933.6a1.3 1.3 0 0 1-.7.2 1 1 0 0 1-1-1z\"/></g></svg>" };
    return {
      inject: ['slots'],
      apply(ctx) {
        // The Apps page (Apps Agent's) declares the slot "dsh-apps.apps" and shows a tile for each registration.
        // The id is this package's name: apps_trial opens the tile by it. dsh removes the registration,
        // and so the tile, when this app is turned off or uninstalled.
        ctx.slots.inject('dsh-apps.apps', () => ctx.slots.register({ name: 'dsh-apps.apps', id: 'refund-desk', label: "Refund Desk" }, App));
      },
    };
  },
});
