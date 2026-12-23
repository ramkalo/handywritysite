// The site being built, as plain data. No DOM access here.
//
// project { version, name, lang, paper, ink, closeBox, pages, boxes }
// page    { id, kind: 'page' | 'popup', name, rows: [{ id, together, items: [boxId] }] }
// box     { id, type, text, size, align, action, ...drawing or image fields }
// action  { kind: 'none' | 'link' | 'page' | 'popup', value }
//
// Nothing is edited in place: every function returns a new project. That makes
// undo a list of old projects, and lets drawings be cached by identity.

import { newId } from './strokes.js';
import { DEFAULT_GAP } from './segment.js';

export const MAX_PER_ROW = 4;
export const SIZE_LIMITS = { image: [40, 1000], drawing: [24, 160] };
export const NO_ACTION = { kind: 'none', value: '' };

const TYPES = ['button', 'line', 'paragraph', 'image'];
const IMAGE_DATA = /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+=*$/;

export function newProject(lang = 'en') {
  return {
    version: 1,
    name: 'My site',
    lang,
    paper: '#fffdf7',
    ink: '#222222',
    closeBox: null, // id of a hand-drawn close button for popups
    pages: [newPage('page', 'Home')], // the first page is always the home page
    boxes: {},
  };
}

export function newPage(kind, name) {
  return { id: newId(), kind, name, rows: [] };
}

export function newBox(type, fields = {}) {
  return {
    id: newId(),
    type,
    text: '',
    size: type === 'image' ? 400 : type === 'paragraph' ? 48 : 64,
    align: type === 'paragraph' ? 'left' : 'center',
    action: NO_ACTION,
    ...(type === 'image'
      ? { src: '', w: 1, h: 1 }
      : { strokes: [], joins: [], splits: [], gap: DEFAULT_GAP, keepBreaks: false }),
    ...fields,
  };
}

export const canHaveAction = (box) => box.type === 'button' || box.type === 'image';
export const sizeLimits = (box) => SIZE_LIMITS[box.type === 'image' ? 'image' : 'drawing'];

// ---------- pages ----------

export function addPage(project, page) {
  return { ...project, pages: [...project.pages, page] };
}

export function updatePage(project, pageId, change) {
  return { ...project, pages: project.pages.map((p) => (p.id === pageId ? { ...p, ...change } : p)) };
}

/** Remove a page and its boxes. The home page stays. */
export function removePage(project, pageId) {
  const page = project.pages.find((p) => p.id === pageId);
  if (!page || page === project.pages[0]) return project;
  const boxes = { ...project.boxes };
  for (const row of page.rows) for (const id of row.items) delete boxes[id];
  return { ...project, boxes, pages: project.pages.filter((p) => p !== page) };
}

// ---------- boxes ----------

/** Where a box is: { page, row, index }, with row and index as positions. */
export function findBox(project, boxId) {
  for (const page of project.pages) {
    for (const [row, { items }] of page.rows.entries()) {
      const index = items.indexOf(boxId);
      if (index !== -1) return { page, row, index };
    }
  }
  return null;
}

/** Add a box in a row of its own, below `afterId` or at the end of the page. */
export function addBox(project, pageId, box, afterId = null) {
  const page = project.pages.find((p) => p.id === pageId);
  const after = afterId ? findBox(project, afterId) : null;
  const at = after?.page === page ? after.row + 1 : page.rows.length;
  const next = { ...project, boxes: { ...project.boxes, [box.id]: box } };
  return updatePage(next, pageId, { rows: page.rows.toSpliced(at, 0, soloRow(box.id)) });
}

export function updateBox(project, boxId, change) {
  return { ...project, boxes: { ...project.boxes, [boxId]: { ...project.boxes[boxId], ...change } } };
}

export function removeBox(project, boxId) {
  const { [boxId]: gone, ...boxes } = project.boxes;
  const place = findBox(project, boxId);
  const next = { ...project, boxes };
  if (!place) return next;
  const rows = place.page.rows.map((r) => ({ ...r, items: r.items.filter((id) => id !== boxId) }));
  return updatePage(next, place.page.id, { rows: rows.filter((r) => r.items.length) });
}

export function updateRow(project, boxId, change) {
  const { page, row } = findBox(project, boxId);
  return updatePage(project, page.id, { rows: page.rows.with(row, { ...page.rows[row], ...change }) });
}

/**
 * Move a box within its page. The target is { newRow } for a row of its own at
 * that position, or { row, index } to sit beside others. Positions count the
 * page as it is before the move.
 */
