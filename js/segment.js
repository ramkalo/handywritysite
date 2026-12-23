// Finding the words in handwritten strokes. No DOM access here.
//
// Hand corrections are pairs of stroke ids, so they keep working as strokes are
// added or erased around them:
//   joins   [a, b]  everything between strokes a and b is one word
//   splits  [a, b]  a word ends somewhere between strokes a and b

import { LINE_H, inkCenterY, strokeBounds, unionBounds } from './strokes.js';

export const DEFAULT_GAP = 24; // a wider space than this starts a new word

const UNSURE = 22; // strokes this close to a line boundary are placed by their neighbors

/**
 * @returns {{ line: number, ids: string[], x0: number, x1: number, y0: number, y1: number }[]}
 *   words in reading order
 */
export function findWords(strokes, { gap = DEFAULT_GAP, joins = [], splits = [] } = {}) {
  const items = measure(strokes);
  const byId = new Map(items.map((m) => [m.id, m]));
  const words = [];
  for (const [line, members] of groupByLine(items)) {
    const onLine = (pair) => pair.every((id) => byId.get(id)?.line === line);
    const cuts = splits
      .filter(onLine)
      .map((pair) => cutBetween(pair, byId))
      .sort((a, b) => a - b);
    const spans = joins.filter(onLine).map((pair) => pair.map((id) => byId.get(id).cx).sort((a, b) => a - b));
    for (const chunk of partition(members, cuts)) {
      for (const group of cluster(chunk, gap, spans)) {
        words.push({ line, ids: group.map((m) => m.id), ...unionBounds(group) });
      }
    }
  }
  return words;
}

/** Group words into paragraphs. A blank ruled line starts a new one. */
export function groupParagraphs(words) {
  const paragraphs = [];
  let lastLine = null;
  for (const word of words) {
    if (lastLine === null || word.line > lastLine + 1) paragraphs.push([]);
    const lines = paragraphs.at(-1);
    if (word.line !== lastLine || !lines.length) lines.push([]);
    lines.at(-1).push(word);
    lastLine = word.line;
  }
  return paragraphs; // paragraphs -> written lines -> words
}

/** Join two words on the same line, and anything between them. Null if not possible. */
export function joinWords(strokes, { joins = [], splits = [] }, wordA, wordB) {
  if (wordA.line !== wordB.line || wordA.ids[0] === wordB.ids[0]) return null;
  const byId = new Map(measure(strokes).map((m) => [m.id, m]));
  const all = [...wordA.ids, ...wordB.ids].map((id) => byId.get(id)).sort((a, b) => a.cx - b.cx);
  const first = all[0];
  const last = all.at(-1);
  const inside = (pair) =>
    pair.every((id) => byId.get(id)?.line === wordA.line) &&
    cutBetween(pair, byId) > first.cx &&
    cutBetween(pair, byId) < last.cx;
  return {
    joins: [...joins, [first.id, last.id]],
    splits: splits.filter((pair) => !inside(pair)),
  };
}

/** Split a word at x. Null if the word is a single stroke, which can't be cut. */
export function splitWord(strokes, { joins = [], splits = [] }, word, x) {
  const byId = new Map(measure(strokes).map((m) => [m.id, m]));
  const members = word.ids.map((id) => byId.get(id)).sort((a, b) => a.cx - b.cx);
  if (members.length < 2) return null;
  let at = members.findIndex((m) => m.cx > x);
  if (at === -1) at = members.length - 1;
  at = Math.max(1, at);
  const left = members[at - 1];
  const right = members[at];
  const cut = (left.cx + right.cx) / 2;
  // A join that spans the cut becomes two shorter ones, so its other half stays joined.
  const nextJoins = joins.flatMap((pair) => {
    const ends = pair.map((id) => byId.get(id));
    if (ends.some((m) => m?.line !== word.line)) return [pair];
    const [a, b] = ends.sort((p, q) => p.cx - q.cx);
    if (!(a.cx < cut && b.cx > cut)) return [pair];
    return [
      [a.id, left.id],
      [right.id, b.id],
    ].filter(([p, q]) => p !== q);
  });
  return { joins: nextJoins, splits: [...splits, [left.id, right.id]] };
}

// ---------- internals ----------

function measure(strokes) {
  const items = strokes.map((s) => {
    const b = strokeBounds(s);
    return { id: s.id, ...b, cx: (b.x0 + b.x1) / 2, cy: inkCenterY(s) };
  });
  const lineOf = (y) => Math.max(0, Math.floor(y / LINE_H));
  const sure = [];
  const unsure = [];
  for (const m of items) {
    m.line = lineOf(m.cy);
    const boundary = Math.round(m.cy / LINE_H);
    if (boundary > 0 && Math.abs(m.cy - boundary * LINE_H) < UNSURE) {
      unsure.push({ m, boundary });
    } else {
      sure.push(m);
    }
  }
  // Loose handwriting drifts over the rules. Near a boundary, go with whichever
  // line has the closest neighboring ink.
  for (const { m, boundary } of unsure) {
    const nearest = (line) =>
      Math.min(Infinity, ...sure.filter((o) => o.line === line).map((o) => boxDistance(m, o)));
    const above = nearest(boundary - 1);
    const below = nearest(boundary);
    if (above < below) m.line = boundary - 1;
    if (below < above) m.line = boundary;
  }
  return items;
}

function boxDistance(a, b) {
  const dx = Math.max(0, a.x0 - b.x1, b.x0 - a.x1);
  const dy = Math.max(0, a.y0 - b.y1, b.y0 - a.y1);
  // The middle-height difference breaks ties when a stroke touches both lines.
  return Math.hypot(dx, dy) + Math.abs(a.cy - b.cy) / 100;
}

function groupByLine(items) {
  const lines = new Map();
  for (const m of items) {
    if (!lines.has(m.line)) lines.set(m.line, []);
    lines.get(m.line).push(m);
  }
  return [...lines].sort((a, b) => a[0] - b[0]);
}

function cutBetween([a, b], byId) {
  return (byId.get(a).cx + byId.get(b).cx) / 2;
}

function partition(members, cuts) {
  const chunks = Array.from({ length: cuts.length + 1 }, () => []);
  for (const m of members) chunks[cuts.filter((c) => c < m.cx).length].push(m);
  return chunks.filter((c) => c.length);
}

function cluster(members, gap, spans) {
  const sorted = [...members].sort((a, b) => a.x0 - b.x0);
  const groups = [[sorted[0]]];
  let right = sorted[0].x1;
  for (const m of sorted.slice(1)) {
    const middle = (right + m.x0) / 2;
    const joined = spans.some(([from, to]) => from < middle && middle < to);
    if (m.x0 - right > gap && !joined) groups.push([]);
    groups.at(-1).push(m);
    right = Math.max(right, m.x1);
  }
  return groups;
}
