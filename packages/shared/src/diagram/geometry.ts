export interface DiagramPoint {
  readonly x: number;
  readonly y: number;
}

export interface DiagramRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface DiagramCubic {
  readonly from: DiagramPoint;
  readonly c1: DiagramPoint;
  readonly c2: DiagramPoint;
  readonly to: DiagramPoint;
}

/** Tangent-continuous cubics from the source box's border to the target's. Never empty. */
export type DiagramPath = readonly [DiagramCubic, ...DiagramCubic[]];

/** Corner radius of orthogonal edges, shrunk where a run is too short for it. */
export const DIAGRAM_CORNER = 10;
/** Control-point distance, as a share of the radius, of the cubic closest to a quarter circle. */
const KAPPA = 0.5523;
const EPSILON = 1e-3;

export function rectCenter(rect: DiagramRect): DiagramPoint {
  return { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 };
}

export function rectContains(rect: DiagramRect, point: DiagramPoint): boolean {
  return (
    point.x >= rect.x &&
    point.x <= rect.x + rect.w &&
    point.y >= rect.y &&
    point.y <= rect.y + rect.h
  );
}

/** Strict overlap: touching edges don't count. */
export function rectsIntersect(a: DiagramRect, b: DiagramRect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

export function rectUnion(a: DiagramRect, b: DiagramRect): DiagramRect {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    w: Math.max(a.x + a.w, b.x + b.w) - x,
    h: Math.max(a.y + a.h, b.y + b.h) - y,
  };
}

export function rectInflate(rect: DiagramRect, by: number): DiagramRect {
  return { x: rect.x - by, y: rect.y - by, w: rect.w + 2 * by, h: rect.h + 2 * by };
}

/** The box covering every rect, or `undefined` for none. */
export function rectsBounds(rects: Iterable<DiagramRect>): DiagramRect | undefined {
  let bounds: DiagramRect | undefined;
  for (const rect of rects) bounds = bounds === undefined ? rect : rectUnion(bounds, rect);
  return bounds;
}

/** A `w` × `h` box centered on `center`. */
export function rectAround(center: DiagramPoint, w: number, h: number): DiagramRect {
  return { x: center.x - w / 2, y: center.y - h / 2, w, h };
}

export function moveAlong(point: DiagramPoint, direction: DiagramPoint, by: number): DiagramPoint {
  return { x: point.x + direction.x * by, y: point.y + direction.y * by };
}

function cubicAt(cubic: DiagramCubic, t: number): DiagramPoint {
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const c = 3 * u * t * t;
  const d = t * t * t;
  return {
    x: a * cubic.from.x + b * cubic.c1.x + c * cubic.c2.x + d * cubic.to.x,
    y: a * cubic.from.y + b * cubic.c1.y + c * cubic.c2.y + d * cubic.to.y,
  };
}

/** Both control points on the line from `from` to `to`, which are apart. */
export function isStraight(cubic: DiagramCubic): boolean {
  const dx = cubic.to.x - cubic.from.x;
  const dy = cubic.to.y - cubic.from.y;
  const length = Math.hypot(dx, dy);
  return (
    length > EPSILON &&
    [cubic.c1, cubic.c2].every(
      (c) => Math.abs((c.x - cubic.from.x) * dy - (c.y - cubic.from.y) * dx) / length < 1e-2,
    )
  );
}

export function pathStart(path: DiagramPath): DiagramPoint {
  return path[0].from;
}

export function pathEnd(path: DiagramPath): DiagramPoint {
  return (path.at(-1) ?? path[0]).to;
}

export function reversePath(path: DiagramPath): DiagramPath {
  const flip = (cubic: DiagramCubic): DiagramCubic => ({
    from: cubic.to,
    c1: cubic.c2,
    c2: cubic.c1,
    to: cubic.from,
  });
  const [first, ...rest] = path;
  const last = rest.pop();
  return last === undefined
    ? [flip(first)]
    : [flip(last), ...rest.reverse().map(flip), flip(first)];
}

/** Points along the path, `perCubic` pieces for each cubic, the start included. */
export function samplePath(path: DiagramPath, perCubic: number): ReadonlyArray<DiagramPoint> {
  const points = [pathStart(path)];
  for (const cubic of path) {
    for (let piece = 1; piece <= perCubic; piece += 1)
      points.push(cubicAt(cubic, piece / perCubic));
  }
  return points;
}

/**
 * Where a label with no measured spot sits: the middle of the longest straight run, so never on a
 * corner; on a tie, a run along the first one's axis wins.
 */
export function pathLabelPoint(path: DiagramPath): DiagramPoint {
  const horizontal = (cubic: DiagramCubic) =>
    Math.abs(cubic.to.x - cubic.from.x) >= Math.abs(cubic.to.y - cubic.from.y);
  const main = horizontal(path[0]);
  let best: { length: number; along: boolean; cubic: DiagramCubic } | undefined;
  for (const cubic of path) {
    if (!isStraight(cubic)) continue;
    const length = Math.hypot(cubic.to.x - cubic.from.x, cubic.to.y - cubic.from.y);
    const along = horizontal(cubic) === main;
    if (
      best === undefined ||
      length > best.length + 0.5 ||
      (length > best.length - 0.5 && along && !best.along)
    ) {
      best = { length, along, cubic };
    }
  }
  return cubicAt(best?.cubic ?? path[Math.floor(path.length / 2)] ?? path[0], 0.5);
}

function segmentDistance(p: DiagramPoint, a: DiagramPoint, b: DiagramPoint): number {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const squared = vx * vx + vy * vy;
  const t =
    squared === 0 ? 0 : Math.min(1, Math.max(0, ((p.x - a.x) * vx + (p.y - a.y) * vy) / squared));
  return Math.hypot(p.x - a.x - t * vx, p.y - a.y - t * vy);
}

