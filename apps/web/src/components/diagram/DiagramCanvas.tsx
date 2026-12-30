import type { DiagramChange, DiagramSpec } from "@t3tools/contracts/diagram";
import { applyDiagramChanges, diagramGroupOnDrop } from "@t3tools/shared/diagram/changes";
import {
  type DiagramPoint,
  type DiagramRect,
  rectCenter,
  rectsIntersect,
} from "@t3tools/shared/diagram/geometry";
import {
  type DiagramLayout,
  diagramEdgeAt,
  diagramNodeAt,
  layoutDiagram,
  moveDiagramNodes,
} from "@t3tools/shared/diagram/layout";
import { freshDiagramEdgeId } from "@t3tools/shared/diagram/model";
import {
  centerDiagramView,
  DIAGRAM_GRID,
  onDiagramGrid,
  DIAGRAM_ZOOM_STEP,
  type DiagramView,
  type DiagramViewport,
  diagramNodeToward,
  isDiagramArrowKey,
  panDiagramView,
  toDiagramPoint,
  zoomDiagramView,
} from "@t3tools/shared/diagram/view";
import { useGT } from "gt-react";
import { type KeyboardEvent, type PointerEvent, type Ref, useRef, useState } from "react";

import { cn } from "~/lib/utils";

import { type DiagramCamera, isMoving, placeLayer } from "./diagramCamera";
import { DiagramControls, DiagramMinimap } from "./DiagramControls";
import { DiagramLines } from "./DiagramLines";
import { DiagramParts, handlePoint } from "./DiagramParts";
import {
  clearOfDetails,
  focusOf,
  type DiagramRename,
  type DiagramSelection,
  isNothing,
  NOTHING_SELECTED,
  selectsNode,
} from "./diagramSelection";
import type { useDiagramCanvasView } from "./useDiagramCanvasView";

const CLICK_SLOP = 3;
const EDGE_REACH = 6;
/** A dot is 20 pixels wide; this is a little more forgiving. */
const DOT_REACH = 14;
/** Dots closer together than this many pixels are a gray haze. */
const DENSEST_GRID = 7;
const NOTHING_MOVES: ReadonlyArray<string> = [];

type Side = "in" | "out";

type Target =
  | { readonly kind: "node" | "edge" | "group"; readonly id: string }
  | { readonly kind: "handle"; readonly id: string; readonly side: Side }
  | { readonly kind: "background" };

/** What the pressed pointer is doing. Positions are canvas pixels unless named otherwise. */
type Gesture =
  | {
      readonly kind: "press";
      readonly target: Target;
      readonly start: DiagramPoint;
      readonly shift: boolean;
      readonly pan: boolean;
    }
  | { readonly kind: "pan"; readonly start: DiagramPoint; readonly view: DiagramView }
  | { readonly kind: "box"; readonly from: DiagramPoint; readonly to: DiagramPoint }
  | {
      readonly kind: "drag";
      readonly ids: ReadonlyArray<string>;
      /** The one under the pointer, which lands on the grid; the others keep their distance. */
      readonly grabbed: string;
      /** Dropping a whole group never changes who belongs to it. */
      readonly whole: boolean;
      /** The layout with these nodes pinned, which every frame moves them in. */
      readonly base: DiagramLayout;
      readonly start: DiagramPoint;
      readonly to: DiagramPoint;
    }
  | {
      readonly kind: "connect";
      readonly id: string;
      readonly side: Side;
      readonly to: DiagramPoint;
    }
  | {
      readonly kind: "pinch";
      readonly distance: number;
      readonly middle: DiagramPoint;
      readonly view: DiagramView;
    };

function targetOf(element: EventTarget | null): Target {
  const part =
    element instanceof Element ? element.closest<HTMLElement>("[data-diagram-part]") : null;
  const id = part?.dataset.diagramId;
  if (part === null || id === undefined) return { kind: "background" };
  const kind = part.dataset.diagramPart;
  if (kind === "in" || kind === "out") return { kind: "handle", id, side: kind };
  return kind === "node" || kind === "edge" || kind === "group"
    ? { kind, id }
    : { kind: "background" };
}

