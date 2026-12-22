/** How a canvas shows a diagram: pan and zoom, moving between two layouts, and arrow-key travel. */

import type { DiagramNode, DiagramSpec } from "@t3tools/contracts";

import {
  type DiagramCubic,
  type DiagramPath,
  type DiagramPoint,
  type DiagramRect,
  rectCenter,
  rectsIntersect,
} from "./geometry.ts";
import { type DiagramLayout, layoutDiagram } from "./layout.ts";

/** Diagram point `p` shows at `p * scale + (x, y)`, in pixels from the canvas corner. */
export interface DiagramView {
  readonly scale: number;
  readonly x: number;
  readonly y: number;
}

export interface DiagramViewport {
  readonly w: number;
  readonly h: number;
}

export const DIAGRAM_MIN_ZOOM = 0.2;
export const DIAGRAM_MAX_ZOOM = 2.5;
export const DIAGRAM_ZOOM_STEP = 1.25;
/** The automatic fit stops here, where cards can still be read. */
export const DIAGRAM_READABLE_ZOOM = 0.6;
export const DIAGRAM_GRID = 20;

export const onDiagramGrid = (value: number) => Math.round(value / DIAGRAM_GRID) * DIAGRAM_GRID;

/**
 * Where a node the user adds goes: the first free spot at or below `middle`. Adding it moves the
 * nodes placed automatically, so this looks at the layout that already has it.
 */
export function freeDiagramPlace(
  spec: DiagramSpec,
  node: DiagramNode,
  middle: DiagramPoint,
): DiagramPoint {
  const after = layoutDiagram({ ...spec, nodes: [...spec.nodes, { ...node, ...middle }] });
  const own = after.nodes.get(node.id);
  if (own === undefined) return middle;
  const x = onDiagramGrid(middle.x - own.w / 2);
  let y = onDiagramGrid(middle.y - own.h / 2);
  const others = Array.from(after.nodes).filter(([id]) => id !== node.id);
  const taken = [...others.map(([, rect]) => rect), ...after.groups.values()];
  while (taken.some((rect) => rectsIntersect(rect, { ...own, x, y }))) y += DIAGRAM_GRID;
  return { x, y };
}
const FIT_PADDING = 24;

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

export function toDiagramPoint(view: DiagramView, screen: DiagramPoint): DiagramPoint {
  return { x: (screen.x - view.x) / view.scale, y: (screen.y - view.y) / view.scale };
}

/** Zooms by `factor`, keeping what is under `at` (canvas pixels) in place. */
export function zoomDiagramView(view: DiagramView, factor: number, at: DiagramPoint): DiagramView {
  const scale = clamp(view.scale * factor, DIAGRAM_MIN_ZOOM, DIAGRAM_MAX_ZOOM);
  const under = toDiagramPoint(view, at);
  return { scale, x: at.x - under.x * scale, y: at.y - under.y * scale };
}

export function panDiagramView(view: DiagramView, dx: number, dy: number): DiagramView {
  return { ...view, x: view.x + dx, y: view.y + dy };
}

export function centerDiagramView(
  view: DiagramView,
  viewport: DiagramViewport,
  on: DiagramPoint,
): DiagramView {
  return {
    ...view,
    x: viewport.w / 2 - on.x * view.scale,
    y: viewport.h / 2 - on.y * view.scale,
  };
}

/**
 * The whole diagram, centered, never larger than life. An axis `minZoom` leaves too long for the
 * canvas starts at the diagram's beginning instead.
 */
export function fitDiagramView(
  bounds: DiagramRect,
  viewport: DiagramViewport,
  minZoom: number,
): DiagramView {
  const room = (size: number) => Math.max(1, size - 2 * FIT_PADDING);
  const scale = clamp(
    Math.min(room(viewport.w) / Math.max(1, bounds.w), room(viewport.h) / Math.max(1, bounds.h)),
    minZoom,
    1,
  );
  const start = (origin: number, size: number, available: number) => {
    const spare = available - size * scale;
    return (spare >= 2 * FIT_PADDING - 1 ? spare / 2 : FIT_PADDING) - origin * scale;
  };
  return {
    scale,
    x: start(bounds.x, bounds.w, viewport.w),
    y: start(bounds.y, bounds.h, viewport.h),
  };
}