export function moveBox(project, boxId, target) {
  const { page } = findBox(project, boxId);
  // Leave a hole where the box was, so the target positions still hold.
  const rows = page.rows.map((r) => ({ ...r, items: r.items.map((id) => (id === boxId ? null : id)) }));
  if ('newRow' in target) {
    rows.splice(target.newRow, 0, soloRow(boxId));
  } else {
    const { items } = rows[target.row];
    if (items.filter(Boolean).length >= MAX_PER_ROW) return project;
    items.splice(target.index, 0, boxId);
  }
  const filled = rows.map((r) => ({ ...r, items: r.items.filter(Boolean) })).filter((r) => r.items.length);
  return updatePage(project, page.id, { rows: filled });
}

/** The target for a one-step move, or null if there is nowhere to go. */
export function stepTarget(project, boxId, direction) {
  const { page, row, index } = findBox(project, boxId);
  const { rows } = page;
  const shared = rows[row].items.length > 1;
  switch (direction) {
    case 'up':
      return shared ? { newRow: row } : row > 0 ? { newRow: row - 1 } : null;
    case 'down':
      return shared ? { newRow: row + 1 } : row < rows.length - 1 ? { newRow: row + 2 } : null;
    case 'left':
      return index > 0 ? { row, index: index - 1 } : null;
    case 'right':
      return index < rows[row].items.length - 1 ? { row, index: index + 2 } : null;
    case 'beside': {
      const above = rows[row - 1]?.items.length;
      return above && above < MAX_PER_ROW ? { row: row - 1, index: above } : null;
    }
  }
  return null;
}

/**
 * Where a dragged box would land. `rows` are on-screen rectangles:
 * [{ top, bottom, cells: [{ id, left, right, top, bottom }] }].
 */
export function dropTarget(rows, x, y, dragId) {
  for (const [i, row] of rows.entries()) {
    const edge = Math.min(24, (row.bottom - row.top) * 0.3);
    if (y < row.top + edge) return { newRow: i };
    if (y > row.bottom - edge) continue;
    if (row.cells.filter((c) => c.id !== dragId).length >= MAX_PER_ROW) return { newRow: i + 1 };
    const stacked = isStacked(row);
    const before = row.cells.filter((c) =>
      stacked ? (c.top + c.bottom) / 2 < y : (c.left + c.right) / 2 < x,
    );
    return { row: i, index: before.length };
  }
  return { newRow: rows.length };
}

export const isStacked = ({ cells }) => cells.length > 1 && cells[1].top >= cells[0].bottom - 1;

// ---------- links ----------

