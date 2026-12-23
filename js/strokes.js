// Turning pen movement into clean, filled SVG shapes. No DOM access here.
//
// A stroke is { id, c, p }:
//   id  unique string
//   c   '#rrggbb', or null to use the site's ink color
//   p   flat list of [x, y, radius, x, y, radius, ...] in pad units
//
// Pad units: one ruled line is LINE_H units tall, whatever the screen size.

export const LINE_H = 100;
export const BASELINE = 72; // distance from the top of a ruled line to its baseline

const SIMPLIFY = 0.3; // how far a stored point may stray from the real one
const OUTLINE_SIMPLIFY = 0.12;
const CORNER = (75 * Math.PI) / 180; // sharper turns than this stay corners

export function newId() {
  return Math.random().toString(36).slice(2, 10).padEnd(8, '0');
}

/** Build a stroke from raw input samples: [{ x, y, r }]. */
export function makeStroke(samples, color = null, id = newId()) {
  const pts = simplify(soften(dedupe(samples)), SIMPLIFY);
  return { id, c: color, p: pts.flatMap((q) => [round(q.x, 1), round(q.y, 1), round(q.r, 2)]) };
}

export function strokePoints(stroke) {
  const out = [];
  for (let i = 0; i < stroke.p.length; i += 3) {
    out.push({ x: stroke.p[i], y: stroke.p[i + 1], r: stroke.p[i + 2] });
  }
  return out;
}

/** Ink bounds, including the thickness of the line. */
export function strokeBounds(stroke) {
  const b = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (const { x, y, r } of strokePoints(stroke)) {
    b.x0 = Math.min(b.x0, x - r);
    b.y0 = Math.min(b.y0, y - r);
    b.x1 = Math.max(b.x1, x + r);
    b.y1 = Math.max(b.y1, y + r);
  }
  return b;
}

export function unionBounds(list) {
  return list.reduce(
    (a, b) => ({
      x0: Math.min(a.x0, b.x0),
      y0: Math.min(a.y0, b.y0),
      x1: Math.max(a.x1, b.x1),
      y1: Math.max(a.y1, b.y1),
    }),
    { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity },
  );
}

/** Average height of the ink, weighted by length, so a thin tail counts for little. */
export function inkCenterY(stroke) {
  const pts = strokePoints(stroke);
  let sum = 0;
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    const d = dist(pts[i - 1], pts[i]);
    sum += (d * (pts[i - 1].y + pts[i].y)) / 2;
    total += d;
  }
  return total ? sum / total : pts[0].y;
}

/** Is (x, y) within `reach` units of the ink? */
export function hitsStroke(stroke, x, y, reach) {
  const pts = strokePoints(stroke);
  const at = { x, y, r: 0 };
  if (pts.length === 1) return dist(pts[0], at) <= pts[0].r + reach;
  for (let i = 1; i < pts.length; i++) {
    const a = { ...pts[i - 1], r: 0 };
    const b = { ...pts[i], r: 0 };
    if (segmentDistance(at, a, b) <= Math.max(pts[i - 1].r, pts[i].r) + reach) return true;
  }
  return false;
}

/** SVG path data for the filled shape of a stroke. Fill with the nonzero rule. */
export function strokePath(stroke) {
  // Each run between sharp corners gets its own round-ended shape. They all wind
  // the same way, so overlaps merge instead of cutting holes.
  return splitAtCorners(strokePoints(stroke))
    .map((run) => pathData(simplify(outline(curve(run)), OUTLINE_SIMPLIFY)))
    .join('');
}

// ---------- internals ----------

function dist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function round(n, places) {
  const k = 10 ** places;
  return Math.round(n * k) / k;
}

function dedupe(samples) {
  return samples.filter((q, i) => i === 0 || dist(q, samples[i - 1]) > 0.05);
}

// Takes hand and sensor jitter out of closely spaced samples. Widely spaced ones
// are left alone, since averaging those would flatten real corners.
function soften(pts) {
  return pts.map((q, i) => {
    const a = pts[i - 1];
    const b = pts[i + 1];
    if (!a || !b || dist(a, q) > 4 || dist(q, b) > 4) return q;
    return {
      x: (a.x + 2 * q.x + b.x) / 4,
      y: (a.y + 2 * q.y + b.y) / 4,
      r: (a.r + 2 * q.r + b.r) / 4,
    };
  });
}

function segmentDistance(p, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dr = b.r - a.r;
  const len2 = dx * dx + dy * dy + dr * dr;
  let t = len2 ? ((p.x - a.x) * dx + (p.y - a.y) * dy + (p.r - a.r) * dr) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy, p.r - a.r - t * dr);
}

