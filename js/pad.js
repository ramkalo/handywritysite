// The drawing surface: pen, eraser, word fixing, undo. Knows nothing about pages.

import { BASELINE, LINE_H, hitsStroke, makeStroke, strokeBounds, strokePath, unionBounds } from './strokes.js';
import { findWords, joinWords, splitWord } from './segment.js';

const LINE_PX = 72; // on-screen height of a ruled line, when there is room
const MARGIN = 30; // pad units above the first line and below the last
const BUTTON_H = 300;
const MAX_LINES = 40;
const EMPTY = { strokes: [], joins: [], splits: [] };

export class Pad {
  /**
   * @param {HTMLElement} host  element the canvases go in
   * @param {{ onChange: () => void, onMessage: (text: string) => void }} events
   */
  constructor(host, { onChange, onMessage }) {
    this.host = host;
    this.onChange = onChange;
    this.onMessage = onMessage;

    this.type = 'paragraph';
    this.tool = 'pen'; // pen | erase | join | split
    this.lines = 5;
    this.color = null;
    this.thickness = 4;
    this.gap = undefined;
    this.ink = '#222222';

    this.doc = EMPTY; // replaced on every change, never edited in place
    this.past = [];
    this.future = [];
    this.words = [];
    this.picked = null; // first word tapped with the join tool
    this.active = null; // pointer currently down
    this.sawPen = false;
    this.shapes = new WeakMap();

    this.base = document.createElement('canvas');
    this.live = document.createElement('canvas');
    this.live.className = 'pad-live';
    host.append(this.base, this.live);

    this.live.addEventListener('pointerdown', (e) => this.down(e));
    this.live.addEventListener('pointermove', (e) => this.move(e));
    this.live.addEventListener('pointerup', (e) => this.up(e));
    this.live.addEventListener('pointercancel', (e) => this.cancel(e));
    this.live.addEventListener('pointerleave', () => !this.active && this.drawLive());
    // Stops iPad Safari from scrolling or selecting while the pencil is down.
    this.live.addEventListener('touchstart', (e) => e.preventDefault(), { passive: false });
    this.live.addEventListener('touchmove', (e) => e.preventDefault(), { passive: false });

    this.width = 0;
    new ResizeObserver(() => {
      if (host.clientWidth !== this.width) this.layout();
    }).observe(host);
    this.layout();
  }

  // ---------- settings ----------

  set(options) {
    Object.assign(this, options);
    this.picked = null;
    this.live.dataset.tool = this.tool;
    this.layout();
  }

  /** Start on a drawing, forgetting the previous one. */
  load({ strokes = [], joins = [], splits = [] }) {
    this.doc = { strokes, joins, splits };
    this.past = [];
    this.future = [];
    this.active = null;
    this.picked = null;
    const bottom = Math.max(0, unionBounds(strokes.map(strokeBounds)).y1);
    this.lines = Math.min(MAX_LINES, Math.max(5, Math.ceil(bottom / LINE_H) + 1));
    this.layout();
  }

  addLine() {
    this.lines = Math.min(MAX_LINES, this.lines + 1);
    this.layout();
  }

  // ---------- history ----------

  commit(change) {
    this.past.push(this.doc);
    this.future = [];
    this.doc = { ...this.doc, ...change };
    this.changed();
  }

  undo() {
    if (this.active || !this.past.length) return;
    this.future.push(this.doc);
    this.doc = this.past.pop();
    this.changed();
  }

  redo() {
    if (this.active || !this.future.length) return;
    this.past.push(this.doc);
    this.doc = this.future.pop();
    this.changed();
  }

  clear() {
    if (!this.active && this.doc.strokes.length) this.commit(EMPTY);
  }

  changed() {
    this.picked = null;
    this.layout();
    this.onChange();
  }

  // ---------- pointer input ----------

  at(e) {
    const box = this.live.getBoundingClientRect();
    return { x: (e.clientX - box.left) / this.scale, y: (e.clientY - box.top) / this.scale - MARGIN };
  }

  sample(e) {
    // Only pens report real pressure. Fingers and mice get an even line.
    const press = e.pointerType === 'pen' && e.pressure ? 0.45 + 1.1 * e.pressure : 1;
    const r = (this.thickness / 2) * press;
    const { x, y } = this.at(e);
    // Pointer capture keeps reporting past the edges, so hold the ink inside.
    const clamp = (v, low, high) => Math.max(low, Math.min(high, v));
    return {
      x: clamp(x, r, this.width / this.scale - r),
      y: clamp(y, r - MARGIN, this.rows + MARGIN - r),
      r,
    };
  }

  down(e) {
    if (e.button !== 0) return;
    if (e.pointerType === 'pen') {
      this.sawPen = true;
      // A palm that landed first loses to the pen.
      if (this.active?.kind === 'touch') this.cancel();
    }
    if (this.active || (e.pointerType === 'touch' && this.sawPen)) return;
    e.preventDefault();
    this.live.setPointerCapture(e.pointerId);
    this.active = { id: e.pointerId, kind: e.pointerType, samples: [], erased: new Set() };
    if (this.tool === 'pen') {
      this.active.samples.push(this.sample(e));
      this.drawLive();
    } else if (this.tool === 'erase') {
      this.eraseAt(this.at(e));
    }
  }

  move(e) {
    if (!this.active) {
      if (this.tool === 'split' && e.pointerType !== 'touch') this.drawLive(this.at(e));
      return;
    }
    if (e.pointerId !== this.active.id) return;
    const events = e.getCoalescedEvents?.() ?? [];
    for (const each of events.length ? events : [e]) {
      if (this.tool === 'pen') this.active.samples.push(this.sample(each));
      if (this.tool === 'erase') this.eraseAt(this.at(each));
    }
    if (this.tool === 'pen') this.scheduleLive();
    if (this.tool === 'split') this.drawLive(this.at(e));
  }