/** Turn what someone typed into a safe link, or null. */
export function toLink(typed) {
  const text = String(typed ?? '').trim();
  let url = text;
  if (/^[\w.+-]+@[\w-]+(\.[\w-]+)+$/.test(text)) url = `mailto:${text}`;
  else if (/^\+?[\d\s().-]{7,}$/.test(text)) url = `tel:${text.replace(/[^\d+]/g, '')}`;
  else if (/^[\w-]+(\.[\w-]+)*\.[a-z]{2,}(:\d+)?([/?#]|$)/i.test(text)) url = `https://${text}`;
  try {
    const parsed = new URL(url);
    return ['http:', 'https:', 'mailto:', 'tel:'].includes(parsed.protocol) ? parsed.href : null;
  } catch {
    return null;
  }
}

/** Things worth fixing before publishing: [{ pageId, boxId, message }]. */
export function findProblems(project) {
  const problems = [];
  for (const page of project.pages) {
    const add = (boxId, message) => problems.push({ pageId: page.id, boxId, message });
    if (!page.rows.length) add(null, 'This page is empty.');
    for (const id of page.rows.flatMap((r) => r.items)) {
      const box = project.boxes[id];
      if (!box.text.trim()) add(id, `A ${typeName(box)} has no description for screen readers.`);
      if (!canHaveAction(box)) continue;
      const { kind, value } = box.action;
      if (kind === 'none' && box.type === 'button') add(id, `${nameOf(box)} doesn’t do anything yet.`);
      if (kind === 'link' && !toLink(value)) add(id, `${nameOf(box)} needs a working link.`);
      if ((kind === 'page' || kind === 'popup') && !project.pages.some((p) => p.id === value && p.kind === kind)) {
        add(id, `${nameOf(box)} needs a ${kind} to open.`);
      }
    }
  }
  return problems;
}

export function typeName(box) {
  return { button: 'button', line: 'line', paragraph: 'paragraph', image: 'picture' }[box.type];
}

function nameOf(box) {
  return box.text.trim() ? `“${box.text.trim()}”` : `A ${typeName(box)}`;
}

// ---------- undo ----------

export class History {
  constructor(project) {
    this.reset(project);
  }

  reset(project) {
    this.now = project;
    this.past = [];
    this.future = [];
    this.key = null;
  }

  /** Changes with the same key in quick succession, like typing, undo together. */
  push(project, key = null, time = Date.now()) {
    if (project === this.now) return;
    if (!(key && key === this.key && time - this.time < 1500)) this.past.push(this.now);
    this.now = project;
    this.future = [];
    this.key = key;
    this.time = time;
  }

  undo() {
    if (!this.past.length) return;
    this.future.push(this.now);
    this.now = this.past.pop();
    this.key = null;
  }

  redo() {
    if (!this.future.length) return;
    this.past.push(this.now);
    this.now = this.future.pop();
    this.key = null;
  }
}

// ---------- opening saved files ----------

/**
 * Rebuild a project from untrusted data, keeping only what is understood.
 * Throws if it isn't a project at all.
 */
export function readProject(data) {
  if (data?.version !== 1 || !Array.isArray(data.pages) || typeof data.boxes !== 'object' || !data.boxes) {
    throw new Error('This isn’t a site file made with this tool.');
  }
  const fresh = newProject();
  const boxes = {};
  for (const [id, raw] of Object.entries(data.boxes)) {
    const box = isId(id) && readBox(id, raw);
    if (box) boxes[id] = box;
  }
  const placed = new Set();
  const claim = (id) => typeof id === 'string' && Object.hasOwn(boxes, id) && !placed.has(id) && placed.add(id);
  const closeBox = boxes[data.closeBox]?.type === 'button' && claim(data.closeBox) ? data.closeBox : null;
  const seen = new Set();
  const pages = data.pages
    .filter((p) => isId(p?.id) && !seen.has(p.id) && seen.add(p.id))
    .map((p) => ({
      id: p.id,
      kind: p.kind === 'popup' ? 'popup' : 'page',
      name: text(p.name, 'Untitled'),
      rows: list(p.rows)
        .map((r) => ({
          id: isId(r?.id) ? r.id : newId(),
          together: r?.together === true,
          items: list(r?.items).slice(0, MAX_PER_ROW).filter(claim),
        }))
        .filter((r) => r.items.length),
    }));
  if (pages[0]?.kind !== 'page') throw new Error('This site file has no home page.');
  return {
    version: 1,
    name: text(data.name, fresh.name),
    lang: /^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i.test(data.lang) ? data.lang : fresh.lang,
    paper: color(data.paper) ?? fresh.paper,
    ink: color(data.ink) ?? fresh.ink,
    closeBox,
    pages,
    boxes: Object.fromEntries(Object.entries(boxes).filter(([id]) => placed.has(id))),
  };
}

export function readBox(id, raw) {
  if (!TYPES.includes(raw?.type)) return null;
  const base = newBox(raw.type);
  const [low, high] = sizeLimits(base);
  const box = {
    ...base,
    id,
    text: text(raw.text, ''),
    size: number(raw.size, low, high, base.size),
    align: ['left', 'center', 'right'].includes(raw.align) ? raw.align : base.align,
    action: ['link', 'page', 'popup'].includes(raw.action?.kind)
      ? { kind: raw.action.kind, value: text(raw.action.value, '') }
      : NO_ACTION,
  };
  if (raw.type === 'image') {
    if (!IMAGE_DATA.test(raw.src)) return null;
    return { ...box, src: raw.src, w: number(raw.w, 1, 1e5, 1), h: number(raw.h, 1, 1e5, 1) };
  }
  const isPair = (p) => Array.isArray(p) && p.length === 2 && p.every(isId);
  return {
    ...box,
    strokes: list(raw.strokes)
      .filter((s) => isId(s?.id) && list(s.p).length && s.p.length % 3 === 0 && s.p.every(Number.isFinite))
      .map((s) => ({ id: s.id, c: color(s.c), p: [...s.p] })),
    joins: list(raw.joins).filter(isPair),
    splits: list(raw.splits).filter(isPair),
    gap: number(raw.gap, 1, 100, DEFAULT_GAP),
    keepBreaks: raw.keepBreaks === true,
  };
}

const isId = (v) => typeof v === 'string' && /^[a-z0-9]{1,16}$/.test(v);
const list = (v) => (Array.isArray(v) ? v : []);
const text = (v, fallback) => (typeof v === 'string' ? v.slice(0, 5000) : fallback);
const color = (v) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : null);
const number = (v, low, high, fallback) =>
  Number.isFinite(v) ? Math.max(low, Math.min(high, v)) : fallback;

function soloRow(boxId) {
  return { id: newId(), together: false, items: [boxId] };
}
