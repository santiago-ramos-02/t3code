import type { DiagramEdge, DiagramSpec } from "@t3tools/contracts/diagram";
import {
  type DiagramCubic,
  type DiagramPath,
  type DiagramRect,
  isStraight,
  pathArrow,
  pathBounds,
  pathToSvg,
  rectInflate,
  rectsIntersect,
  samplePath,
} from "@t3tools/shared/diagram/geometry";
import type { DiagramLayout } from "@t3tools/shared/diagram/layout";
import { type DiagramEdgeLook, diagramEdgeLook } from "@t3tools/shared/diagram/style";
import { visibleDiagramRect } from "@t3tools/shared/diagram/view";
import * as Arr from "effect/Array";
import { useLayoutEffect, useState } from "react";

import { observeResize } from "~/lib/observeResize";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";

import type { DiagramCamera } from "./diagramCamera";
import { diagramEdgeStroke } from "./diagramLook";
import type { DiagramFocus } from "./diagramSelection";

/** Dashes creep a dash and its gap in this long, a step at a time. */
const FLOW_MS = 800;
const FLOW_STEPS = 48;
const LINE_FADED = 0.3;
/** Room for a line's width and arrow past the box around its path. */
const LINE_ROOM = 12;

interface Line {
  readonly path: DiagramPath;
  readonly look: DiagramEdgeLook;
  /** A class, so the color follows the theme. */
  readonly stroke: string;
  readonly width: number;
  readonly opacity: number;
  /** Has dashes that travel toward the arrow. */
  readonly flows: boolean;
}

const inkOf = ({ stroke, look }: Line) => `${stroke} ${look.color ?? ""}`;

/** One piece of a path, and how far along the path it starts. */
interface Piece {
  readonly cubic: DiagramCubic;
  readonly straight: boolean;
  readonly start: number;
  readonly length: number;
  readonly box: DiagramRect;
}

interface Shape {
  readonly whole: Path2D;
  readonly pieces: ReadonlyArray<Piece>;
  readonly arrow: Path2D;
  readonly box: DiagramRect;
}

const shapes = new WeakMap<DiagramPath, Shape>();

function lengthOf(cubic: DiagramCubic): number {
  const points = isStraight(cubic) ? [cubic.from, cubic.to] : samplePath([cubic], 16);
  return points.reduce((sum, point, index) => {
    const before = points[index - 1] ?? point;
    return sum + Math.hypot(point.x - before.x, point.y - before.y);
  }, 0);
}

/** Kept with the path: only a drag gives an edge a new one. */
function shapeOf(path: DiagramPath): Shape {
  const known = shapes.get(path);
  if (known !== undefined) return known;
  let start = 0;
  const pieces = path.map((cubic) => {
    const length = lengthOf(cubic);
    const box = rectInflate(pathBounds([cubic]), LINE_ROOM);
    const piece = { cubic, straight: isStraight(cubic), start, length, box };
    start += length;
    return piece;
  });
  const shape = {
    whole: new Path2D(pathToSvg(path)),
    pieces,
    arrow: new Path2D(pathArrow(path)),
    box: rectInflate(pathBounds(path), LINE_ROOM),
  };
  shapes.set(path, shape);
  return shape;
}

/** The part of a straight piece inside `seen`, as distances from its start. */
function clipStraight({ cubic: { from, to }, length }: Piece, seen: DiagramRect) {
  let first = 0;
  let last = length;
  for (const [at, toward, low, high] of [
    [from.x, (to.x - from.x) / length, seen.x, seen.x + seen.w],
    [from.y, (to.y - from.y) / length, seen.y, seen.y + seen.h],
  ] as const) {
    if (toward === 0) continue;
    const ends = [(low - at) / toward, (high - at) / toward] as const;
    first = Math.max(first, Math.min(...ends));
    last = Math.min(last, Math.max(...ends));
  }
  return { first, last };
}

/**
 * How much longer dashes are drawn when zoomed out, in doublings, so they stay about their own size
 * on screen: thousands of 2px ones cannot be told apart, and cost too much to redraw as they flow.
 */
const dashStretch = (scale: number) => 2 ** Math.max(0, Math.round(-Math.log2(scale)));