function boxOf(a: DiagramPoint, b: DiagramPoint): DiagramRect {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    w: Math.abs(a.x - b.x),
    h: Math.abs(a.y - b.y),
  };
}

type Drag = Extract<Gesture, { kind: "drag" }>;

const dragDistance = ({ start, to }: Drag, scale: number): DiagramPoint => ({
  x: (to.x - start.x) / scale,
  y: (to.y - start.y) / scale,
});

function movesBy(
  layout: DiagramLayout,
  ids: ReadonlyArray<string>,
  by: DiagramPoint,
): ReadonlyArray<DiagramChange> {
  return ids.flatMap((id) => {
    const rect = layout.nodes.get(id);
    return rect === undefined
      ? []
      : [{ op: "move", node: id, x: rect.x + by.x, y: rect.y + by.y } as const];
  });
}

/** Where a drag lands: cards follow the pointer freely and drop onto the grid. */
function dropMoves(layout: DiagramLayout, drag: Drag, scale: number): ReadonlyArray<DiagramChange> {
  const grabbed = layout.nodes.get(drag.grabbed);
  if (grabbed === undefined) return [];
  const by = dragDistance(drag, scale);
  return movesBy(layout, drag.ids, {
    x: onDiagramGrid(grabbed.x + by.x) - grabbed.x,
    y: onDiagramGrid(grabbed.y + by.y) - grabbed.y,
  });
}

function layoutAfter(
  spec: DiagramSpec,
  layout: DiagramLayout,
  changes: ReadonlyArray<DiagramChange>,
): DiagramLayout {
  const result = applyDiagramChanges(spec, changes);
  return result.ok ? layoutDiagram(result.spec) : layout;
}

/** The dots behind the diagram: one cell larger than the canvas, slid by less than a cell. */
function watchGrid(element: HTMLDivElement, camera: DiagramCamera) {
  let size = 0;
  return camera.watch(({ x, y, scale }, motion) => {
    let cell = DIAGRAM_GRID * scale * (scale < 0.45 ? 2 : 1);
    while (cell < DENSEST_GRID) cell *= 2;
    const into = (offset: number) => (((offset % cell) + cell) % cell) - cell;
    if (cell !== size) element.style.backgroundSize = `${cell}px ${cell}px`;
    size = cell;
    placeLayer(element, `translate(${into(x)}px, ${into(y)}px)`, isMoving(motion));
  });
}

/**
 * The dots, and what the pointer touches where there is no part. It has nothing inside, so changing
 * the cursor here restyles one element instead of the whole diagram.
 */
function DiagramSurface(props: {
  readonly ref: Ref<HTMLDivElement>;
  readonly camera: DiagramCamera;
  readonly cursor: string;
}) {
  const { ref, camera, cursor } = props;
  return (
    <>
      <div
        ref={(element) => (element === null ? undefined : watchGrid(element, camera))}
        aria-hidden
        className="diagram-grid pointer-events-none absolute top-0 left-0 -right-12.5 -bottom-12.5"
      />
      <div ref={ref} aria-hidden className={cn("absolute inset-0", cursor)} />
    </>
  );
}

function placeOf(event: PointerEvent | WheelEvent, element: Element): DiagramPoint {
  const box = element.getBoundingClientRect();
  return { x: event.clientX - box.left, y: event.clientY - box.top };
}

/**
 * Pans and zooms with the wheel. React's own wheel listener is passive, so it could not keep the
 * page from zooming.
 */
function listenToWheel(element: HTMLElement, camera: DiagramCamera, pans: boolean) {
  const onWheel = (event: WheelEvent) => {
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
      // Scrolling down (or pinching in) shrinks; one notch is about 100 pixels.
      const factor = Math.min(2, Math.max(0.5, 1 - event.deltaY / 300));
      return camera.move(zoomDiagramView(camera.view(), factor, placeOf(event, element)));
    }
    if (!pans) return;
    event.preventDefault();
    const sideways = event.shiftKey && event.deltaX === 0;
    camera.move(
      panDiagramView(
        camera.view(),
        sideways ? -event.deltaY : -event.deltaX,
        sideways ? 0 : -event.deltaY,
      ),
    );
  };
  element.addEventListener("wheel", onWheel, { passive: false });
  return () => element.removeEventListener("wheel", onWheel);
}