  up(e) {
    if (e.pointerId !== this.active?.id) return;
    const { samples, erased } = this.active;
    this.active = null;
    if (this.tool === 'pen') {
      this.commit({ strokes: [...this.doc.strokes, makeStroke(samples, this.color)] });
    } else if (this.tool === 'erase') {
      if (erased.size) this.commit({ strokes: this.doc.strokes.filter((s) => !erased.has(s.id)) });
    } else {
      this.fixWord(this.at(e));
    }
    this.drawLive();
  }

  cancel(e) {
    if (!this.active || (e && e.pointerId !== this.active.id)) return;
    this.active = null;
    this.drawBase();
    this.drawLive();
  }

  eraseAt({ x, y }) {
    const { erased } = this.active;
    const before = erased.size;
    for (const s of this.doc.strokes) {
      if (!erased.has(s.id) && hitsStroke(s, x, y, 7)) erased.add(s.id);
    }
    if (erased.size !== before) this.drawBase();
  }

  // ---------- fixing words ----------

  wordAt({ x, y }) {
    const line = Math.floor(y / LINE_H);
    const near = 8;
    return this.words.find((w) => w.line === line && x >= w.x0 - near && x <= w.x1 + near);
  }

  fixWord(point) {
    const word = this.wordAt(point);
    if (!word) {
      this.picked = null;
      this.drawBase();
      return;
    }
    if (this.tool === 'split') {
      const fix = splitWord(this.doc.strokes, this.doc, word, point.x);
      if (fix) this.commit(fix);
      else this.onMessage('That word is a single pen stroke, so it can’t be split. Erase it and lift the pen between words.');
      return;
    }
    if (!this.picked) {
      this.picked = word;
      this.drawBase();
      this.onMessage('Now tap the word to join it to.');
      return;
    }
    const fix = joinWords(this.doc.strokes, this.doc, this.picked, word);
    if (fix) {
      this.commit(fix);
      this.onMessage('');
    } else {
      const other = this.picked.line !== word.line;
      this.picked = null;
      this.drawBase();
      this.onMessage(other ? 'Only words on the same line can be joined.' : '');
    }
  }

  // ---------- drawing ----------

  layout() {
    this.width = this.host.clientWidth;
    if (!this.width) return;
    const ink = unionBounds(this.doc.strokes.map(strokeBounds));
    // Shrink only if existing ink wouldn't fit, such as after turning the device.
    this.scale = Math.min(LINE_PX / LINE_H, this.width / Math.max(1, ink.x1 - 0.5));
    const lines = { paragraph: this.lines * LINE_H, line: LINE_H, button: BUTTON_H }[this.type];
    // Ink from another box type is never cut off.
    this.rows = Math.max(lines, Math.ceil(Math.max(0, ink.y1 - MARGIN - 0.5) / LINE_H) * LINE_H);
    const height = Math.round((this.rows + 2 * MARGIN) * this.scale);
    this.dpr = Math.min(3, window.devicePixelRatio || 1);
    for (const canvas of [this.base, this.live]) {
      const w = Math.round(this.width * this.dpr);
      const h = Math.round(height * this.dpr);
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      canvas.style.height = `${height}px`;
    }
    this.words = this.type === 'paragraph' ? findWords(this.doc.strokes, { ...this.doc, gap: this.gap }) : [];
    this.drawBase();
    this.drawLive();
  }

  start(canvas) {
    const ctx = canvas.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const k = this.scale * this.dpr;
    ctx.setTransform(k, 0, 0, k, 0, MARGIN * k);
    return ctx;
  }

  drawBase() {
    const ctx = this.start(this.base);
    const right = this.width / this.scale;
    if (this.type !== 'button') {
      ctx.strokeStyle = '#b9cbe0';
      ctx.lineWidth = 1.5;
      for (let y = BASELINE; y < this.rows; y += LINE_H) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(right, y);
        ctx.stroke();
      }
    }
    const fixing = this.tool === 'join' || this.tool === 'split';
    for (const w of this.words) {
      const picked = this.picked?.ids[0] === w.ids[0];
      ctx.fillStyle = picked ? 'rgba(214, 120, 30, 0.35)' : `rgba(60, 110, 190, ${fixing ? 0.18 : 0.07})`;
      ctx.fillRect(w.x0 - 3, w.line * LINE_H + 4, w.x1 - w.x0 + 6, LINE_H - 8);
    }
    for (const s of this.doc.strokes) {
      ctx.globalAlpha = this.active?.erased.has(s.id) ? 0.15 : 1;
      this.fillStroke(ctx, s);
    }
    ctx.globalAlpha = 1;
  }

  scheduleLive() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = null;
      this.drawLive();
    });
  }

  drawLive(pointer) {
    const ctx = this.start(this.live);
    // The stroke in progress goes through the same cleanup as a finished one, so
    // it doesn't change shape when the pen lifts.
    if (this.active?.samples.length) this.fillStroke(ctx, makeStroke(this.active.samples, this.color, 'live'));
    if (pointer && this.tool === 'split' && this.wordAt(pointer)) {
      const top = Math.floor(pointer.y / LINE_H) * LINE_H;
      ctx.fillStyle = '#d6781e';
      ctx.fillRect(pointer.x - 1.5, top, 3, LINE_H);
    }
  }

  fillStroke(ctx, stroke) {
    let shape = this.shapes.get(stroke);
    if (!shape) this.shapes.set(stroke, (shape = new Path2D(strokePath(stroke))));
    ctx.fillStyle = stroke.c ?? this.ink;
    ctx.fill(shape);
  }
}
