import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  History, addBox, addPage, dropTarget, findProblems, moveBox, newBox, newPage, newProject,
  readProject, removeBox, removePage, stepTarget, toLink, updateBox, updateRow,
} from '../js/model.js';
import { exportFiles, pageFiles, renderPage, siteCss } from '../js/render.js';
import { makeStroke } from '../js/strokes.js';
import { zip } from '../js/zip.js';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const ink = () => ({ strokes: [makeStroke([{ x: 0, y: 0, r: 2 }, { x: 50, y: 50, r: 2 }])] });

// A home page with one button per name, each in its own row.
function site(...names) {
  let project = newProject();
  const ids = {};
  for (const name of names) {
    const box = newBox('button', { text: name, ...ink() });
    ids[name] = box.id;
    project = addBox(project, project.pages[0].id, box);
  }
  const layout = (p = project) => p.pages[0].rows.map((r) => r.items.map((id) => p.boxes[id].text).join('')).join(' ');
  return { project, ids, layout };
}
const act = (project, id, kind, value) => updateBox(project, id, { action: { kind, value } });
const file = (project, name) => exportFiles(project).find((f) => f.name === name)?.data;

test('boxes move into new rows, beside others, and within a row', () => {
  const { project, ids, layout } = site('a', 'b', 'c');
  assert.equal(layout(moveBox(project, ids.a, { newRow: 3 })), 'b c a');
  assert.equal(layout(moveBox(project, ids.c, { newRow: 0 })), 'c a b');
  assert.equal(layout(moveBox(project, ids.a, { newRow: 1 })), 'a b c');
  const beside = moveBox(project, ids.c, { row: 0, index: 1 });
  assert.equal(layout(beside), 'ac b');
  assert.equal(layout(moveBox(beside, ids.a, { row: 0, index: 2 })), 'ca b');
  assert.equal(layout(project), 'a b c', 'the original is untouched');
});

test('a row holds at most four boxes', () => {
  let { project, ids, layout } = site('a', 'b', 'c', 'd', 'e');
  for (const name of ['b', 'c', 'd', 'e']) project = moveBox(project, ids[name], { row: 0, index: 9 });
  assert.equal(layout(project), 'abcd e');
});

test('move buttons go one step, and stop at the ends', () => {
  const { project, ids, layout } = site('a', 'b', 'c');
  const step = (p, name, way) => {
    const target = stepTarget(p, ids[name], way);
    return target && moveBox(p, ids[name], target);
  };
  assert.equal(step(project, 'a', 'up'), null);
  assert.equal(step(project, 'c', 'down'), null);
  assert.equal(layout(step(project, 'a', 'down')), 'b a c');
  assert.equal(layout(step(project, 'c', 'up')), 'a c b');
  const pair = step(project, 'b', 'beside');
  assert.equal(layout(pair), 'ab c');
  assert.equal(layout(step(pair, 'a', 'right')), 'ba c');
  assert.equal(layout(step(pair, 'b', 'left')), 'ba c');
  assert.equal(layout(step(pair, 'b', 'up')), 'b a c');
  assert.equal(layout(step(pair, 'a', 'down')), 'b a c');
});

test('dropping lands between rows near their edges, and beside boxes in the middle', () => {
  const cell = (id, left, top = 0) => ({ id, left, right: left + 100, top, bottom: top + 100 });
  const rows = [
    { top: 0, bottom: 100, cells: [cell('a', 0), cell('b', 100)] },
    { top: 120, bottom: 220, cells: [cell('c', 0, 120)] },
  ];
  assert.deepEqual(dropTarget(rows, 50, -10, 'c'), { newRow: 0 });
  assert.deepEqual(dropTarget(rows, 50, 110, 'a'), { newRow: 1 });
  assert.deepEqual(dropTarget(rows, 50, 400, 'a'), { newRow: 2 });
  assert.deepEqual(dropTarget(rows, 100, 50, 'c'), { row: 0, index: 1 });
  assert.deepEqual(dropTarget(rows, 190, 50, 'c'), { row: 0, index: 2 });
  const stacked = [{ top: 0, bottom: 200, cells: [cell('a', 0, 0), cell('b', 0, 100)] }];
  assert.deepEqual(dropTarget(stacked, 90, 100, 'c'), { row: 0, index: 1 });
  assert.deepEqual(dropTarget([], 5, 5, 'c'), { newRow: 0 });
});

