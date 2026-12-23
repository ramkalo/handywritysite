// Turning boxes into HTML. The preview and the exported site both use this, so
// they always match. No DOM access here.
//
// The data they work on is described in model.js.

import { LINE_H, makeStroke, strokeBounds, strokePath, unionBounds } from './strokes.js';
import { findWords, groupParagraphs } from './segment.js';
import { canHaveAction, toLink } from './model.js';

/** Styles for handwritten boxes. Font size sets the height of one ruled line. */
export const BOX_CSS = `
.hw { font-size: 64px; line-height: 1; max-width: 100%; }
.hw svg { display: block; overflow: visible; fill: currentColor; }
.hw-text {
  position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0;
  overflow: hidden; clip-path: inset(50%); white-space: nowrap; font-size: 16px;
}
.hw-line, .hw-paragraph { position: relative; margin: 0; }
.hw-line svg, .hw-button svg { min-width: 0; max-width: 100%; height: auto; }
.hw-paragraph { padding: 0.12em 0; }
.hw-row { display: flex; flex-wrap: wrap; column-gap: 0.3em; }
.hw-row + .hw-row.hw-new { margin-top: 0.6em; }
.hw-row svg { flex: none; height: 1em; max-width: 100%; }
.hw-button {
  position: relative; display: inline-flex; align-items: center; justify-content: center;
  box-sizing: border-box; min-width: 44px; min-height: 44px; margin: 0; padding: 0;
  border: 0; background: none; color: inherit; cursor: pointer;
}
.hw-button:hover { opacity: 0.75; }
.hw-button:active { transform: translateY(1px); }
.hw-button:focus-visible, .hw-picture:focus-visible { outline: 3px solid currentColor; outline-offset: 4px; }
.hw-picture {
  display: block; min-width: 0; max-width: 100%; margin: 0; padding: 0;
  border: 0; background: none; color: inherit;
}
a.hw-picture, button.hw-picture { cursor: pointer; }
.hw-picture img { display: block; max-width: 100%; height: auto; }
`.trim();

/** How rows are arranged. Side-by-side boxes stack on tall or narrow screens. */
export const ROW_CSS = `
.page-row { display: flex; align-items: center; gap: 24px; }
.page-row + .page-row { margin-top: 24px; }
.page-cell { display: flex; flex: 1 1 0; min-width: 0; justify-content: center; }
.page-cell > .hw { min-width: 0; }
.page-cell > .hw-button { min-width: 44px; }
.page-row.together { justify-content: center; }
.page-row.together > .page-cell { flex: 0 1 auto; }
.align-left { justify-content: flex-start; }
.align-right { justify-content: flex-end; }
.align-center .hw-row { justify-content: center; }
.align-right .hw-row { justify-content: flex-end; }
@media (orientation: portrait), (max-width: 639px) {
  .page-row:not(.together) { flex-direction: column; align-items: stretch; }
  .page-row:not(.together) > .page-cell { flex: none; }
}
`.trim();

const POPUP_CSS = `
.popup {
  box-sizing: border-box; width: min(640px, calc(100vw - 32px)); max-height: calc(100vh - 32px);
  padding: 0; border: 3px solid currentColor; background: var(--paper); color: var(--ink);
}
.popup::backdrop { background: rgba(0, 0, 0, 0.45); }
.popup-inside { padding: 16px 20px 24px; }
.popup-close { display: flex; justify-content: flex-end; margin-bottom: 8px; }
`.trim();

const POPUP_JS = `
document.addEventListener('click', (event) => {
  const opener = event.target.closest('[data-popup]');
  const open = document.querySelector('dialog[open]');
  if (opener) {
    if (open) open.close();
    document.getElementById(opener.dataset.popup).showModal();
  } else if (open && (event.target === open || event.target.closest('[data-close]'))) {
    open.close();
  }
});
`.trim();

// The preview can't follow links itself, so it tells the editor what was clicked.
const PREVIEW_JS = `
document.addEventListener('click', (event) => {
  const link = event.target.closest('a');
  if (!link) return;
  event.preventDefault();
  parent.postMessage({ previewLink: link.getAttribute('href') }, '*');
});
`.trim();

