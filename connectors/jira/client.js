// Jira: the form for the user's Atlassian API token, on the Plugins page. dsh draws no form from a
// plugin's settings; a bundle registers its own in the page's "plugins.bundle.config" slot, keyed
// by its package name, and the page shows it on the bundle's own page, under its description. The form sends
// the token to the host half's route and never gets it back: it shows only whether one is saved.
// Name each field with a label a user would read: apps_trial kind "app" finds them by those names.
window.__ModuleLoader__.load({
  id: 'jira',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const ROUTE = '/jira/credential';
    const send = async (method, body) => {
      const response = await fetch(ROUTE, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
      const answer = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(answer.error ?? 'HTTP ' + response.status);
      return answer;
    };
    // dsh's own theme tokens, with a fallback for each: the form follows the light and the dark theme.
    const line = '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.35))';
    const field = { padding: '8px 10px', borderRadius: 8, border: line, background: 'transparent', color: 'inherit', font: 'inherit', minWidth: 0 };
    const button = primary => ({ padding: '6px 14px', borderRadius: 8, font: 'inherit', fontWeight: 500, cursor: 'pointer', border: primary ? '1px solid transparent' : line, background: primary ? 'var(--dsw-alias-label-primary, #111)' : 'transparent', color: primary ? 'var(--dsw-alias-bg-base, #fff)' : 'inherit' });
    const pill = on => ({ fontSize: '0.86em', fontWeight: 500, padding: '2px 8px', borderRadius: 999, border: line, opacity: on ? 1 : 0.7 });
    function KeyForm(props) {
      const [saved, setSaved] = React.useState(null);
      const [value, setValue] = React.useState('');
      const [note, setNote] = React.useState('');
      const [busy, setBusy] = React.useState(false);
      React.useEffect(() => { fetch(ROUTE).then(r => r.json()).then(a => setSaved(Boolean(a.saved))).catch(() => setSaved(false)); }, []);
      const status = saved === null ? 'Checking...' : saved ? 'An API token is saved' : 'No API token is saved yet';
      if (props.view === 'summary') return status;
      const run = async (method, body, done) => {
        setBusy(true); setNote('');
        try { const answer = await send(method, body); setSaved(Boolean(answer.saved)); setValue(''); setNote(done); }
        catch (error) { setNote('Could not do that: ' + error.message); }
        finally { setBusy(false); }
      };
      const idle = busy || !value.trim();
      return h('form', { style: { display: 'grid', gap: 12, maxWidth: 560, padding: 16, margin: '16px 0', border: line, borderRadius: 12 }, onSubmit: event => { event.preventDefault(); run('POST', { value }, 'Saved. The next call uses it.'); } },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 10 } },
          h('strong', { style: { fontSize: '1.07em' } }, 'Your Atlassian API token'),
          h('span', { role: 'status', style: pill(saved) }, status)),
        h('label', { style: { display: 'grid', gap: 6, fontSize: '0.93em' } }, 'API token',
          h('input', { type: 'password', autoComplete: 'off', value, placeholder: saved ? 'Enter a new token to replace the saved one' : 'Paste your Atlassian API token', onChange: event => setValue(event.target.value), style: field })),
        h('div', { style: { fontSize: '0.86em', opacity: 0.7, lineHeight: 1.5 } }, 'The connector also needs the email address of your Atlassian account in its email setting.'),
        h('div', { style: { fontSize: '0.86em', opacity: 0.7, lineHeight: 1.5 } }, 'Kept in this Harness\'s credential store and sent to Jira only as HTTP basic auth with your account email. It is never shown again, never written to a settings file, and never sent to the chat.'),
        h('div', { style: { display: 'flex', gap: 8, alignItems: 'center' } },
          h('button', { type: 'submit', disabled: idle, style: Object.assign(button(true), idle ? { opacity: 0.4, cursor: 'default' } : null) }, saved ? 'Replace token' : 'Save token'),
          saved ? h('button', { type: 'button', disabled: busy, onClick: () => run('DELETE', {}, 'Removed.'), style: button(false) }, 'Remove key') : null,
          h('output', { 'aria-live': 'polite', style: { fontSize: '0.93em', opacity: 0.8 } }, note)));
    }
    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
          name: 'plugins.bundle.config', key: 'jira',
        }, KeyForm));
      },
    };
  },
});
