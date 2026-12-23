// The preview screen: the real page in a landscape or portrait frame.

import { findProblems } from './model.js';
import { pageFiles, renderPage } from './render.js';
import { $, $$, make, press } from './dom.js';

const SHAPES = { landscape: [1024, 640], portrait: [390, 740] };

export class PreviewScreen {
  /** @param {{ onFix: (problem) => void }} events */
  constructor({ onFix }) {
    this.onFix = onFix;
    this.shape = 'landscape';
    for (const b of $$('[data-shape]')) {
      b.addEventListener('click', () => {
        this.shape = b.dataset.shape;
        this.fit();
      });
    }
    window.addEventListener('message', (e) => {
      if (e.source !== $('#preview-frame').contentWindow) return;
      if (typeof e.data?.previewLink === 'string') this.follow(e.data.previewLink);
    });
    new ResizeObserver(() => this.fit()).observe($('#preview-stage'));
  }

  open(project, pageId) {
    this.project = project;
    // A popup has no page of its own, so show the first page that opens it.
    const page = project.pages.find((p) => p.id === pageId);
    const opener = project.pages.find(
      (p) =>
        p.kind === 'page' &&
        p.rows.some((r) => r.items.some((id) => {
          const { kind, value } = project.boxes[id].action;
          return kind === 'popup' && value === pageId;
        })),
    );
    this.show(page?.kind === 'page' ? page : (opener ?? project.pages[0]));
    this.listProblems();
    this.fit();
  }

  show(page) {
    $('#preview-page').textContent = page.name;
    $('#preview-note').textContent = '';
    $('#preview-frame').srcdoc = renderPage(this.project, page, { preview: true });
  }

  follow(href) {
    for (const [id, file] of pageFiles(this.project)) {
      if (file === href) return this.show(this.project.pages.find((p) => p.id === id));
    }
    $('#preview-note').textContent = `On the real site, this opens ${href}`;
  }

  fit() {
    press($$('[data-shape]'), $(`[data-shape="${this.shape}"]`));
    const [w, h] = SHAPES[this.shape];
    const room = $('#preview-stage').clientWidth;
    if (!room) return;
    const scale = Math.min(1, room / w);
    Object.assign($('#preview-frame').style, { width: `${w}px`, height: `${h}px`, transform: `scale(${scale})` });
    Object.assign($('#preview-holder').style, { width: `${w * scale}px`, height: `${h * scale}px` });
  }

  listProblems() {
    const problems = findProblems(this.project);
    $('#problems').hidden = !problems.length;
    $('#problem-list').replaceChildren(
      ...problems.map((problem) => {
        const page = this.project.pages.find((p) => p.id === problem.pageId);
        const button = make('button', { type: 'button', textContent: 'Show me' });
        button.setAttribute('aria-label', `Show me: ${page.name}, ${problem.message}`);
        button.addEventListener('click', () => this.onFix(problem));
        return make('li', {}, make('span', { textContent: `${page.name}: ${problem.message}` }), button);
      }),
    );
  }
}