// Ramer-Douglas-Peucker. Radius counts as a third dimension so pressure survives.
function simplify(pts, tolerance) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const todo = [[0, pts.length - 1]];
  while (todo.length) {
    const [from, to] = todo.pop();
    let worst = tolerance;
    let at = -1;
    for (let i = from + 1; i < to; i++) {
      const d = segmentDistance(pts[i], pts[from], pts[to]);
      if (d > worst) {
        worst = d;
        at = i;
      }
    }
    if (at > 0) {
      keep[at] = 1;
      todo.push([from, at], [at, to]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

function splitAtCorners(pts) {
  const runs = [];
  let start = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const a = Math.atan2(pts[i].y - pts[i - 1].y, pts[i].x - pts[i - 1].x);
    const b = Math.atan2(pts[i + 1].y - pts[i].y, pts[i + 1].x - pts[i].x);
    let turn = Math.abs(b - a);
    if (turn > Math.PI) turn = 2 * Math.PI - turn;
    if (turn > CORNER) {
      runs.push(pts.slice(start, i + 1));
      start = i;
    }
  }
  runs.push(pts.slice(start));
  return runs;
}

// Smooth curve through every point (centripetal Catmull-Rom, which never loops back).
function curve(pts) {
  if (pts.length < 3) return pts;
  const out = [pts[0]];
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] ?? pts[i];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[i + 2] ?? p2;
    const [d1, d2, d3] = [dist(p0, p1), dist(p1, p2), dist(p2, p3)];
    const c1 = handle(p0, p1, p2, d1, d2);
    const c2 = handle(p3, p2, p1, d3, d2);
    const steps = Math.max(1, Math.ceil(d2 / 2.5));
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      const u = 1 - t;
      const mix = (k) =>
        u * u * u * p1[k] + 3 * u * u * t * c1[k] + 3 * u * t * t * c2[k] + t * t * t * p2[k];
      out.push({ x: mix('x'), y: mix('y'), r: p1.r + (p2.r - p1.r) * t });
    }
  }
  return out;
}

function handle(before, at, after, dBefore, dAfter) {
  if (!dBefore || !dAfter) return at;
  const s1 = Math.sqrt(dBefore);
  const s2 = Math.sqrt(dAfter);
  const mix = (k) =>
    (dBefore * after[k] - dAfter * before[k] + (2 * dBefore + 3 * s1 * s2 + dAfter) * at[k]) /
    (3 * s1 * (s1 + s2));
  return { x: mix('x'), y: mix('y') };
}

function arc(center, from, sweep) {
  const steps = 8;
  return Array.from({ length: steps + 1 }, (_, i) => {
    const a = from + (sweep * i) / steps;
    return { x: center.x + Math.cos(a) * center.r, y: center.y + Math.sin(a) * center.r, r: 0 };
  });
}

function outline(pts) {
  const HALF = Math.PI / 2;
  if (pts.length === 1) {
    return [...arc(pts[0], 0, -Math.PI), ...arc(pts[0], -Math.PI, -Math.PI)];
  }
  const angles = pts.map((_, i) => {
    const a = pts[Math.max(0, i - 1)];
    const b = pts[Math.min(pts.length - 1, i + 1)];
    return Math.atan2(b.y - a.y, b.x - a.x);
  });
  const side = (i, turn) => ({
    x: pts[i].x + Math.cos(angles[i] + turn) * pts[i].r,
    y: pts[i].y + Math.sin(angles[i] + turn) * pts[i].r,
    r: 0,
  });
  const last = pts.length - 1;
  const left = pts.map((_, i) => side(i, HALF));
  const right = pts.map((_, i) => side(i, -HALF)).reverse();
  return [
    ...left,
    ...arc(pts[last], angles[last] + HALF, -Math.PI),
    ...right,
    ...arc(pts[0], angles[0] - HALF, -Math.PI),
  ];
}

// Relative coordinates keep exported pages small. Rounding is measured from the
// rounded position, so errors don't build up along the path.
function pathData(pts) {
  let x = Math.round(pts[0].x * 10);
  let y = Math.round(pts[0].y * 10);
  let d = `M${x / 10} ${y / 10}l`;
  let first = true;
  for (const q of pts.slice(1)) {
    const nx = Math.round(q.x * 10);
    const ny = Math.round(q.y * 10);
    if (nx === x && ny === y) continue;
    d += `${first ? '' : ' '}${(nx - x) / 10} ${(ny - y) / 10}`;
    first = false;
    x = nx;
    y = ny;
  }
  return first ? '' : `${d}z`;
}
