// A top view in a 600 x 540 view box. Both hemispheres share the same outline and folds.
type Point = { readonly x: number; readonly y: number };

function curve(points: readonly [number, number][]) {
  const vertices: Point[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    if (!a || !b) continue;
    const before = points[i - 1] ?? a;
    const after = points[i + 2] ?? b;
    const steps = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 4);
    for (let step = 0; step < steps; step++) {
      const t = step / steps;
      const u = 1 - t;
      const coordinate = (axis: 0 | 1) =>
        a[axis] * u * u * (1 + 2 * t) +
        b[axis] * t * t * (1 + 2 * u) +
        ((b[axis] - before[axis]) * u * u * t) / 2 -
        ((after[axis] - a[axis]) * u * t * t) / 2;
      vertices.push({ x: coordinate(0), y: coordinate(1) });
    }
  }
  const end = points.at(-1);
  if (end) vertices.push({ x: end[0], y: end[1] });
  return vertices;
}

const outline = curve([
  [288, 61],
  [280, 34],
  [251, 19],
  [218, 22],
  [196, 31],
  [164, 33],
  [132, 52],
  [119, 70],
  [87, 84],
  [65, 115],
  [62, 137],
  [39, 164],
  [33, 194],
  [37, 214],
  [20, 247],
  [21, 282],
  [32, 303],
  [25, 333],
  [34, 366],
  [51, 388],
  [58, 419],
  [84, 447],
  [109, 458],
  [127, 485],
  [155, 500],
  [184, 502],
  [216, 521],
  [252, 520],
  [275, 506],
  [290, 481],
  [289, 448],
  [294, 414],
  [287, 381],
  [293, 351],
  [287, 313],
  [294, 279],
  [288, 246],
  [294, 211],
  [289, 178],
  [293, 139],
  [287, 108],
  [290, 85],
  [288, 61],
]);
const folds = [
  curve([
    [119, 70],
    [152, 66],
    [175, 80],
    [207, 78],
    [229, 63],
    [249, 65],
  ]),
  curve([
    [195, 32],
    [185, 49],
    [190, 65],
    [207, 78],
    [209, 105],
    [230, 121],
    [261, 113],
    [287, 126],
  ]),
  curve([
    [62, 137],
    [95, 131],
    [125, 111],
    [151, 111],
    [167, 129],
    [162, 151],
  ]),
  curve([
    [95, 131],
    [100, 161],
    [119, 182],
    [150, 182],
    [182, 168],
    [205, 141],
    [229, 139],
  ]),
  curve([
    [290, 177],
    [263, 159],
    [232, 174],
    [217, 203],
    [187, 217],
    [164, 209],
  ]),
  curve([
    [37, 214],
    [68, 205],
    [97, 213],
    [119, 240],
    [150, 246],
    [173, 266],
    [197, 271],
    [219, 257],
  ]),
  curve([
    [68, 205],
    [76, 180],
    [100, 161],
  ]),
  curve([
    [290, 246],
    [264, 231],
    [245, 209],
    [217, 203],
  ]),
  curve([
    [32, 303],
    [56, 283],
    [82, 284],
    [108, 299],
    [142, 295],
    [173, 266],
  ]),
  curve([
    [82, 284],
    [80, 260],
    [64, 246],
  ]),
  curve([
    [289, 313],
    [257, 295],
    [231, 300],
    [209, 324],
    [176, 331],
    [153, 322],
  ]),
  curve([
    [51, 388],
    [74, 358],
    [101, 350],
    [124, 326],
    [142, 295],
  ]),
  curve([
    [101, 350],
    [121, 381],
    [159, 395],
    [190, 385],
    [206, 357],
    [235, 351],
    [253, 364],
  ]),
  curve([
    [290, 386],
    [255, 400],
    [236, 423],
    [207, 427],
    [190, 413],
    [190, 385],
  ]),
  curve([
    [109, 458],
    [141, 451],
    [154, 432],
    [144, 415],
    [121, 410],
    [95, 395],
  ]),
  curve([
    [184, 502],
    [186, 473],
    [207, 450],
    [207, 427],
  ]),
  curve([
    [289, 448],
    [261, 448],
    [240, 469],
    [213, 480],
  ]),
];
const path = (line: readonly Point[]) =>
  "M" + line.map(({ x, y }) => `${x.toFixed(1)} ${y.toFixed(1)}`).join("L");
