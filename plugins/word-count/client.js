window.__ModuleLoader__.load({
  id: 'word-count',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    // The panel is compact because it lives at the foot of the sidebar. It
    // borrows the look kit's control sizes and the Harness's theme tokens.
    const STYLE = `
.wc-panel {
  box-sizing: border-box;
  display: grid;
  gap: 8px;
  min-width: 0;
  margin: 0;
  padding: 12px;
  font-family: inherit;
  font-size: var(--dsh-content-font-size, 14px);
  line-height: 1.57;
  color: var(--dsw-alias-label-primary, inherit);
}
.wc-panel *, .wc-panel *::before, .wc-panel *::after { box-sizing: border-box; }
.wc-form { display: grid; gap: 6px; min-width: 0; margin: 0; }
.wc-label {
  display: block;
  margin: 0;
  font-size: 0.93em;
  line-height: 1.54;
  font-weight: 500;
}
.wc-input {
  display: block;
  width: 100%;
  min-width: 0;
  min-height: 60px;
  margin: 0;
  padding: 6px 10px;
  font: inherit;
  font-size: 1em;
  font-weight: 400;
  line-height: 1.5;
  color: var(--dsw-alias-label-primary, inherit);
  background: var(--dsw-specific-input-major, transparent);
  border: 1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.24));
  border-radius: var(--dsw-radius-md, 12px);
  resize: vertical;
}
.wc-input:hover { border-color: var(--dsw-alias-border-l3, rgba(128, 128, 128, 0.4)); }
.wc-input:focus-visible, .wc-button:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, Highlight);
  outline-offset: 2px;
}
.wc-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; min-width: 0; padding-top: 2px; }
.wc-button {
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
.wc-button:hover { opacity: 0.86; }
.wc-status {
  margin: 0;
  min-height: 20px;
  font-size: 0.93em;
  line-height: 1.54;
  color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary, inherit));
  overflow-wrap: anywhere;
}
.wc-status[data-state="result"] {
  color: var(--dsw-alias-label-primary, inherit);
  font-weight: 500;
}
@media (pointer: coarse) {
  .wc-input { min-height: 44px; }
  .wc-button { height: 44px; }
}
`;

    // A word is one run of non-whitespace characters. Leading, trailing and
    // repeated spaces, tabs and newlines separate words without adding any.
    function countWords(text) {
      const trimmed = String(text).trim();
      return trimmed === '' ? 0 : trimmed.split(/\s+/).length;
    }

    function formatCount(count) {
      const number = new Intl.NumberFormat('en').format(count);
      return number + (count === 1 ? ' word' : ' words');
    }

    function WordCountPanel({ wide }) {
      const [text, setText] = React.useState('');
      const [count, setCount] = React.useState(null);

      // The sidebar is a narrow rail when collapsed: leave no room for a
      // control that cannot fit. The draft survives a collapse while mounted.
      if (wide === false) return null;

      function handleSubmit(event) {
        event.preventDefault();
        setCount(countWords(text));
      }

      return h(React.Fragment, null,
        h('style', null, STYLE),
        h('section', { className: 'wc-panel', 'aria-label': 'Word count' },
          h('form', { className: 'wc-form', onSubmit: handleSubmit },
            h('label', { className: 'wc-label', htmlFor: 'word-count-words-to-count' }, 'Words to count'),
            h('textarea', {
              id: 'word-count-words-to-count',
              name: 'words',
              className: 'wc-input',
              rows: 2,
              autoComplete: 'off',
              value: text,
              onChange: event => setText(event.target.value),
            }),
            h('div', { className: 'wc-actions' },
              h('button', { type: 'submit', className: 'wc-button' }, 'Count'))),
          h('p', {
            className: 'wc-status',
            role: 'status',
            'data-state': count === null ? 'hint' : 'result',
          }, count === null ? 'Type some text, then press Count.' : formatCount(count))));
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
          name: 'sidebar.footer.action', id: 'word-count',
        }, WordCountPanel));
      },
    };
  },
});