/** The part of the diagram the canvas shows. */
export function visibleDiagramRect(view: DiagramView, viewport: DiagramViewport): DiagramRect {
  const corner = toDiagramPoint(view, { x: 0, y: 0 });
  return { ...corner, w: viewport.w / view.scale, h: viewport.h / view.scale };
}

const between = (from: number, to: number, t: number) => from + (to - from) * t;

const pointBetween = (from: DiagramPoint, to: DiagramPoint, t: number): DiagramPoint => ({
  x: between(from.x, to.x, t),
  y: between(from.y, to.y, t),
});

function mapBetween<Value>(
  from: ReadonlyMap<string, Value>,
  to: ReadonlyMap<string, Value>,
  mix: (from: Value, to: Value) => Value,
): ReadonlyMap<string, Value> {
  return new Map(
    Array.from(to, ([id, value]) => {
      const start = from.get(id);
      return [id, start === undefined ? value : mix(start, value)] as const;
    }),
  );
}

/** A path with a different number of bends has no in-between and shows its new course at once. */
function pathBetween(from: DiagramPath, to: DiagramPath, t: number): DiagramPath {
  if (from.length !== to.length) return to;
  const cubic = (end: DiagramCubic, index: number): DiagramCubic => {
    const start = from[index] ?? end;
    return {
      from: pointBetween(start.from, end.from, t),
      c1: pointBetween(start.c1, end.c1, t),
      c2: pointBetween(start.c2, end.c2, t),
      to: pointBetween(start.to, end.to, t),
    };
  };
  const [first, ...rest] = to;
  return [cubic(first, 0), ...rest.map((piece, index) => cubic(piece, index + 1))];
}

/** The layout `t` (0 to 1) of the way from one to the next. New parts are in place from the start. */
export function diagramLayoutBetween(
  from: DiagramLayout,
  to: DiagramLayout,
  t: number,
): DiagramLayout {
  const rect = (start: DiagramRect, end: DiagramRect): DiagramRect => ({
    ...pointBetween(start, end, t),
    w: between(start.w, end.w, t),
    h: between(start.h, end.h, t),
  });
  return {
    nodes: mapBetween(from.nodes, to.nodes, rect),
    groups: mapBetween(from.groups, to.groups, rect),
    edges: mapBetween(from.edges, to.edges, (start, end) => pathBetween(start, end, t)),
    labels: mapBetween(from.labels, to.labels, (start, end) => pointBetween(start, end, t)),
    bounds: to.bounds,
  };
}

export function diagramViewBetween(from: DiagramView, to: DiagramView, t: number): DiagramView {
  return { ...pointBetween(from, to, t), scale: between(from.scale, to.scale, t) };
}

const DIRECTIONS = {
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
} as const;
export type DiagramArrowKey = keyof typeof DIRECTIONS;

export function isDiagramArrowKey(key: string): key is DiagramArrowKey {
  return Object.hasOwn(DIRECTIONS, key);
}

/** The node an arrow key goes to from `id`: ahead and near, straight ahead first. */
export function diagramNodeToward(
  layout: DiagramLayout,
  id: string | undefined,
  key: DiagramArrowKey,
): string | undefined {
  const own = id === undefined ? undefined : layout.nodes.get(id);
  if (own === undefined) return layout.nodes.keys().next().value;
  const from = rectCenter(own);
  const { x, y } = DIRECTIONS[key];
  let best: { id: string; cost: number } | undefined;
  for (const [other, rect] of layout.nodes) {
    const center = rectCenter(rect);
    const ahead = (center.x - from.x) * x + (center.y - from.y) * y;
    if (other === id || ahead <= 1) continue;
    const aside = Math.abs((center.x - from.x) * y) + Math.abs((center.y - from.y) * x);
    const cost = ahead + 2 * aside;
    if (best === undefined || cost < best.cost) best = { id: other, cost };
  }
  return best?.id;
}