test('removing the last box in a row removes the row, and removing a page removes its boxes', () => {
  const { project, ids, layout } = site('a', 'b');
  assert.equal(layout(removeBox(project, ids.a)), 'b');
  const page = newPage('page', 'Blog');
  const box = newBox('line', ink());
  const bigger = addBox(addPage(project, page), page.id, box);
  assert.equal(Object.keys(removePage(bigger, page.id).boxes).length, 2);
  assert.equal(removePage(bigger, bigger.pages[0].id), bigger, 'home stays');
});

test('typed links become safe links', () => {
  assert.equal(toLink('example.com/me'), 'https://example.com/me');
  assert.equal(toLink('example.com:8080/x'), 'https://example.com:8080/x');
  assert.equal(toLink(' http://example.com '), 'http://example.com/');
  assert.equal(toLink('me@example.com'), 'mailto:me@example.com');
  assert.equal(toLink('+1 (555) 010-9999'), 'tel:+15550109999');
  for (const bad of ['javascript:alert(1)', 'java\nscript:alert(1)', 'data:text/html,x', 'file:///etc', 'hello', '', null]) {
    assert.equal(toLink(bad), null, String(bad));
  }
});

test('buttons link to websites, pages and nothing', () => {
  let { project, ids } = site('web', 'blog', 'bad', 'gone');
  const blog = newPage('page', 'My Blóg!');
  project = addPage(project, blog);
  project = act(project, ids.web, 'link', 'example.com/?a=1&b="2"');
  project = act(project, ids.blog, 'page', blog.id);
  project = act(project, ids.bad, 'link', 'javascript:alert(1)');
  project = act(project, ids.gone, 'page', 'nosuchpage');
  const html = file(project, 'index.html');
  assert.deepEqual([...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]), [
    'style.css', 'https://example.com/?a=1&amp;b=%222%22', 'my-blog.html',
  ]);
  assert.ok(!html.includes('javascript:'));
  assert.ok(file(project, 'my-blog.html').includes('<title>My Blóg! - My site</title>'));
  assert.equal(findProblems(project).filter((p) => p.boxId).length, 2);
});

test('page files never clash', () => {
  let project = newProject();
  for (const name of ['Index', 'Post', 'post', '日本']) project = addPage(project, newPage('page', name));
  assert.deepEqual([...pageFiles(project).values()], ['index.html', 'index-2.html', 'post.html', 'post-2.html', 'page.html']);
});

test('popups are included only where they can open, once each, even in a loop', () => {
  let { project, ids } = site('open');
  const [one, two, unused] = ['One', 'Two', 'Unused'].map((n) => newPage('popup', n));
  for (const p of [one, two, unused]) project = addPage(project, p);
  assert.equal(file(project, 'site.js'), undefined);
  const next = newBox('button', { text: 'next', ...ink(), action: { kind: 'popup', value: two.id } });
  const back = newBox('button', { text: 'back', ...ink(), action: { kind: 'popup', value: one.id } });
  project = addBox(addBox(project, one.id, next), two.id, back);
  project = act(project, ids.open, 'popup', one.id);
  const html = file(project, 'index.html');
  assert.equal(html.match(/<dialog/g).length, 2);
  assert.ok(html.includes(`data-popup="popup-${one.id}"`) && html.includes(`id="popup-${one.id}"`));
  assert.equal(html.match(/data-close/g).length, 2);
  assert.ok(html.includes('<script src="site.js">') && file(project, 'site.js').includes('showModal'));
});

