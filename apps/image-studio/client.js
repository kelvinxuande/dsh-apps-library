// Image Studio: the screen on the Apps page. Its controls are the ones the plan agreed, and it
// calls the host half through ROUTE. The host keeps the last generated image, so reopening the
// panel restores it; the Download button saves those same bytes through FILE_ROUTE.
window.__ModuleLoader__.load({
  id: 'image-studio',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const ROUTE = '/image-studio/run';
    const FILE_ROUTE = ROUTE + '/file';
    let kit = null;
    const loadKit = () => kit ? Promise.resolve(kit) : require.async('./client.kit.js').then(k => (kit = k));
    const useKit = () => { const [k, setK] = React.useState(kit); React.useEffect(() => { let live = true; if (!k) loadKit().then(x => { if (live) setK(x); }); return () => { live = false; }; }, []); return k; };
    function KitRoot({ children }) {
      const k = useKit();
      return h('div', { className: 'apps-kit', 'data-app': 'image-studio' }, k ? h('style', null, k.css) : null, h('div', { className: 'k-page' }, children));
    }
    const Screen = (...children) => h(KitRoot, null, ...children);
    const ICONS = {};
    function KitIcon({ name }) {
      const k = useKit();
      return h('svg', { className: 'k-icon', viewBox: '0 0 24 24', 'aria-hidden': true, dangerouslySetInnerHTML: { __html: ICONS[name] ?? k?.icons[name] ?? '' } });
    }
    const Icon = name => h(KitIcon, { name });
    // What each list offers, as the plan says. The host half holds the same list.
    const OPTIONS = {"model":["dola-seedream-5-0-flash-260915","dola-seedream-5-0-pro-260628","dola-seedream-5-5-261028"],"size":["2K","1K","1.5K","1:1","4:3","3:4","16:9","9:16","3:2","2:3","21:9"],"outputFormat":["png","jpeg"]};
    const MAX_FILE_BYTES = 30 * 1024 * 1024;
    const IMAGE_STYLE = { display: 'block', maxWidth: '100%', height: 'auto', border: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.3))', borderRadius: 'var(--dsw-radius-md, 12px)', background: 'var(--dsw-alias-bg-layer-1, transparent)' };
    const SIZE_STYLE = { fontVariantNumeric: 'tabular-nums' };
    // A file goes to the host half as base64 inside the request, so one request carries every value.
    const sent = file => file ? new Promise((done, fail) => {
      if (file.size > MAX_FILE_BYTES) return fail(new Error(file.name + ' is larger than 30 MB. Each input image must be 30 MB or smaller.'));
      const reader = new FileReader();
      reader.onerror = () => fail(new Error('Could not read ' + file.name + '. Try choosing it again.'));
      reader.onload = () => done({ name: file.name, base64: String(reader.result).split(',')[1] ?? '' });
      reader.readAsDataURL(file);
    }) : Promise.reject(new Error('Choose an image file first.'));
    const dimensionsOf = size => {
      const match = /^(\d+)x(\d+)$/i.exec(size ?? '');
      return match ? { width: Number(match[1]), height: Number(match[2]) } : {};
    };
    function App() {
      const [values, setValues] = React.useState({ prompt: '', model: "dola-seedream-5-0-flash-260915", size: "2K", outputFormat: "png", watermark: true, inputImages: [] });
      const [result, setResult] = React.useState(null);
      const [error, setError] = React.useState('');
      const [note, setNote] = React.useState('');
      const [busy, setBusy] = React.useState(false);
      const [downloading, setDownloading] = React.useState(false);
      const [over, setOver] = React.useState('');
      const nextFileId = React.useRef(0);
      const promptRef = React.useRef(null);
      const set = (key, value) => setValues(was => ({ ...was, [key]: value }));
      // Restore the last image the host generated, so closing and reopening the panel does not lose it.
      React.useEffect(() => {
        let live = true;
        fetch(ROUTE).then(response => response.ok ? response.json() : null).then(body => { if (live && body?.result) setResult(was => was ?? body.result); }).catch(() => {});
        return () => { live = false; };
      }, []);
      async function press(action) {
        if (busy || action !== 'Generate') return;
        const started = Date.now();
        setBusy(true);
        setError('');
        setNote('');
        let made = null;
        let failure = '';
        try {
          const response = await fetch(ROUTE, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, prompt: values.prompt, model: values.model, size: values.size, outputFormat: values.outputFormat, watermark: values.watermark, inputImages: await Promise.all(values.inputImages.map(entry => sent(entry.file))) }) });
          const body = await response.json().catch(() => ({}));
          if (response.ok && body.result) made = body.result;
          else failure = body.error ?? 'The app could not generate an image (HTTP ' + response.status + '). Try again.';
        } catch (problem) {
          failure = problem.message ?? String(problem);
        } finally {
          // A working state that was shown stays long enough to be read instead of flashing.
          const left = 350 - (Date.now() - started);
          if (left > 0) await new Promise(resolve => setTimeout(resolve, left));
          setBusy(false);
          // Show the new image (or the reason it failed) only once Generate is ready again,
          // so every action offered with a result can be used the moment it appears.
          if (made) setResult(made);
          if (failure) {
            setError(failure);
            if (/Enter a prompt/i.test(failure)) promptRef.current?.focus();
          }
        }
      }
      async function download() {
        if (!result || busy || downloading) return;
        setDownloading(true);
        setError('');
        setNote('');
        try {
          const response = await fetch(FILE_ROUTE, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: result.id }) });
          if (!response.ok) {
            const body = await response.json().catch(() => ({}));
            throw new Error(body.error ?? 'The app could not prepare the download (HTTP ' + response.status + '). Try again.');
          }
          const blob = await response.blob();
          const name = (response.headers.get('content-disposition') ?? '').match(/filename="([^"]+)"/)?.[1] ?? result.filename ?? 'generated-image.png';
          const url = URL.createObjectURL(blob);
          const link = Object.assign(document.createElement('a'), { href: url, download: name });
          document.body.append(link);
          link.click();
          link.remove();
          setNote('Saved as ' + name + '.');
          // Let the browser take the file before its temporary address is released.
          setTimeout(() => URL.revokeObjectURL(url), 10000);
        } catch (problem) {
          setError(problem.message);
        } finally {
          setDownloading(false);
        }
      }
      const picture = result ? dimensionsOf(result.size) : {};
      return Screen(
        h('p', { className: 'k-lead' }, "Describe the image you want, then press Generate."),
        h('form', { className: 'k-card k-stack', onSubmit: event => { event.preventDefault(); if (!event.isComposing) press("Generate"); } },
          h('label', { className: 'k-field' }, "Prompt",
            h('input', { ref: promptRef, type: 'text', name: "prompt", autoComplete: 'off', className: 'k-input', value: values.prompt, onChange: event => set("prompt", event.target.value) })),
          h('label', { className: 'k-field' }, "Model",
            h('span', { className: 'k-select' },
              h('select', { className: 'k-input', name: "model", value: values.model, onChange: event => set("model", event.target.value) },
                OPTIONS.model.map(option => h('option', { key: option, value: option }, option))))),
          h('label', { className: 'k-field' }, "Size",
            h('span', { className: 'k-select' },
              h('select', { className: 'k-input', name: "size", value: values.size, onChange: event => set("size", event.target.value) },
                OPTIONS.size.map(option => h('option', { key: option, value: option }, option))))),
          h('label', { className: 'k-field' }, "Output format",
            h('span', { className: 'k-select' },
              h('select', { className: 'k-input', name: "outputFormat", value: values.outputFormat, onChange: event => set("outputFormat", event.target.value) },
                OPTIONS.outputFormat.map(option => h('option', { key: option, value: option }, option))))),
          h('label', { className: 'k-check' },
            h('input', { type: 'checkbox', name: "watermark", checked: values.watermark, onChange: event => set("watermark", event.target.checked) }),
            "Watermark"),
          h('div', { className: 'k-stack' },
            h('label', { className: 'k-drop' + (over === "inputImages" ? ' k-over' : ''), onDragEnter: () => setOver("inputImages"), onDragLeave: () => setOver(''), onDragOver: event => event.preventDefault(), onDrop: event => { event.preventDefault(); setOver(''); const chosen = [...event.dataTransfer.files]; if (chosen.length) setValues(was => ({ ...was, inputImages: [...was.inputImages, ...chosen.map(file => ({ id: ++nextFileId.current, name: file.name, file }))] })); } },
              Icon('upload'),
              h('strong', null, "Input images"),
              h('span', null, "Optional: add up to 10 reference images, each under 30 MB."),
              // Every choice is added to the list, including one with the same name. The host refuses more than 10.
              h('input', { type: 'file', multiple: true, name: "inputImages", 'aria-label': "Input images", onChange: event => { const chosen = [...event.target.files].map(file => ({ id: ++nextFileId.current, name: file.name, file })); event.target.value = ''; if (chosen.length) setValues(was => ({ ...was, inputImages: [...was.inputImages, ...chosen] })); } })),
            values.inputImages.length ? h('ul', { className: 'k-list' }, values.inputImages.map(entry => h('li', { key: entry.id, className: 'k-row' },
              Icon('file'), h('span', null, entry.name),
              h('button', { type: 'button', className: 'k-button k-quiet k-small', 'aria-label': 'Remove ' + entry.name, onClick: () => setValues(was => ({ ...was, inputImages: was.inputImages.filter(item => item.id !== entry.id) })) }, 'Remove')))) : null),
          h('div', { className: 'k-row' },
            h('button', { type: 'submit', className: 'k-button', disabled: busy }, "Generate"),
            busy ? h('span', { className: 'k-status', role: 'status' }, h('progress', { 'aria-label': 'Generating image' }), "Generating…") : null)),
        error ? h('p', { className: 'k-error', role: 'status', 'aria-live': 'polite' }, error) : null,
        h('section', { className: 'k-card' },
          h('div', { className: 'k-head' },
            h('h3', { className: 'k-title' }, 'Generated image'),
            h('button', { type: 'button', className: 'k-button k-quiet k-small', disabled: busy || downloading || !result, onClick: download }, Icon('download'), "Download")),
          result
            ? h('div', { className: 'k-stack' },
              h('img', { key: result.id, src: result.src, alt: 'Generated image', width: picture.width, height: picture.height, style: IMAGE_STYLE, draggable: false }),
              h('p', { className: 'k-hint', style: SIZE_STYLE }, result.size))
            : h('div', { className: 'k-empty' }, Icon('sparkles'), h('span', null, "Your image will appear here after you press Generate.")),
          note ? h('p', { className: 'k-hint', role: 'status', 'aria-live': 'polite' }, note) : null));
    }
    // What the Apps page shows on this app's tile: one line, and the icon (the same drawing as icon.svg).
    App.app = { description: "Generate images through BytePlus ModelArk from a prompt and optional reference images.", icon: "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 36 36\" width=\"36\" height=\"36\" fill=\"none\"><!-- Glyph \"image\" from Lucide (lucide.dev), ISC License --><style>svg{color:#0A0F18}@media (prefers-color-scheme:dark){svg{color:#FFFFFF}}</style><g transform=\"translate(6 6)\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2.5\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><rect width=\"18\" height=\"18\" x=\"3\" y=\"3\" rx=\"2\" ry=\"2\"/><circle cx=\"9\" cy=\"9\" r=\"2\"/><path d=\"m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21\"/></g></svg>" };
    return {
      inject: ['slots'],
      apply(ctx) {
        // The Apps page declares "dsh-apps.apps" and shows a tile for each registration.
        ctx.slots.inject('dsh-apps.apps', () => ctx.slots.register({ name: 'dsh-apps.apps', id: 'image-studio', label: "Image Studio" }, App));
      },
    };
  },
});
