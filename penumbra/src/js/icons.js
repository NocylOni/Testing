// Inline SVG icons (24×24 grid). Font glyphs differ between Windows font sets; these never do.

const NS = 'http://www.w3.org/2000/svg';
const P = {
  reference: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="9" cy="10" r="1.7"/><path d="M3.5 17.5 8.5 12.5l4 4 3-3 5 5"/>',
  values: '<circle cx="12" cy="12" r="8.2"/><path d="M12 3.8a8.2 8.2 0 0 1 0 16.4z" fill="currentColor"/>',
  light: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M18.7 5.3l-2.1 2.1M7.4 16.6l-2.1 2.1"/>',
  edges: '<path d="M3.5 18c2.5-9 6-10.5 8.5-5.5s5.5 3.5 8.5-8.5"/><circle cx="3.5" cy="18" r="1.3" fill="currentColor"/><circle cx="20.5" cy="4" r="1.3" fill="currentColor"/>',
  shapes: '<path d="M12 3 20 7.8v8.4L12 21l-8-4.8V7.8z"/><path d="M12 3v18M4 7.8l16 8.4"/>',
  flow: '<path d="M3 7.5c3-3 6 3 9 0s6 3 9 0M3 12.5c3-3 6 3 9 0s6 3 9 0M3 17.5c3-3 6 3 9 0s6 3 9 0"/>',
  squint: '<path d="M2.5 13.5S6 8 12 8s9.5 5.5 9.5 5.5S18 17.5 12 17.5 2.5 13.5 2.5 13.5z"/><circle cx="12" cy="13" r="2.4"/><path d="M4 8.5c3 1.5 13 1.5 16 0"/>',
  pencil: '<path d="M4 20l1.2-4.6L16.5 4.1a1.6 1.6 0 0 1 2.3 0l1.1 1.1a1.6 1.6 0 0 1 0 2.3L8.6 18.8z"/><path d="M14.5 6.2l3.3 3.3"/>',
  inspect: '<circle cx="12" cy="12" r="6.5"/><path d="M12 2.5v4M12 17.5v4M2.5 12h4M17.5 12h4"/>',
  measure: '<path d="M3.5 16.5 16.5 3.5l4 4-13 13z"/><path d="M7 13l2 2M10 10l1.5 1.5M13 7l2 2"/>',
  pan: '<path d="M12 3v18M3 12h18"/><path d="M12 3 9.5 5.8h5zM12 21l-2.5-2.8h5zM3 12l2.8-2.5v5zM21 12l-2.8-2.5v5z" fill="currentColor"/>',
  play: '<path d="M7 4.5 19.5 12 7 19.5z" fill="currentColor"/>',
  prev: '<path d="M15 5 8 12l7 7"/>',
  next: '<path d="M9 5l7 7-7 7"/>',
  clear: '<path d="M6 6l12 12M18 6 6 18"/>',
  swap: '<path d="M4 8h13l-3-3M20 16H7l3 3"/>',
  expand: '<path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7"/>',
};

export function icon(name, size = 16) {
  const s = document.createElementNS(NS, 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('width', size); s.setAttribute('height', size);
  s.setAttribute('fill', 'none'); s.setAttribute('stroke', 'currentColor');
  s.setAttribute('stroke-width', '1.8'); s.setAttribute('stroke-linecap', 'round'); s.setAttribute('stroke-linejoin', 'round');
  s.setAttribute('aria-hidden', 'true');
  s.innerHTML = P[name] || '';
  s.style.flex = 'none';
  return s;
}

/** Replace every <span data-icon="name"> in the document with the matching SVG. */
export function hydrateIcons(root = document) {
  root.querySelectorAll('[data-icon]').forEach((el) => {
    el.replaceChildren(icon(el.dataset.icon, Number(el.dataset.size) || 16));
  });
}