export function DiagramCanvas(props: {
  readonly spec: DiagramSpec;
  readonly nested: ReadonlySet<string>;
  readonly layout: DiagramLayout;
  readonly canvas: ReturnType<typeof useDiagramCanvasView>;
  readonly editable: boolean;
  readonly locked: boolean;
  readonly onLockedChange: ((locked: boolean) => void) | undefined;
  /** Elsewhere the wheel scrolls the conversation the canvas sits in. */
  readonly wheelPans: boolean;
  readonly selection: DiagramSelection;
  readonly onSelect: (selection: DiagramSelection) => void;
  readonly renaming: DiagramRename | null;
  readonly onRename: (rename: DiagramRename | null) => void;
  readonly onEdit: (changes: ReadonlyArray<DiagramChange>) => void;
  readonly onRemove: () => void;
  readonly onUndo: () => void;
  readonly onRedo: () => void;
  /** Something else is on the canvas, so a low one has no room for the overview. */
  readonly crowded: boolean;
  readonly label: string;
}) {
  const { spec, canvas, editable, selection, onSelect, onEdit, renaming, onRename, wheelPans } =
    props;
  const gt = useGT();
  // Taken apart, or React Compiler takes `canvas` for a ref and leaves the whole canvas unmemoized.
  const { camera, view, viewport, observeViewport, fitWhole, holdView } = canvas;
  const [gesture, setGesture] = useState<Gesture | null>(null);
  const [hovered, setHovered] = useState<Target>({ kind: "background" });
  const pointers = useRef(new Map<number, DiagramPoint>());
  const surface = useRef<HTMLDivElement>(null);

  const layout =
    gesture?.kind === "drag"
      ? moveDiagramNodes(spec, gesture.base, gesture.ids, dragDistance(gesture, view.scale))
      : props.layout;

  const edgeAt = (at: DiagramPoint) =>
    diagramEdgeAt(layout, toDiagramPoint(camera.view(), at), EDGE_REACH / camera.view().scale);
  const pick = (element: EventTarget | null, at: DiagramPoint): Target => {
    const target = targetOf(element);
    if (target.kind !== "background") return target;
    const edge = edgeAt(at);
    return edge === undefined ? target : { kind: "edge", id: edge };
  };

  const select = (target: Target, shift: boolean) => {
    if (target.kind === "node" && shift) {
      const ids = selection.kind === "nodes" ? selection.ids : [];
      return onSelect({
        kind: "nodes",
        ids: ids.includes(target.id) ? ids.filter((id) => id !== target.id) : [...ids, target.id],
      });
    }
    if (target.kind === "node" || target.kind === "handle") {
      return onSelect({ kind: "nodes", ids: [target.id] });
    }
    if (target.kind === "background") return shift ? undefined : onSelect(NOTHING_SELECTED);
    return onSelect({ kind: target.kind, id: target.id });
  };

  const pinchFrom = (): Gesture | null => {
    const [a, b] = Array.from(pointers.current.values());
    return a === undefined || b === undefined
      ? null
      : {
          kind: "pinch",
          distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
          middle: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
          view: camera.view(),
        };
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button > 1 || (event.target as Element).closest("input") !== null) return;
    const at = placeOf(event, event.currentTarget);
    pointers.current.set(event.pointerId, at);
    if (pointers.current.size === 2) return setGesture(pinchFrom());
    if (event.button === 1) event.preventDefault();
    setGesture({
      kind: "press",
      target: pick(event.target, at),
      start: at,
      shift: event.shiftKey,
      pan: event.button === 1,
    });
  };

  /** The part a connection dropped at `at` ends at; only its other dot connects a part to itself. */
  const connectionEnd = (id: string, side: Side, at: DiagramPoint): string | undefined => {
    const own = layout.nodes.get(id);
    if (own !== undefined) {
      const dot = handlePoint(own, side === "in" ? "out" : "in", spec.direction === "LR");
      if (Math.hypot(at.x - dot.x, at.y - dot.y) * view.scale <= DOT_REACH) return id;
    }
    const over = diagramNodeAt(layout, at);
    return over === id ? undefined : over;
  };

  const beginMove = (press: Extract<Gesture, { kind: "press" }>, at: DiagramPoint): Gesture => {
    const { target, start } = press;
    if (press.pan || !editable || target.kind === "background" || target.kind === "edge") {
      if (press.shift && editable && !press.pan && target.kind === "background") {
        return { kind: "box", from: start, to: at };
      }
      return { kind: "pan", start, view: camera.view() };
    }
    holdView();
    const pinned = (ids: ReadonlyArray<string>) =>
      layoutAfter(spec, props.layout, movesBy(props.layout, ids, { x: 0, y: 0 }));
    if (target.kind === "handle") {
      return { kind: "connect", id: target.id, side: target.side, to: at };
    }
    if (target.kind === "group") {
      onSelect({ kind: "group", id: target.id });
      const ids = spec.nodes.filter((node) => node.group === target.id).map((node) => node.id);
      const base = pinned(ids);
      return { kind: "drag", ids, grabbed: ids[0] ?? "", whole: true, base, start, to: at };
    }
    const together = selection.kind === "nodes" && selectsNode(selection, target.id);
    if (!together) onSelect({ kind: "nodes", ids: [target.id] });
    const ids = together ? selection.ids : [target.id];
    return {
      kind: "drag",
      ids,
      grabbed: target.id,
      whole: false,
      base: pinned(ids),
      start,
      to: at,
    };
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const at = placeOf(event, event.currentTarget);
    if (pointers.current.has(event.pointerId)) pointers.current.set(event.pointerId, at);
    switch (gesture?.kind) {
      case undefined: {
        const target = pick(event.target, at);
        if (target.kind !== hovered.kind || idOf(target) !== idOf(hovered)) setHovered(target);
        return;
      }
      case "press": {
        if (Math.hypot(at.x - gesture.start.x, at.y - gesture.start.y) <= CLICK_SLOP) return;
        // Not on press: a captured pointer sends its double-click to the canvas, not the part.
        surface.current?.setPointerCapture(event.pointerId);
        const next = beginMove(gesture, at);
        if (next.kind === "pan") {
          camera.move(panDiagramView(next.view, at.x - gesture.start.x, at.y - gesture.start.y));
        }
        return setGesture(next);
      }
      case "pan":
        return camera.move(
          panDiagramView(gesture.view, at.x - gesture.start.x, at.y - gesture.start.y),
        );
      case "pinch": {
        const now = pinchFrom();
        if (now?.kind !== "pinch") return;
        const zoomed = zoomDiagramView(
          gesture.view,
          now.distance / gesture.distance,
          gesture.middle,
        );
        return camera.move(
          panDiagramView(zoomed, now.middle.x - gesture.middle.x, now.middle.y - gesture.middle.y),
        );
      }
      case "box":
      case "drag":
      case "connect":
        return setGesture({ ...gesture, to: at });
    }
  };

  const connect = (from: string, to: string) => {
    const id = freshDiagramEdgeId(spec, from, to);
    // Ideas belong together rather than lead to each other.
    const ideas = spec.nodes.filter(
      (node) => node.kind === "topic" && (node.id === from || node.id === to),
    );
    const style = ideas.length === 2 ? "line" : "sync";
    onEdit([{ op: "add_edge", edge: { id, from, to, style } }]);
    onSelect({ kind: "edge", id });
  };

  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    pointers.current.delete(event.pointerId);
    if (gesture === null) return;
    camera.rest();
    setGesture(null);
    switch (gesture.kind) {
      case "press":
        return gesture.pan ? undefined : select(gesture.target, gesture.shift);
      case "box": {
        const box = boxOf(toDiagramPoint(view, gesture.from), toDiagramPoint(view, gesture.to));
        const inside = Array.from(layout.nodes)
          .filter(([, rect]) => rectsIntersect(rect, box))
          .map(([id]) => id);
        const already = selection.kind === "nodes" ? selection.ids : [];
        return onSelect({ kind: "nodes", ids: [...new Set([...already, ...inside])] });
      }
      case "drag": {
        const moves = dropMoves(props.layout, gesture, view.scale);
        if (gesture.whole) return onEdit(moves);
        const dropped = layoutAfter(spec, props.layout, moves);
        const groups = gesture.ids.flatMap((id) => {
          const group = diagramGroupOnDrop(spec, props.layout, dropped, id);
          return group === undefined ? [] : [{ op: "update_node", node: id, group } as const];
        });
        return onEdit([...moves, ...groups]);
      }
      case "connect": {
        const other = connectionEnd(gesture.id, gesture.side, toDiagramPoint(view, gesture.to));
        if (other === undefined) return;
        return gesture.side === "out" ? connect(gesture.id, other) : connect(other, gesture.id);
      }
      case "pan":
      case "pinch":
        return;
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    const command = event.ctrlKey || event.metaKey;
    const run = (): boolean => {
      if (command && !event.altKey) {
        const key = event.key.toLowerCase();
        if (key === "a") {
          onSelect({ kind: "nodes", ids: spec.nodes.map((node) => node.id) });
          return true;
        }
        if (!editable || (key !== "z" && key !== "y")) return false;
        if (key === "y" || event.shiftKey) props.onRedo();
        else props.onUndo();
        return true;
      }
      if (isDiagramArrowKey(event.key)) {
        const from = selection.kind === "nodes" ? selection.ids.at(-1) : undefined;
        const next = diagramNodeToward(layout, from, event.key);
        if (next === undefined) return true;
        onSelect({ kind: "nodes", ids: [next] });
        const rect = layout.nodes.get(next);
        if (rect !== undefined && !isInside(rect, camera.view(), viewport)) {
          camera.move(centerDiagramView(camera.view(), clearOfDetails(viewport), rectCenter(rect)));
        }
        return true;
      }
      if (event.key === "Escape") {
        if (isNothing(selection)) return false;
        onSelect(NOTHING_SELECTED);
        return true;
      }
      if (event.key === "+" || event.key === "=" || event.key === "-") {
        zoomBy(event.key === "-" ? 1 / DIAGRAM_ZOOM_STEP : DIAGRAM_ZOOM_STEP);
        return true;
      }
      if (!editable || isNothing(selection)) return false;
      if (event.key === "Delete" || event.key === "Backspace") {
        props.onRemove();
        return true;
      }
      if (event.key === "Enter") {
        const target = renameOf(selection);
        if (target !== null) onRename(target);
        return target !== null;
      }
      return false;
    };
    if (!run()) return;
    event.preventDefault();
    event.stopPropagation();
  };

  const zoomBy = (factor: number) =>
    camera.move(zoomDiagramView(camera.view(), factor, { x: viewport.w / 2, y: viewport.h / 2 }));

  const connection =
    gesture?.kind === "connect"
      ? { id: gesture.id, side: gesture.side, to: toDiagramPoint(view, gesture.to) }
      : undefined;
  const over =
    connection === undefined
      ? undefined
      : connectionEnd(connection.id, connection.side, connection.to);

  const origin = connection && layout.nodes.get(connection.id);

  // A connection may end at any part, so none fades while one is drawn.
  const focus = connection === undefined ? focusOf(selection, spec) : undefined;

  return (
    <div
      // Listening anew on every render would make Chrome repaint everything in here each time.
      ref={(element) => (element === null ? undefined : listenToWheel(element, camera, wheelPans))}
      className="absolute inset-0"
    >
      <div
        ref={observeViewport}
        tabIndex={0}
        role="application"
        aria-label={props.label}
        aria-roledescription={gt`diagram`}
        className={cn(
          "group/canvas absolute inset-0 overflow-hidden outline-none select-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
          wheelPans ? "touch-none" : "touch-pan-y",
        )}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={(event) => {
          pointers.current.delete(event.pointerId);
          camera.rest();
          setGesture(null);
        }}
        onPointerLeave={(event) => {
          setHovered({ kind: "background" });
          if (gesture?.kind !== "press") return;
          pointers.current.delete(event.pointerId);
          setGesture(null);
        }}
        onKeyDown={onKeyDown}
        onDoubleClick={(event) => {
          if (!editable) return;
          const box = event.currentTarget.getBoundingClientRect();
          const target = pick(event.target, {
            x: event.clientX - box.left,
            y: event.clientY - box.top,
          });
          if (target.kind === "background" || target.kind === "handle") return;
          onRename({ kind: target.kind, id: target.id });
        }}
      >
        <DiagramSurface
          ref={surface}
          camera={camera}
          cursor={
            gesture?.kind === "pan" || gesture?.kind === "drag"
              ? "cursor-grabbing"
              : gesture?.kind === "connect" || gesture?.kind === "box"
                ? "cursor-crosshair"
                : hovered.kind === "background"
                  ? "cursor-grab"
                  : "cursor-pointer"
          }
        />
        <DiagramLines
          spec={spec}
          layout={layout}
          camera={camera}
          selected={selection.kind === "edge" ? selection.id : undefined}
          hovered={hovered.kind === "edge" ? hovered.id : undefined}
          focus={focus}
          selectedGroup={selection.kind === "group" ? selection.id : undefined}
          connection={
            origin === undefined || connection === undefined
              ? undefined
              : {
                  from: handlePoint(origin, connection.side, spec.direction === "LR"),
                  to: connection.to,
                }
          }
        />
        <DiagramParts
          spec={spec}
          nested={props.nested}
          layout={layout}
          still={gesture?.kind === "drag" ? gesture.base : layout}
          moving={gesture?.kind === "drag" ? gesture.ids : NOTHING_MOVES}
          camera={camera}
          viewport={viewport}
          scale={view.scale}
          editable={editable}
          selection={selection}
          focus={focus}
          hovered={hovered.kind === "background" ? undefined : hovered.id}
          connectingTo={over}
          renaming={renaming}
          onRenamed={(change) => {
            onRename(null);
            if (change !== undefined) onEdit([change]);
          }}
        />
        {gesture?.kind === "box" ? (
          <div
            className="pointer-events-none absolute rounded-sm border border-primary/70 bg-primary/10"
            style={{
              left: Math.min(gesture.from.x, gesture.to.x),
              top: Math.min(gesture.from.y, gesture.to.y),
              width: Math.abs(gesture.from.x - gesture.to.x),
              height: Math.abs(gesture.from.y - gesture.to.y),
            }}
          />
        ) : null}
      </div>
      <DiagramControls
        spec={spec}
        viewport={viewport}
        camera={camera}
        locked={props.locked}
        onLockedChange={props.onLockedChange}
        onZoom={zoomBy}
        onFit={fitWhole}
      />
      {props.crowded && viewport.h < 520 ? null : (
        // Shows a dragged card where it was until it drops: following it would repaint the page.
        <DiagramMinimap
          spec={spec}
          layout={props.layout}
          camera={camera}
          viewport={viewport}
          onCenter={(point) => camera.move(centerDiagramView(camera.view(), viewport, point))}
        />
      )}
    </div>
  );
}

function idOf(target: Target): string | undefined {
  return target.kind === "background" ? undefined : target.id;
}

function isInside(rect: DiagramRect, view: DiagramView, viewport: DiagramViewport): boolean {
  const left = rect.x * view.scale + view.x;
  const top = rect.y * view.scale + view.y;
  return (
    left >= 0 &&
    top >= 0 &&
    left + rect.w * view.scale <= viewport.w &&
    top + rect.h * view.scale <= viewport.h
  );
}

/** What renaming acts on: exactly one part. */
export function renameOf(selection: DiagramSelection): DiagramRename | null {
  if (selection.kind !== "nodes") return { kind: selection.kind, id: selection.id };
  const [id, ...others] = selection.ids;
  return id === undefined || others.length > 0 ? null : { kind: "node", id };
}
