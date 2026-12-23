import test from 'node:test';
import assert from 'node:assert/strict';
import { makeStroke, strokeBounds, strokePath, strokePoints } from '../js/strokes.js';
import { findWords, groupParagraphs, joinWords, splitWord } from '../js/segment.js';
import { renderBox } from '../js/render.js';

const draw = (id, ...pts) => makeStroke(pts.map(([x, y]) => ({ x, y, r: 2 })), null, id);
// A letter-sized zigzag sitting on the baseline of a ruled line.
const letter = (id, x, line = 0) => {
  const y = line * 100;
  return draw(id, [x, y + 40], [x + 8, y + 72], [x + 16, y + 40], [x + 20, y + 72]);
};
const ids = (words) => words.map((w) => [...w.ids].sort().join(''));

// Nonzero winding number of a path at a point: 0 means unpainted.
function winding(d, px, py) {
  let total = 0;
  for (const sub of d.split('M').filter(Boolean)) {
    const nums = sub.match(/-?[\d.]+/g).map(Number);
    let [x, y] = nums;
    const pts = [[x, y]];
    for (let i = 2; i < nums.length; i += 2) pts.push([(x += nums[i]), (y += nums[i + 1])]);
    pts.forEach(([ax, ay], i) => {
      const [bx, by] = pts[(i + 1) % pts.length];
      const side = (bx - ax) * (py - ay) - (px - ax) * (by - ay);
      if (ay <= py && by > py && side > 0) total++;
      if (ay > py && by <= py && side < 0) total--;
    });
  }
  return total;
}

test('a straight stroke is simplified to its ends', () => {
  const s = makeStroke(Array.from({ length: 50 }, (_, i) => ({ x: i, y: 10, r: 2 })));
  assert.equal(strokePoints(s).length, 2);
});

test('pressure changes survive simplifying', () => {
  const s = makeStroke(Array.from({ length: 51 }, (_, i) => ({ x: i, y: 10, r: i < 25 ? 1 : 4 })));
  const radii = strokePoints(s).map((p) => p.r);
  assert.equal(Math.min(...radii), 1);
  assert.equal(Math.max(...radii), 4);
});

test('a tap makes a visible dot', () => {
  const d = strokePath(draw('a', [10, 10]));
  assert.notEqual(winding(d, 10, 10), 0);
  assert.equal(winding(d, 14, 10), 0);
});

test('strokes are solid along their length, including corners and tight curls', () => {
  const curl = Array.from({ length: 80 }, (_, i) => [
    50 + i * 0.6 + 12 * Math.cos(i / 4),
    50 + 12 * Math.sin(i / 4),
  ]);
  for (const pts of [[[0, 0], [40, 0], [3, 6], [40, 40]], curl]) {
    const s = draw('a', ...pts);
    const d = strokePath(s);
    for (const p of strokePoints(s)) assert.notEqual(winding(d, p.x, p.y), 0, `hole at ${p.x},${p.y}`);
  }
});

test('the inside of a drawn circle stays open', () => {
  const pts = Array.from({ length: 64 }, (_, i) => [
    50 + 20 * Math.cos(i / 10),
    50 + 20 * Math.sin(i / 10),
  ]);
  assert.equal(winding(strokePath(draw('o', ...pts)), 50, 50), 0);
});

test('letters group into words at wide gaps', () => {
  const s = [letter('a', 0), letter('b', 30), letter('c', 90), letter('d', 118)];
  assert.deepEqual(ids(findWords(s)), ['ab', 'cd']);
});

test('the spacing setting changes what counts as a gap', () => {
  const s = [letter('a', 0), letter('b', 36)];
  assert.deepEqual(ids(findWords(s)), ['ab']);
  assert.deepEqual(ids(findWords(s, { gap: 8 })), ['a', 'b']);
});

test('dots and crossbars stay with their word, even when added last', () => {
  const s = [letter('a', 0), letter('b', 80), draw('i', [10, 22]), draw('t', [76, 48], [104, 48])];
  assert.deepEqual(ids(findWords(s)), ['ai', 'bt']);
});