export const hemisphere = path(outline) + "Z";
export const brainFolds = folds.map(path).join("");

// Borders follow the folds. A region never changes sides or borrows another kind's space.
const front = curve([
  [0, 145],
  [62, 137],
  [95, 131],
  [125, 111],
  [151, 111],
  [180, 125],
  [209, 105],
  [230, 121],
  [261, 113],
  [300, 126],
]);
const middle = curve([
  [0, 222],
  [37, 214],
  [68, 205],
  [97, 213],
  [119, 240],
  [150, 246],
  [173, 266],
  [197, 271],
  [219, 257],
  [244, 239],
  [264, 231],
  [300, 250],
]);
const rear = curve([
  [0, 396],
  [51, 388],
  [74, 358],
  [101, 350],
  [121, 381],
  [159, 395],
  [190, 385],
  [207, 427],
  [236, 423],
  [255, 400],
  [300, 383],
]);
const upper = curve([
  [151, 111],
  [167, 129],
  [162, 151],
  [150, 182],
  [164, 209],
  [150, 246],
]);
const lower = curve([
  [150, 246],
  [154, 271],
  [142, 295],
  [124, 326],
  [101, 350],
]);
const split = (line: Point[], index: number) => {
  const at = line.findIndex((p) => p.x === index);
  return [line.slice(0, at + 1), line.slice(at).toReversed()] as const;
};
const [frontOuter, frontInner] = split(front, 151);
const [midOuter, midInner] = split(middle, 150);
const [rearOuter, rearInner] = split(rear, 101);
const zones = [
  { left: "decision", right: "preference", line: [{ x: 0, y: 0 }, ...front, { x: 300, y: 0 }] },
  {
    left: "config",
    right: "architecture",
    line: [...frontOuter, ...upper, ...midOuter.toReversed()],
  },
  { left: "bugfix", right: null, line: [...frontInner, ...upper, ...midInner.toReversed()] },
  { left: "manual", right: "passive", line: [...midOuter, ...lower, ...rearOuter.toReversed()] },
  {
    left: "session_summary",
    right: "learning",
    line: [...midInner, ...lower, ...rearInner.toReversed()],
  },
  { left: "pattern", right: "discovery", line: [{ x: 0, y: 540 }, ...rear, { x: 300, y: 540 }] },
];

const brainRegions = zones.flatMap(({ left, right, line }) => [
  { kind: left, right: false, d: path(line) + "Z" },
  { kind: right, right: true, d: path(line) + "Z" },
]);

function intersections(line: readonly Point[], y: number) {
  const crossings: number[] = [];
  for (const [i, a] of line.entries()) {
    const b = line[i + 1] ?? line[0];
    if (b && a.y > y !== b.y > y) {
      crossings.push(a.x + ((b.x - a.x) * (y - a.y)) / (b.y - a.y));
    }
  }
  return crossings.sort((a, b) => a - b);
}

function slots(line: readonly Point[], step: number) {
  const result: Point[] = [];
  const edges = [...outline, ...folds.flat(), ...line];
  for (let row = 0; row * step < 540; row++) {
    const y = row * step;
    const inside = intersections(outline, y);
    const bounds = intersections(line, y);
    if (!bounds.length) continue;
    const nearby = edges.filter((p) => Math.abs(p.y - y) < 7);
    for (let i = 0; i < bounds.length; i += 2) {
      const start = bounds[i],
        end = bounds[i + 1];
      if (start === undefined || end === undefined) continue;
      for (let x = start + step * (0.5 + (row % 2) * 0.5); x < end; x += step) {
        if (inside.filter((v) => v < x).length % 2 === 0) continue;
        const px = x + Math.sin(21 * x + y) * step * 0.15;
        const py = y + Math.cos(3 * y + x) * step * 0.15;
        if (nearby.some((p) => (p.x - px) ** 2 + (p.y - py) ** 2 < 22)) continue;
        result.push({ x: Math.round(px * 10) / 10, y: Math.round(py * 10) / 10 });
      }
    }
  }
  return result;
}