test('pictures become files, and the preview keeps them inline', () => {
  let { project } = site();
  const image = newBox('image', { text: '"cat"', src: `data:image/png;base64,${PNG}`, w: 10, h: 5 });
  project = addBox(project, project.pages[0].id, image);
  const html = file(project, 'index.html');
  assert.ok(html.includes(`src="images/${image.id}.png" alt="&quot;cat&quot;"`));
  assert.deepEqual(Buffer.from(file(project, `images/${image.id}.png`)), Buffer.from(PNG, 'base64'));
  assert.ok(renderPage(project, project.pages[0], { preview: true }).includes(image.src));
});

test('rows stack in portrait unless kept together', () => {
  let { project, ids } = site('a', 'b');
  project = moveBox(project, ids.b, { row: 0, index: 1 });
  assert.ok(file(project, 'index.html').includes('class="page-row"'));
  project = updateRow(project, ids.a, { together: true });
  assert.ok(file(project, 'index.html').includes('class="page-row together"'));
  assert.match(siteCss(project), /@media \(orientation: portrait\), \(max-width: 639px\) \{\s*\.page-row:not\(\.together\) \{ flex-direction: column/);
});

test('names are escaped in the page', () => {
  const project = { ...site('a').project, name: '</title><script>x' };
  assert.ok(!file(project, 'index.html').includes('<script'));
});

test('undo and redo, with quick edits to one field grouped', () => {
  const h = new History('a');
  h.push('b', 'name', 0);
  h.push('bc', 'name', 100);
  h.push('bcd', 'name', 200);
  h.push('other', null, 300);
  h.undo();
  assert.equal(h.now, 'bcd');
  h.undo();
  assert.equal(h.now, 'a');
  h.redo();
  assert.equal(h.now, 'bcd');
});

test('a saved project reads back the same', () => {
  let { project, ids } = site('a', 'b');
  project = act(moveBox(project, ids.b, { row: 0, index: 1 }), ids.a, 'link', 'example.com');
  assert.deepEqual(readProject(JSON.parse(JSON.stringify(project))), project);
});

test('damaged or hostile files are rejected or cleaned', () => {
  for (const bad of [null, 5, {}, { version: 1, pages: [], boxes: {} }, { version: 2 }]) {
    assert.throws(() => readProject(bad));
  }
  const evil = '"><script>alert(1)</script>';
  const read = readProject({
    version: 1, name: 7, lang: evil, paper: evil, ink: evil, closeBox: 'constructor',
    boxes: {
      a: { type: 'image', src: `data:image/svg+xml,${evil}` },
      b: { type: 'image', src: `data:image/png;base64,${PNG}`, w: evil, h: 1, size: evil, align: evil },
      c: { type: 'line', size: 1e9, strokes: [{ id: 'x', p: [1, 2, evil] }, { id: 'y', c: evil, p: [1, 2, 3] }] },
      [evil]: { type: 'line' },
    },
    pages: [{ id: 'home', name: evil, rows: [{ items: ['a', 'b', 'c', 'c', 'constructor', evil] }] }],
  });
  assert.deepEqual(read.pages[0].rows[0].items, ['b', 'c']);
  assert.equal(read.boxes.c.strokes.length, 1);
  assert.equal(read.boxes.c.size, 160);
  assert.ok(exportFiles(read).every((f) => typeof f.data !== 'string' || !f.data.includes('<script')));
});

test('the zip is valid and holds the exact files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'handywrity-'));
  try {
    const path = join(dir, 'site.zip');
    const files = [{ name: 'index.html', data: 'héllo' }, { name: 'images/a.png', data: Uint8Array.from(Buffer.from(PNG, 'base64')) }];
    writeFileSync(path, zip(files));
    assert.match(execFileSync('unzip', ['-t', path], { encoding: 'utf8' }), /No errors detected/);
    execFileSync('unzip', ['-q', path, '-d', dir]);
    assert.equal(readFileSync(join(dir, 'index.html'), 'utf8'), 'héllo');
    assert.deepEqual(readFileSync(join(dir, 'images/a.png')), Buffer.from(PNG, 'base64'));
  } finally {
    rmSync(dir, { recursive: true });
  }
});