test('tails and drifting letters stay on their own line', () => {
  const tail = draw('g', [30, 45], [48, 45], [48, 120], [30, 122]);
  const drifting = draw('p', [60, 78], [60, 130], [60, 80], [76, 88], [62, 100]);
  const s = [letter('a', 0), tail, drifting, letter('z', 300, 1)];
  assert.deepEqual(ids(findWords(s)), ['agp', 'z']);
});

test('a blank ruled line starts a new paragraph', () => {
  const s = [letter('a', 0, 0), letter('b', 0, 1), letter('c', 0, 3)];
  const paragraphs = groupParagraphs(findWords(s));
  assert.deepEqual(paragraphs.map((p) => p.length), [2, 1]);
});

test('a join holds after more is written in the gap', () => {
  const s = [letter('a', 0), letter('b', 100), letter('c', 200)];
  const [a, b] = findWords(s);
  const fix = joinWords(s, {}, a, b);
  assert.deepEqual(ids(findWords(s, fix)), ['ab', 'c']);
  assert.deepEqual(ids(findWords([...s, letter('n', 50)], fix)), ['abn', 'c']);
});

test('words on different lines cannot be joined', () => {
  const s = [letter('a', 0, 0), letter('b', 0, 1)];
  assert.equal(joinWords(s, {}, ...findWords(s)), null);
});

test('a split works on touching strokes and holds after later edits', () => {
  const s = [letter('a', 0), letter('b', 18), letter('c', 36)];
  const [word] = findWords(s);
  const fix = splitWord(s, {}, word, 20);
  assert.deepEqual(ids(findWords(s, fix)), ['a', 'bc']);
  assert.deepEqual(ids(findWords([...s, letter('d', 55)], fix)), ['a', 'bcd']);
});

test('a single stroke cannot be split', () => {
  const s = [letter('a', 0)];
  assert.equal(splitWord(s, {}, findWords(s)[0], 10), null);
});

test('splitting a joined word leaves its other part joined, and joining undoes a split', () => {
  const s = [letter('a', 0), letter('b', 100), letter('c', 200)];
  let words = findWords(s);
  let fix = joinWords(s, {}, words[0], words[2]);
  words = findWords(s, fix);
  assert.deepEqual(ids(words), ['abc']);
  fix = splitWord(s, fix, words[0], 60);
  words = findWords(s, fix);
  assert.deepEqual(ids(words), ['a', 'bc']);
  fix = joinWords(s, fix, words[0], words[1]);
  assert.deepEqual(ids(findWords(s, fix)), ['abc']);
});

test('corrections survive erasing a stroke they mention', () => {
  const s = [letter('b', 100), letter('c', 200)];
  assert.deepEqual(ids(findWords(s, { joins: [['gone', 'b']], splits: [['b', 'gone']] })), ['b', 'c']);
});

test('each paragraph word becomes its own one-line-tall SVG', () => {
  const box = { type: 'paragraph', text: 'hi you', strokes: [letter('a', 0), letter('b', 100), letter('c', 0, 1)] };
  const html = renderBox(box);
  const views = [...html.matchAll(/viewBox="([^"]+)"/g)].map((m) => m[1].split(' ').map(Number));
  assert.equal(views.length, 3);
  assert.ok(views.every((v) => v[3] === 100));
  assert.equal(html.match(/hw-row/g).length, 1);
  assert.equal(renderBox({ ...box, keepBreaks: true }).match(/hw-row/g).length, 2);
});

test('line and button boxes are one drawing, cropped to the ink', () => {
  const strokes = [letter('a', 50), letter('b', 200)];
  const b = strokeBounds(strokes[0]);
  for (const type of ['line', 'button']) {
    const html = renderBox({ type, text: '', strokes });
    assert.equal(html.match(/<svg/g).length, 1);
    assert.ok(html.includes(`viewBox="${b.x0} ${b.y0} `));
  }
});

test('typed text is escaped and bad colors are ignored', () => {
  const s = { ...letter('a', 0), c: '"><script>' };
  const html = renderBox({ type: 'button', text: '<img onerror=x>', strokes: [s] });
  assert.ok(!html.includes('<img') && !html.includes('<script'));
});

test('an empty box renders nothing', () => {
  assert.equal(renderBox({ type: 'paragraph', text: 'x', strokes: [] }), '');
});