/** Strokes what `seen` shows of a line, a piece at a time. */
function strokePieces(
  context: CanvasRenderingContext2D,
  pieces: ReadonlyArray<Piece>,
  flow: number,
  seen: DiagramRect,
) {
  for (const piece of pieces) {
    if (piece.length === 0 || !rectsIntersect(piece.box, seen)) continue;
    const { from, c1, c2, to } = piece.cubic;
    context.beginPath();
    if (piece.straight) {
      const { first, last } = clipStraight(piece, seen);
      if (last <= first) continue;
      const x = (to.x - from.x) / piece.length;
      const y = (to.y - from.y) / piece.length;
      context.lineDashOffset = piece.start + first - flow;
      context.moveTo(from.x + x * first, from.y + y * first);
      context.lineTo(from.x + x * last, from.y + y * last);
    } else {
      context.lineDashOffset = piece.start - flow;
      context.moveTo(from.x, from.y);
      context.bezierCurveTo(c1.x, c1.y, c2.x, c2.y, to.x, to.y);
    }
    context.stroke();
  }
}

/** Lines that look the same, which are quicker to stroke as one. */
interface Batch {
  readonly look: Line;
  readonly lines: ReadonlyArray<Line>;
  readonly whole: Path2D;
  readonly arrows: Path2D;
}

function batchesOf(lines: ReadonlyArray<Line>): ReadonlyArray<Batch> {
  const alike = Arr.groupBy(lines, (line) =>
    [inkOf(line), line.width, line.opacity, line.look.dash?.join(), line.look.arrow].join("|"),
  );
  return Object.values(alike).map((group) => {
    const whole = new Path2D();
    const arrows = new Path2D();
    for (const line of group) {
      const shape = shapeOf(line.path);
      whole.addPath(shape.whole);
      if (line.look.arrow) arrows.addPath(shape.arrow);
    }
    return { look: group[0], lines: group, whole, arrows };
  });
}

/** `density` is how many of the canvas's pixels one of the diagram's takes. */
function drawLines(
  context: CanvasRenderingContext2D,
  batches: ReadonlyArray<Batch>,
  inks: ReadonlyMap<string, string>,
  scale: number,
  density: number,
  seen: DiagramRect,
) {
  const stretch = dashStretch(scale);
  const flowed = Math.floor(((performance.now() % FLOW_MS) / FLOW_MS) * FLOW_STEPS) / FLOW_STEPS;
  context.lineJoin = "round";
  for (const { look: line, lines, whole, arrows } of batches) {
    const dash = line.look.dash?.map((length) => length * stretch) ?? [];
    const flow = line.flows ? flowed * dash.reduce((sum, length) => sum + length, 0) : 0;
    context.strokeStyle = inks.get(inkOf(line)) ?? "transparent";
    context.lineWidth = line.width;
    context.globalAlpha = line.opacity;
    context.setLineDash(dash);
    // Chrome's graphics process is quick with lines under a pixel wide, however long. Past that it
    // masks the whole window for a path with bends, but is quick with one straight piece.
    if (line.width * density < 1) {
      context.lineDashOffset = -flow;
      context.stroke(whole);
      context.setLineDash([]);
      context.stroke(arrows);
      continue;
    }
    const shown = lines
      .map(({ path }) => shapeOf(path))
      .filter(({ box }) => rectsIntersect(box, seen));
    for (const { pieces } of shown) strokePieces(context, pieces, flow, seen);
    if (!line.look.arrow) continue;
    context.setLineDash([]);
    for (const { arrow } of shown) context.stroke(arrow);
  }
}

