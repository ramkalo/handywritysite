// The page editor: pages, rows, and the settings of the selected box.

import {
  NO_ACTION, addPage, canHaveAction, dropTarget, findBox, isStacked, moveBox, newPage, removeBox,
  removePage, sizeLimits, stepTarget, toLink, typeName, updateBox, updatePage, updateRow,
} from './model.js';
import { renderBox } from './render.js';
import { $, $$, make, press, setValue } from './dom.js';

export class Editor {
  /**
   * @param {import('./model.js').History} history
   * @param {{ onChange: () => void, onRedraw: (box) => void }} events
   */
  constructor(history, { onChange, onRedraw }) {
    this.history = history;
    this.onChange = onChange;
    this.onRedraw = onRedraw;
    this.pageId = null;
    this.selected = null;
    this.pictures = new WeakMap(); // box -> rendered HTML
    this.connect();
  }

  get project() {
    return this.history.now;
  }

  get page() {
    return this.project.pages.find((p) => p.id === this.pageId) ?? this.project.pages[0];
  }

  /** Apply a change. Quick repeats with the same key undo as one step. */
  change(project, key) {
    this.history.push(project, key);
    this.render();
    this.onChange();
  }

  undo() {
    this.history.undo();
    this.render();
    this.onChange();
  }

  redo() {
    this.history.redo();
    this.render();
    this.onChange();
  }

  openPage(pageId, boxId = null) {
    this.pageId = pageId;
    this.selected = boxId;
    this.render();
  }

  select(boxId) {
    this.selected = boxId;
    this.render();
  }

  // ---------- drawing the screen ----------

  render() {
    const { project, page } = this;
    this.pageId = page.id;
    if (this.selected && findBox(project, this.selected)?.page !== page) this.selected = null;
    const focused = document.activeElement?.dataset?.focus;

    $('#undo').disabled = !this.history.past.length;
    $('#redo').disabled = !this.history.future.length;
    setValue($('#site-name'), project.name);
    setValue($('#site-paper'), project.paper);
    setValue($('#site-ink'), project.ink);

    this.renderPageList('page', $('#page-list'));
    this.renderPageList('popup', $('#popup-list'));
    $('#page-heading').textContent = page.kind === 'popup' ? 'Popup' : 'Page';
    setValue($('#page-name'), page.name);
    $('#page-delete').hidden = page === project.pages[0];
    $('#close-button-setting').hidden = page.kind !== 'popup';
    $('#close-button-reset').hidden = !project.closeBox;

    this.renderSheet();
    this.renderPanel();
    if (focused) $$('[data-focus]').find((el) => el.dataset.focus === focused)?.focus({ preventScroll: true });
  }

  renderPageList(kind, listEl) {
    const pages = this.project.pages.filter((p) => p.kind === kind);
    listEl.replaceChildren(
      ...pages.map((p) => {
        const button = make('button', { type: 'button', textContent: p.name.trim() || 'Untitled' });
        button.dataset.focus = `page-${p.id}`;
        if (p === this.page) button.setAttribute('aria-current', 'true');
        button.addEventListener('click', () => this.openPage(p.id));
        return make('li', {}, button);
      }),
    );
  }

  renderSheet() {
    const { project, page } = this;
    const sheet = $('#sheet');
    sheet.style.background = project.paper;
    sheet.style.color = project.ink;
    sheet.classList.toggle('is-popup', page.kind === 'popup');
    if (!page.rows.length) {
      sheet.replaceChildren(make('p', { className: 'empty', textContent: 'Nothing here yet. Draw a box or add a picture.' }));
      return;
    }
    sheet.replaceChildren(
      ...page.rows.map((row) => {
        const el = make('div', { className: `page-row${row.together ? ' together' : ''}` });
        el.append(...row.items.map((id) => this.renderCell(project.boxes[id])));
        return el;
      }),
    );
  }

