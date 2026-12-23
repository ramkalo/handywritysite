// The drawing screen, where a box is made or redrawn.

import { Pad } from './pad.js';
import { newBox } from './model.js';
import { renderBox } from './render.js';
import { $, $$, press, setValue } from './dom.js';

const HINTS = {
  button: 'Draw the whole button, including its border if you want one.',
  line: 'Write one line, or draw a doodle. It never wraps, and shrinks if the screen is too narrow.',
  paragraph: 'Write on the lines. Shaded areas are the words found. Skip a line to start a new paragraph.',
};
const TOOL_HINTS = {
  join: 'Tap two words on the same line to join them.',
  split: 'Tap a word where it should be cut in two.',
};

export class DrawScreen {
  /** @param {{ onDraft: (box) => void }} events  onDraft hears about every change */
  constructor({ onDraft }) {
    this.onDraft = onDraft;
    this.box = newBox('paragraph');
    this.pad = new Pad($('#pad'), {
      onChange: () => this.changed(),
      onMessage: (text) => this.say(text),
    });
    this.connect();
  }

  /**
   * @param box      the box to work on
   * @param options  title, lockType to hide the type choice, colors { paper, ink },
   *                 and onSave / onCancel
   */
  open(box, { title, lockType = false, paper, ink, onSave, onCancel }) {
    this.box = box;
    this.onSave = onSave;
    this.onCancel = onCancel;
    this.touched = false;
    $('#draw-title').textContent = title;
    $('#types').hidden = lockType;
    for (const el of [$('#pad'), $('#draw-preview')]) {
      el.style.background = paper;
      el.style.color = ink;
    }
    $('[data-color=""]').style.setProperty('--swatch', ink);
    setValue($('#gap'), box.gap);
    setValue($('#draw-text'), box.text);
    setValue($('#draw-size'), box.size);
    $('#keep-breaks').checked = box.keepBreaks;
    this.pad.ink = ink;
    this.pad.load(box);
    this.pad.set({ gap: box.gap });
    this.setColor(null, $('[data-color=""]'));
    this.setType(box.type);
    this.sizePreview();
  }

  current() {
    return { ...this.box, ...this.pad.doc };
  }

  changed() {
    this.touched = true;
    this.refresh();
    this.onDraft(this.current());
  }

  update(change) {
    Object.assign((this.box = { ...this.box }), change);
    this.changed();
  }

  refresh() {
    const { past, future, doc } = this.pad;
    $('#draw-undo').disabled = !past.length;
    $('#draw-redo').disabled = !future.length;
    $('#draw-clear').disabled = !doc.strokes.length;
    $('#draw-save').disabled = !doc.strokes.length;
    $('#draw-preview').innerHTML = doc.strokes.length
      ? `<div class="page-cell align-${this.box.align}">${renderBox(this.current())}</div>`
      : '<p class="empty">Your box will appear here as you draw.</p>';
  }

  say(text) {
    $('#hint').textContent = text || TOOL_HINTS[this.pad.tool] || HINTS[this.box.type];
  }

  setTool(tool) {
    press($$('[data-tool-button]'), $(`[data-tool-button="${tool}"]`));
    this.pad.set({ tool });
    this.say();
  }

  setType(type) {
    this.box = { ...this.box, type };
    press($$('[data-type]'), $(`[data-type="${type}"]`));
    for (const el of $$('[data-paragraph-only]')) el.hidden = type !== 'paragraph';
    this.pad.set({ type });
    if (type !== 'paragraph' && this.pad.tool in TOOL_HINTS) this.setTool('pen');
    this.say();
    this.refresh();
  }

  setColor(color, chosen) {
    press($$('[data-color]'), chosen);
    this.pad.set({ color });
    this.setTool('pen');
  }

  sizePreview() {
    const width = `${$('#preview-width').value}px`;
    $('#draw-preview').style.width = width;
    $('#preview-width-value').textContent = width;
  }

  connect() {
    const { pad } = this;
    for (const b of $$('[data-type]')) {
      b.addEventListener('click', () => {
        if (b.dataset.type === this.box.type) return;
        // A new box takes on the usual alignment and size for its type.
        const { align, size } = newBox(b.dataset.type);
        this.box = { ...this.box, align, size };
        setValue($('#draw-size'), size);
        this.setType(b.dataset.type);
        this.changed();
      });
    }
    for (const b of $$('[data-tool-button]')) {
      b.addEventListener('click', () => this.setTool(b.dataset.toolButton));
    }
    for (const b of $$('[data-color]')) {
      b.addEventListener('click', () => this.setColor(b.dataset.color || null, b));
    }
    for (const type of ['click', 'input']) {
      $('#custom-color').addEventListener(type, (e) => this.setColor(e.target.value, null));
    }
    for (const b of $$('[data-thickness]')) {
      b.addEventListener('click', () => {
        press($$('[data-thickness]'), b);
        pad.set({ thickness: Number(b.dataset.thickness) });
        this.setTool('pen');
      });
    }
    $('#draw-undo').addEventListener('click', () => pad.undo());
    $('#draw-redo').addEventListener('click', () => pad.redo());
    $('#draw-clear').addEventListener('click', () => pad.clear());
    $('#add-line').addEventListener('click', () => pad.addLine());
    $('#gap').addEventListener('input', (e) => {
      const gap = Number(e.target.value);
      pad.set({ gap });
      this.update({ gap });
    });
    $('#keep-breaks').addEventListener('change', (e) => this.update({ keepBreaks: e.target.checked }));
    $('#draw-text').addEventListener('input', (e) => this.update({ text: e.target.value }));
    $('#draw-size').addEventListener('input', (e) => this.update({ size: Number(e.target.value) }));
    $('#preview-width').addEventListener('input', () => this.sizePreview());
    $('#draw-save').addEventListener('click', () => this.onSave(this.current()));
    $('#draw-cancel').addEventListener('click', () => {
      if (this.touched && !confirm('Throw away the changes to this drawing?')) return;
      this.onCancel();
    });
  }
}