const pools = new Map<readonly Point[], Map<number, Point[]>>();

function regionPoints(line: readonly Point[], count: number) {
  const densities = pools.get(line) ?? new Map<number, Point[]>();
  pools.set(line, densities);
  let step = 2;
  for (;;) {
    const points = densities.get(step) ?? slots(line, step);
    densities.set(step, points);
    if (points.length >= count) return points;
    step /= 2;
  }
}
const fixed = new Map<string | null, { line: Point[]; right: boolean }>(
  zones.flatMap(({ left, right, line }) => [
    [left, { line, right: false }] as const,
    [right, { line, right: true }] as const,
  ]),
);

export function layoutMemoryGraph(graph: {
  readonly nodes: readonly { readonly id: string; readonly group: string }[];
  readonly edges: readonly { readonly source: string; readonly target: string }[];
  readonly threads: readonly { readonly source: string; readonly target: string }[];
}) {
  const positions = new Map<string, Point>();
  const radii = new Map<string, number>();
  const custom = new Map<string, { start: number; end: number }>();
  const grouped = new Map<string | null, (typeof graph.nodes)[number][]>();
  for (const node of graph.nodes) {
    const key = fixed.has(node.group) ? node.group : null;
    const nodes = grouped.get(key);
    if (nodes) nodes.push(node);
    else grouped.set(key, [node]);
  }
  const adjacent = new Map<string, string[]>();
  for (const { source, target } of [...graph.edges, ...graph.threads]) {
    const neighbors = adjacent.get(source);
    if (neighbors) neighbors.push(target);
    else adjacent.set(source, [target]);
  }
  const groups = new Map(graph.nodes.map((node) => [node.id, node.group]));
  for (const [kind, nodes] of grouped) {
    const zone = fixed.get(kind);
    if (!zone) continue;
    if (kind === null) nodes.sort((a, b) => a.group.localeCompare(b.group));
    const points = regionPoints(zone.line, nodes.length);
    const radius = Math.max(0.45, Math.min(5, 35 / Math.sqrt(nodes.length)));
    let index = 0;
    for (const node of nodes) {
      radii.set(node.group, radius);
      const stack = [node.id];
      while (stack.length) {
        const id = stack.pop();
        if (id === undefined || positions.has(id)) continue;
        const point = points[Math.floor(((index++ + 0.5) * points.length) / nodes.length)];
        if (point && kind === null) {
          const band = custom.get(node.group);
          if (band) band.end = Math.max(band.end, point.y);
          else custom.set(node.group, { start: point.y, end: point.y });
        }
        if (point)
          positions.set(
            id,
            zone.right ? { x: Math.round((600 - point.x) * 10) / 10, y: point.y } : point,
          );
        for (const next of adjacent.get(id) ?? []) {
          if (groups.get(next) === node.group && !positions.has(next)) stack.push(next);
        }
      }
    }
  }
  const bands = [...custom];
  const regions = brainRegions.flatMap((region) => {
    if (region.kind !== null) return [{ ...region, kind: region.kind, start: 0, end: 540 }];
    return bands.map(([kind, band], i) => {
      const before = bands[i - 1]?.[1];
      const after = bands[i + 1]?.[1];
      return {
        ...region,
        kind,
        start: before ? (before.end + band.start) / 2 : 0,
        end: after ? (after.start + band.end) / 2 : 540,
      };
    });
  });
  return { positions, radii, regions, viewBox: { x: 0, y: 0, width: 600, height: 540 } };
}