  renderCell(box) {
    if (!this.pictures.has(box)) this.pictures.set(box, renderBox(box));
    const cell = make('div', { className: `page-cell align-${box.align}` });
    cell.dataset.box = box.id;
    cell.innerHTML = this.pictures.get(box);
    // The box's own buttons are for show here. A cover on top handles selecting.
    if (cell.firstElementChild) cell.firstElementChild.inert = true;
    const cover = make('button', { type: 'button', className: 'cover' });
    cover.dataset.focus = `box-${box.id}`;
    cover.setAttribute('aria-label', `Select ${typeName(box)}: ${box.text.trim() || 'no description'}`);
    cover.setAttribute('aria-pressed', String(box.id === this.selected));
    const grip = make('span', { className: 'grip', title: 'Drag to move' });
    grip.setAttribute('aria-hidden', 'true');
    cover.append(grip);
    cover.addEventListener('click', () => this.select(box.id));
    cover.addEventListener('dblclick', () => box.type !== 'image' && this.onRedraw(box));
    cover.addEventListener('pointerdown', (e) => {
      // Touch and pen need the grip, so that swiping over a box can still scroll.
      if (e.button === 0 && (e.pointerType === 'mouse' || e.target === grip)) this.startDrag(e, cover, cell, box.id);
    });
    cell.append(cover);
    return cell;
  }

  renderPanel() {
    const { project } = this;
    const box = project.boxes[this.selected];
    $('#panel').hidden = !box;
    $('#panel-empty').hidden = Boolean(box);
    if (!box) return;
    const { page, row } = findBox(project, box.id);

    $('#panel-title').textContent = { button: 'Button', line: 'Single line', paragraph: 'Paragraph', image: 'Picture' }[box.type];
    $('#box-redraw').hidden = box.type === 'image';
    setValue($('#box-text'), box.text);
    [$('#box-size').min, $('#box-size').max] = sizeLimits(box);
    setValue($('#box-size'), box.size);
    press($$('[data-align]'), $(`[data-align="${box.align}"]`));
    for (const b of $$('[data-move]')) b.disabled = !stepTarget(project, box.id, b.dataset.move);
    $('#together-setting').hidden = page.rows[row].items.length < 2;
    $('#together').checked = page.rows[row].together;

    $('#action-setting').hidden = !canHaveAction(box);
    const { kind, value } = box.action;
    setValue($('#action-kind'), kind);
    $('#action-link-setting').hidden = kind !== 'link';
    $('#action-page-setting').hidden = kind !== 'page' && kind !== 'popup';
    if (kind === 'link') {
      setValue($('#action-link'), value);
      const link = toLink(value);
      $('#action-link-note').textContent = !value.trim()
        ? 'A web address, email address or phone number.'
        : link
          ? `Opens ${link}`
          : 'That doesn’t look like a web address, email address or phone number.';
    } else if (kind !== 'none') {
      const choices = project.pages.filter((p) => p.kind === kind);
      const known = choices.some((p) => p.id === value);
      $('#action-page').replaceChildren(
        ...(known ? [] : [make('option', { value: '', textContent: choices.length ? 'Choose one' : `No ${kind}s yet` })]),
        ...choices.map((p) => make('option', { value: p.id, textContent: p.name.trim() || 'Untitled' })),
      );
      $('#action-page').value = known ? value : '';
    }
  }

  // ---------- dragging ----------

  startDrag(e, cover, cell, boxId) {
    const from = { x: e.clientX, y: e.clientY };
    let target = null;
    let dragging = false;
    const marker = make('div', { className: 'drop-marker' });
    const move = (ev) => {
      if (ev.pointerId !== e.pointerId) return;
      if (!dragging) {
        if (Math.hypot(ev.clientX - from.x, ev.clientY - from.y) < 6) return;
        dragging = true;
        cell.classList.add('dragging');
        $('#sheet').append(marker);
      }
      if (ev.clientY < 60) window.scrollBy(0, -14);
      if (ev.clientY > window.innerHeight - 60) window.scrollBy(0, 14);
      const rows = this.measureRows();
      target = dropTarget(rows, ev.clientX, ev.clientY, boxId);
      this.placeMarker(marker, rows, target);
    };
    const finish = (ev) => {
      if (ev.pointerId !== e.pointerId) return;
      cover.removeEventListener('pointermove', move);
      cover.removeEventListener('pointerup', finish);
      cover.removeEventListener('pointercancel', finish);
      marker.remove();
      cell.classList.remove('dragging');
      if (!dragging || ev.type !== 'pointerup' || !target) return;
      this.selected = boxId;
      this.droppedAt = ev.timeStamp;
      this.change(moveBox(this.project, boxId, target));
    };
    cover.setPointerCapture(e.pointerId);
    cover.addEventListener('pointermove', move);
    cover.addEventListener('pointerup', finish);
    cover.addEventListener('pointercancel', finish);
  }