/** Draws the lines whenever the view, the theme or the lines themselves change, and as they flow. */
function createLinePainter(camera: DiagramCamera) {
  let canvas: HTMLCanvasElement | undefined;
  let batches: ReadonlyArray<Batch> = [];
  let size = { w: 0, h: 0 };
  let animates = false;
  let frame: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const inks = new Map<string, string>();

  const draw = () => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    clearTimeout(timer);
    frame = undefined;
    const context = canvas?.getContext("2d");
    if (canvas === undefined || context === null || context === undefined) return;
    const density = window.devicePixelRatio;
    const width = Math.round(size.w * density);
    const height = Math.round(size.h * density);
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    for (const probe of canvas.children) {
      const ink = probe.getAttribute("data-ink");
      if (ink !== null && !inks.has(ink)) inks.set(ink, getComputedStyle(probe).stroke);
    }
    const view = camera.view();
    const scale = view.scale * density;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, width, height);
    context.setTransform(scale, 0, 0, scale, view.x * density, view.y * density);
    const seen = rectInflate(visibleDiagramRect(view, size), LINE_ROOM);
    drawLines(context, batches, inks, view.scale, scale, seen);
    if (animates && batches.some(({ look }) => look.flows)) {
      timer = setTimeout(schedule, FLOW_MS / FLOW_STEPS);
    }
  };
  // Once a frame however often the view changes, in the frame that also moves the cards.
  const schedule = () => {
    frame ??= requestAnimationFrame(draw);
  };

  return {
    show: (next: ReadonlyArray<Line>) => {
      batches = batchesOf(next);
      schedule();
    },
    attach: (element: HTMLCanvasElement) => {
      canvas = element;
      size = { w: element.clientWidth, h: element.clientHeight };
      const stops = [
        camera.watch((_view, motion) => {
          if (element.dataset.motion !== motion) element.dataset.motion = motion;
          schedule();
        }),
        observeResize(element, ([entry]) => {
          if (entry === undefined) return;
          size = { w: entry.contentRect.width, h: entry.contentRect.height };
          draw();
        }),
        observeVisibleAnimation(element, (running) => {
          animates = running;
          schedule();
        }),
      ];
      const theme = new MutationObserver(() => {
        inks.clear();
        schedule();
      });
      theme.observe(document.documentElement, {
        attributeFilter: ["class", "style", "data-theme-id"],
      });
      element.addEventListener("contextrestored", schedule);
      return () => {
        for (const stop of stops) stop?.();
        theme.disconnect();
        element.removeEventListener("contextrestored", schedule);
        if (frame !== undefined) cancelAnimationFrame(frame);
        clearTimeout(timer);
        frame = undefined;
        canvas = undefined;
      };
    },
  };
}

/**
 * The edges, on one canvas the size of the window. As elements they would need layers the size of
 * the diagram: a large one fills the graphics memory, and Chrome then leaves pieces out.
 */
export function DiagramLines(props: {
  readonly spec: DiagramSpec;
  readonly layout: DiagramLayout;
  readonly camera: DiagramCamera;
  readonly selected: string | undefined;
  readonly hovered: string | undefined;
  readonly focus: DiagramFocus | undefined;
}) {
  const { layout, selected, hovered, focus } = props;
  const [painter] = useState(() => createLinePainter(props.camera));
  const lineOf = (edge: DiagramEdge): ReadonlyArray<Line> => {
    const path = layout.edges.get(edge.id);
    if (path === undefined) return [];
    const look = diagramEdgeLook(edge);
    const marked = edge.id === selected || edge.id === hovered;
    const faded = focus !== undefined && !focus.edges.has(edge.id) && edge.id !== hovered;
    return [
      {
        path,
        look,
        stroke:
          edge.id === selected
            ? "stroke-primary"
            : edge.id === hovered
              ? "stroke-foreground"
              : diagramEdgeStroke(edge),
        width: look.width + (marked ? 0.75 : 0),
        opacity: faded ? LINE_FADED : 1,
        flows: edge.style === "async" || edge.style === "data",
      },
    ];
  };
  // The flowing ones first, and the one being looked at over all others.
  const rank = ({ id, style }: DiagramEdge) =>
    id === selected || id === hovered ? 2 : style === "async" || style === "data" ? 0 : 1;
  const lines = props.spec.edges.toSorted((a, b) => rank(a) - rank(b)).flatMap(lineOf);
  const inks = new Map(lines.map((line) => [inkOf(line), line]));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a canvas is drawn outside React, so a commit hands it the new lines
  useLayoutEffect(() => painter.show(lines), [painter, lines]);
  return (
    <canvas
      ref={(element) => (element === null ? undefined : painter.attach(element))}
      aria-hidden
      className="diagram-lines pointer-events-none absolute inset-0 size-full"
    >
      {Array.from(inks, ([ink, { look, stroke }]) => (
        <span key={ink} data-ink={ink} data-tone={look.color} className={stroke} />
      ))}
    </canvas>
  );
}
