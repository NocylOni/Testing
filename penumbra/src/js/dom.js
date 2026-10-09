// Tiny DOM helpers — no framework, no innerHTML with data.

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'vars') for (const [n, val] of Object.entries(v)) el.style.setProperty(n, val);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return el;
}

/** Labelled range input. Returns {el, set(v), get()}. `onInput` fires while dragging, `onChange` on release. */
export function slider({ label, min, max, step = 1, value, fmt = (v) => v, onInput, onChange, hint }) {
  const out = h('b', {}, fmt(value));
  const input = h('input', { type: 'range', min, max, step, value });
  input.addEventListener('input', () => { out.textContent = fmt(+input.value); onInput?.(+input.value); });
  input.addEventListener('change', () => onChange?.(+input.value));
  const el = h('div', { class: 'ctl' }, h('label', {}, h('span', {}, label), out), input, hint ? h('div', { class: 'hint' }, hint) : null);
  return {
    el, input,
    set(v) { input.value = v; out.textContent = fmt(+input.value); },
    get() { return +input.value; },
    range(lo, hi, st) { input.min = lo; input.max = hi; if (st) input.step = st; },
  };
}

/** Segmented control. `options` = [{value,label,title}]. */
export function seg(options, value, onChange) {
  const el = h('div', { class: 'seg' });
  const btns = options.map((o) => {
    const b = h('button', { type: 'button', title: o.title || '', class: o.value === value ? 'on' : '' }, o.label);
    b.addEventListener('click', () => { set(o.value); onChange?.(o.value); });
    el.append(b);
    return [o.value, b];
  });
  function set(v) { for (const [val, b] of btns) b.classList.toggle('on', val === v); }
  return { el, set };
}

export function download(canvasOrBlob, filename) {
  const go = (blob) => {
    const url = URL.createObjectURL(blob);
    const a = h('a', { href: url, download: filename });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  };
  if (canvasOrBlob instanceof Blob) go(canvasOrBlob);
  else canvasOrBlob.toBlob((b) => go(b), 'image/png');
}

let toastTimer = 0;
export function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}