  measureRows() {
    return $$('#sheet > .page-row').map((row) => {
      const { top, bottom } = row.getBoundingClientRect();
      const cells = [...row.children].map((c) => {
        const r = c.getBoundingClientRect();
        return { id: c.dataset.box, left: r.left, right: r.right, top: r.top, bottom: r.bottom };
      });
      return { top, bottom, cells };
    });
  }

  placeMarker(marker, rows, target) {
    const sheet = $('#sheet').getBoundingClientRect();
    let line;
    if ('newRow' in target) {
      const above = rows[target.newRow - 1];
      const below = rows[target.newRow];
      const y = above && below ? (above.bottom + below.top) / 2 : above ? above.bottom + 10 : below.top - 10;
      line = { x: sheet.left + 12, y: y - 2, w: sheet.width - 24, h: 4 };
    } else {
      const row = rows[target.row];
      const next = row.cells[target.index];
      const last = row.cells.at(-1);
      line = isStacked(row)
        ? { x: last.left, y: next ? next.top - 12 : last.bottom + 6, w: last.right - last.left, h: 4 }
        : { x: next ? next.left - 12 : last.right + 6, y: row.top, w: 4, h: row.bottom - row.top };
    }
    Object.assign(marker.style, {
      left: `${line.x - sheet.left}px`,
      top: `${line.y - sheet.top}px`,
      width: `${line.w}px`,
      height: `${line.h}px`,
    });
  }

  // ---------- controls ----------

  connect() {
    const site = (field, key) =>
      $(field).addEventListener('input', (e) => this.change({ ...this.project, [key]: e.target.value }, key));
    site('#site-name', 'name');
    site('#site-paper', 'paper');
    site('#site-ink', 'ink');

    $('#undo').addEventListener('click', () => this.undo());
    $('#redo').addEventListener('click', () => this.redo());

    for (const [button, kind] of [['#add-page', 'page'], ['#add-popup', 'popup']]) {
      $(button).addEventListener('click', () => {
        const count = this.project.pages.filter((p) => p.kind === kind).length + 1;
        const page = newPage(kind, `${kind === 'page' ? 'Page' : 'Popup'} ${count}`);
        this.pageId = page.id;
        this.change(addPage(this.project, page));
        $('#page-name').focus();
        $('#page-name').select();
      });
    }
    $('#page-name').addEventListener('input', (e) =>
      this.change(updatePage(this.project, this.page.id, { name: e.target.value }), `name-${this.page.id}`),
    );
    $('#page-delete').addEventListener('click', () => this.change(removePage(this.project, this.page.id)));

    const edit = (makeChange, key) => {
      const { selected } = this;
      if (selected) this.change(updateBox(this.project, selected, makeChange), key && `${key}-${selected}`);
    };
    $('#box-text').addEventListener('input', (e) => edit({ text: e.target.value }, 'text'));
    $('#box-size').addEventListener('input', (e) => edit({ size: Number(e.target.value) }, 'size'));
    for (const b of $$('[data-align]')) b.addEventListener('click', () => edit({ align: b.dataset.align }));
    for (const b of $$('[data-move]')) {
      b.addEventListener('click', () => {
        const target = stepTarget(this.project, this.selected, b.dataset.move);
        if (target) this.change(moveBox(this.project, this.selected, target));
      });
    }
    $('#together').addEventListener('change', (e) =>
      this.change(updateRow(this.project, this.selected, { together: e.target.checked })),
    );
    $('#action-kind').addEventListener('change', (e) => {
      const kind = e.target.value;
      // Preselect the only choice there is.
      const choices = this.project.pages.filter((p) => p.kind === kind);
      edit({ action: kind === 'none' ? NO_ACTION : { kind, value: choices.length === 1 ? choices[0].id : '' } });
    });
    $('#action-link').addEventListener('input', (e) => edit({ action: { kind: 'link', value: e.target.value } }, 'link'));
    $('#action-page').addEventListener('change', (e) => {
      const { kind } = this.project.boxes[this.selected].action;
      edit({ action: { kind, value: e.target.value } });
    });
    $('#box-redraw').addEventListener('click', () => this.onRedraw(this.project.boxes[this.selected]));
    $('#box-delete').addEventListener('click', () => this.change(removeBox(this.project, this.selected)));
    // Clicking bare paper clears the selection.
    $('#sheet').addEventListener('click', (e) => {
      const endOfDrag = e.timeStamp - this.droppedAt < 300;
      if (!e.target.closest('.cover') && this.selected && !endOfDrag) this.select(null);
    });
  }
}