export function pathDistance(path: DiagramPath, point: DiagramPoint): number {
  let best = Number.POSITIVE_INFINITY;
  let previous: DiagramPoint | undefined;
  for (const next of samplePath(path, 24)) {
    if (previous !== undefined) best = Math.min(best, segmentDistance(point, previous, next));
    previous = next;
  }
  return best;
}

/** Unit vector of travel at the path's end, for the arrowhead. */
export function pathEndDirection(path: DiagramPath): DiagramPoint {
  const to = pathEnd(path);
  // The tangent is `to - c2`; earlier points stand in when control points sit on the end.
  for (const cubic of [...path].reverse()) {
    for (const from of [cubic.c2, cubic.c1, cubic.from]) {
      const length = Math.hypot(to.x - from.x, to.y - from.y);
      if (length > EPSILON) return { x: (to.x - from.x) / length, y: (to.y - from.y) / length };
    }
  }
  return { x: 1, y: 0 };
}

const ARROW_LENGTH = 8;
const ARROW_HALF = 4.5;

/** The open arrow head at the end of `path`, as SVG path data. */
export function pathArrow(path: DiagramPath): string {
  const tip = pathEnd(path);
  const { x, y } = pathEndDirection(path);
  const back = { x: tip.x - x * ARROW_LENGTH, y: tip.y - y * ARROW_LENGTH };
  return `M${back.x - y * ARROW_HALF} ${back.y + x * ARROW_HALF}L${tip.x} ${tip.y}L${back.x + y * ARROW_HALF} ${back.y - x * ARROW_HALF}`;
}

/** The box around all control points, which contains the curve. */
export function pathBounds(path: DiagramPath): DiagramRect {
  const points = path.flatMap((cubic) => [cubic.from, cubic.c1, cubic.c2, cubic.to]);
  const start = pathStart(path);
  return (
    rectsBounds(points.map((point) => ({ x: point.x, y: point.y, w: 0, h: 0 }))) ?? {
      x: start.x,
      y: start.y,
      w: 0,
      h: 0,
    }
  );
}

function straightRun(a: DiagramPoint, b: DiagramPoint): DiagramCubic {
  const third = (k: number) => ({
    x: a.x + ((b.x - a.x) * k) / 3,
    y: a.y + ((b.y - a.y) * k) / 3,
  });
  return { from: a, c1: third(1), c2: third(2), to: b };
}

/**
 * A path along an orthogonal polyline: a straight run per leg and a quarter circle at every bend,
 * shrunk to half its shorter leg. `k` bends always give `2k + 1` cubics, a leg its corners use up
 * staying as a zero-length run, so two versions of an edge can be tweened piece by piece.
 */
export function orthogonalPath(points: ReadonlyArray<DiagramPoint>): DiagramPath {
  const legs: DiagramPoint[] = [];
  for (const point of points) {
    const b = legs.at(-1);
    if (b !== undefined && Math.abs(b.x - point.x) < EPSILON && Math.abs(b.y - point.y) < EPSILON) {
      continue;
    }
    const a = legs.at(-2);
    if (a !== undefined && b !== undefined) {
      const level = (i: number, j: number, k: number) =>
        Math.abs(i - j) < EPSILON && Math.abs(j - k) < EPSILON;
      const onward = (i: number, j: number, k: number) => (j - i) * (k - j) > 0;
      if (
        (level(a.x, b.x, point.x) && onward(a.y, b.y, point.y)) ||
        (level(a.y, b.y, point.y) && onward(a.x, b.x, point.x))
      ) {
        legs.pop();
      }
    }
    legs.push(point);
  }
  const first = legs[0] ?? { x: 0, y: 0 };
  const last = legs.at(-1) ?? first;
  const heading = (a: DiagramPoint, b: DiagramPoint) => {
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    return { direction: { x: (b.x - a.x) / length, y: (b.y - a.y) / length }, length };
  };
  const cubics: DiagramCubic[] = [];
  let from = first;
  for (let index = 1; index < legs.length - 1; index += 1) {
    const before = legs[index - 1];
    const corner = legs[index];
    const after = legs[index + 1];
    if (before === undefined || corner === undefined || after === undefined) continue;
    const into = heading(before, corner);
    const out = heading(corner, after);
    const radius = Math.min(DIAGRAM_CORNER, into.length / 2, out.length / 2);
    // A leg both corners use up must be exactly zero long, not a rounding sliver.
    const reached = moveAlong(corner, into.direction, -radius);
    const enter =
      Math.abs(reached.x - from.x) >= EPSILON || Math.abs(reached.y - from.y) >= EPSILON
        ? reached
        : from;
    const leave = moveAlong(corner, out.direction, radius);
    cubics.push(straightRun(from, enter), {
      from: enter,
      c1: moveAlong(enter, into.direction, KAPPA * radius),
      c2: moveAlong(leave, out.direction, -KAPPA * radius),
      to: leave,
    });
    from = leave;
  }
  const end = straightRun(from, last);
  const [head, ...rest] = cubics;
  return head === undefined ? [end] : [head, ...rest, end];
}

/** The path as an SVG `d` attribute. */
export function pathToSvg(path: DiagramPath): string {
  const at = (point: DiagramPoint) =>
    `${Math.round(point.x * 100) / 100} ${Math.round(point.y * 100) / 100}`;
  return [
    `M${at(pathStart(path))}`,
    ...path.map((cubic) =>
      isStraight(cubic) ? `L${at(cubic.to)}` : `C${at(cubic.c1)} ${at(cubic.c2)} ${at(cubic.to)}`,
    ),
  ].join("");
}