export function escapeHtml(value) {
  return String(value ?? '').replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch],
  );
}

/**
 * @param target  what a click does: { href }, { popup: elementId }, { close: true } or nothing
 * @param src     where the image file is, if not inside the box itself
 */
export function renderBox(box, { target, src } = {}) {
  if (box.type === 'image') return renderImage(box, target, src ?? box.src);
  if (!box.strokes.length) return '';
  const size = Number.isFinite(box.size) ? ` style="font-size:${box.size}px"` : '';
  const label = box.text?.trim() ? `<span class="hw-text">${escapeHtml(box.text.trim())}</span>` : '';
  if (box.type === 'button') {
    const [open, close] = clickable(target) ?? ['button type="button"', 'button'];
    return `<${open} class="hw hw-button"${size}>${label}${wholeDrawing(box.strokes)}</${close}>`;
  }
  if (box.type === 'line') {
    return `<div class="hw hw-line"${size}>${label}${wholeDrawing(box.strokes)}</div>`;
  }
  return `<div class="hw hw-paragraph"${size}>${label}${paragraphRows(box)}</div>`;
}

function renderImage(box, target, src) {
  const [open, close] = clickable(target) ?? ['div', 'div'];
  return (
    `<${open} class="hw-picture"><img src="${escapeHtml(src)}" alt="${escapeHtml(box.text.trim())}" ` +
    `width="${box.w}" height="${box.h}" style="width:${box.size}px"></${close}>`
  );
}

function clickable(target) {
  if (target?.href) return [`a href="${escapeHtml(target.href)}"`, 'a'];
  if (target?.popup) return [`button type="button" data-popup="${escapeHtml(target.popup)}"`, 'button'];
  if (target?.close) return ['button type="button" data-close', 'button'];
  return null;
}

// ---------- whole pages ----------

/** File name for every page, by page id. */
export function pageFiles(project) {
  const files = new Map();
  const used = new Set(['index']);
  for (const [i, page] of project.pages.entries()) {
    if (page.kind !== 'page') continue;
    if (i === 0) {
      files.set(page.id, 'index.html');
      continue;
    }
    const slug =
      page.name
        .normalize('NFKD')
        .toLowerCase()
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 60) || 'page';
    let name = slug;
    for (let n = 2; used.has(name); n++) name = `${slug}-${n}`;
    used.add(name);
    files.set(page.id, `${name}.html`);
  }
  return files;
}

export function siteCss(project) {
  return `:root { --paper: ${project.paper}; --ink: ${project.ink}; }
body { margin: 0; background: var(--paper); color: var(--ink); }
main { box-sizing: border-box; max-width: 960px; margin: 0 auto; padding: 32px 20px 64px; }
${BOX_CSS}
${ROW_CSS}
${POPUP_CSS}
`;
}

/** A complete HTML page. In a preview everything is inside the one document. */
export function renderPage(project, page, { preview = false } = {}) {
  const files = pageFiles(project);
  const popups = [];

  const targetOf = (box) => {
    if (!canHaveAction(box)) return null;
    const { kind, value } = box.action;
    if (kind === 'link') return { href: toLink(value) };
    if (kind === 'page') return { href: files.get(value) };
    const popup = kind === 'popup' && project.pages.find((p) => p.id === value && p.kind === 'popup');
    if (!popup) return null;
    if (!popups.includes(popup)) popups.push(popup);
    return { popup: `popup-${popup.id}` };
  };
  const rows = (of) =>
    of.rows
      .map(({ together, items }) => {
        const cells = items.map((id) => {
          const box = project.boxes[id];
          const src = preview || box.type !== 'image' ? undefined : imageFile(box);
          return `<div class="page-cell align-${box.align}">${renderBox(box, { target: targetOf(box), src })}</div>`;
        });
        return `<div class="page-row${together ? ' together' : ''}">${cells.join('')}</div>`;
      })
      .join('\n');

  const main = rows(page);
  // Popups can open other popups, so this list may grow while it is being read.
  let dialogs = '';
  for (const popup of popups) {
    dialogs +=
      `<dialog class="popup" id="popup-${popup.id}" aria-label="${escapeHtml(popup.name)}"><div class="popup-inside">` +
      `<div class="popup-close">${renderBox(closeButton(project), { target: { close: true } })}</div>\n` +
      `${rows(popup)}</div></dialog>\n`;
  }

  const title = page === project.pages[0] ? project.name : `${page.name} - ${project.name}`;
  const style = preview ? `<style>${siteCss(project)}</style>` : '<link rel="stylesheet" href="style.css">';
  const script = preview
    ? `<script>${POPUP_JS}\n${PREVIEW_JS}</script>`
    : popups.length
      ? '<script src="site.js"></script>'
      : '';
  return `<!DOCTYPE html>
<html lang="${escapeHtml(project.lang)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
${style}
</head>
<body>
<main>
${main}
</main>
${dialogs}${script}
</body>
</html>
`;
}

/** Every file of the finished site: [{ name, data }], data being text or bytes. */
export function exportFiles(project) {
  const files = [];
  for (const [id, name] of pageFiles(project)) {
    const page = project.pages.find((p) => p.id === id);
    files.push({ name, data: renderPage(project, page) });
  }
  const html = files.map((f) => f.data).join('');
  files.push({ name: 'style.css', data: siteCss(project) });
  if (html.includes('<script src="site.js">')) files.push({ name: 'site.js', data: `${POPUP_JS}\n` });
  for (const box of Object.values(project.boxes)) {
    // Skips pictures in popups that nothing opens.
    if (box.type !== 'image' || !html.includes(`src="${imageFile(box)}"`)) continue;
    const bytes = Uint8Array.from(atob(box.src.split(',')[1]), (ch) => ch.charCodeAt(0));
    files.push({ name: imageFile(box), data: bytes });
  }
  return files;
}

/** The hand-drawn close button, or a simple X until one is drawn. */
export function closeButton(project) {
  return project.boxes[project.closeBox] ?? DEFAULT_CLOSE;
}

const wobbly = (...points) => makeStroke(points.map(([x, y]) => ({ x, y, r: 3 })));
const DEFAULT_CLOSE = {
  type: 'button',
  text: 'Close',
  size: 64,
  strokes: [
    wobbly([4, 5], [18, 17], [31, 32], [46, 45]),
    wobbly([45, 3], [33, 18], [17, 30], [5, 47]),
  ],
};

function imageFile(box) {
  return `images/${box.id}.${box.src.startsWith('data:image/png') ? 'png' : 'jpg'}`;
}

function wholeDrawing(strokes) {
  const b = unionBounds(strokes.map(strokeBounds));
  return svg(strokes, b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0);
}

function paragraphRows(box) {
  const byId = new Map(box.strokes.map((s) => [s.id, s]));
  // Every word is exactly one ruled line tall, so baselines line up wherever the
  // word lands. Tall letters and tails spill outside the frame.
  const word = (w) =>
    svg(w.ids.map((id) => byId.get(id)), w.x0, w.line * LINE_H, w.x1 - w.x0, LINE_H);
  return groupParagraphs(findWords(box.strokes, box))
    .map((lines) => {
      const rows = box.keepBreaks ? lines : [lines.flat()];
      return rows
        .map((words, i) => `<div class="hw-row${i ? '' : ' hw-new'}">${words.map(word).join('')}</div>`)
        .join('');
    })
    .join('');
}

function svg(strokes, x, y, w, h) {
  const n = (v) => Math.round(v * 10) / 10;
  return (
    `<svg aria-hidden="true" focusable="false" viewBox="${n(x)} ${n(y)} ${n(w)} ${n(h)}" ` +
    `style="width:${Math.round((w / LINE_H) * 1000) / 1000}em">${paths(strokes)}</svg>`
  );
}

// Neighboring strokes of one color share a path.
function paths(strokes) {
  const runs = [];
  for (const s of strokes) {
    const color = /^#[0-9a-f]{6}$/i.test(s.c ?? '') ? s.c : null;
    if (!runs.length || runs.at(-1).color !== color) runs.push({ color, d: '' });
    runs.at(-1).d += strokePath(s);
  }
  return runs.map((r) => `<path${r.color ? ` fill="${r.color}"` : ''} d="${r.d}"/>`).join('');
}
