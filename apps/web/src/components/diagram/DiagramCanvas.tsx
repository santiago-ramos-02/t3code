import type { DiagramChange, DiagramSpec } from "@t3tools/contracts";
import {
  applyDiagramChanges,
  type DiagramApplyResult,
  diagramGroupOnDrop,
} from "@t3tools/shared/diagram/changes";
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
} from "@t3tools/shared/diagram/layout";
import { freshDiagramEdgeId } from "@t3tools/shared/diagram/model";
import {
  centerDiagramView,
  DIAGRAM_GRID,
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
import { type KeyboardEvent, type PointerEvent, useRef, useState } from "react";

import { cn } from "~/lib/utils";

import { DiagramControls, DiagramMinimap } from "./DiagramControls";
import { DiagramParts } from "./DiagramParts";
import {
  type DiagramRename,
  type DiagramSelection,
  isNothing,
  NOTHING_SELECTED,
  selectsNode,
} from "./diagramSelection";
import type { useDiagramCanvasView } from "./useDiagramCanvasView";
import { useEasedDiagram } from "./useDiagramCanvasView";

const CLICK_SLOP = 3;
const EDGE_REACH = 6;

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

const onGrid = (value: number) => Math.round(value / DIAGRAM_GRID) * DIAGRAM_GRID;

function dragMoves(
  layout: DiagramLayout,
  drag: Extract<Gesture, { kind: "drag" }>,
  scale: number,
): ReadonlyArray<DiagramChange> {
  const grabbed = layout.nodes.get(drag.grabbed);
  if (grabbed === undefined) return [];
  const dx = onGrid(grabbed.x + (drag.to.x - drag.start.x) / scale) - grabbed.x;
  const dy = onGrid(grabbed.y + (drag.to.y - drag.start.y) / scale) - grabbed.y;
  return drag.ids.flatMap((id) => {
    const rect = layout.nodes.get(id);
    return rect === undefined
      ? []
      : [{ op: "move", node: id, x: rect.x + dx, y: rect.y + dy } as const];
  });
}

export function DiagramCanvas(props: {
  readonly spec: DiagramSpec;
  readonly layout: DiagramLayout;
  /** Changes when someone else changed the diagram, which then eases into place. */
  readonly revision: string;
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
  const { spec, canvas, editable, selection, onSelect, onEdit, renaming, onRename } = props;
  const gt = useGT();
  const { view, viewport } = canvas;
  const [gesture, setGesture] = useState<Gesture | null>(null);
  const [hovered, setHovered] = useState<Target>({ kind: "background" });
  const pointers = useRef(new Map<number, DiagramPoint>());

  const moved: DiagramApplyResult =
    gesture?.kind === "drag"
      ? applyDiagramChanges(spec, dragMoves(props.layout, gesture, view.scale))
      : { ok: true, spec };
  const shownSpec = moved.ok ? moved.spec : spec;
  const layout = shownSpec === spec ? props.layout : layoutDiagram(shownSpec);
  const eased = useEasedDiagram(props.revision, { layout, view });

  const edgeAt = (at: DiagramPoint) =>
    diagramEdgeAt(layout, toDiagramPoint(view, at), EDGE_REACH / view.scale);
  const pick = (element: EventTarget | null, at: DiagramPoint): Target => {
    const target = targetOf(element);
    if (target.kind !== "background") return target;
    const edge = edgeAt(at);
    return edge === undefined ? target : { kind: "edge", id: edge };
  };
  const placeOf = (event: PointerEvent | WheelEvent, element: Element): DiagramPoint => {
    const box = element.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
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
          view,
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

  const beginMove = (press: Extract<Gesture, { kind: "press" }>, at: DiagramPoint): Gesture => {
    const { target, start } = press;
    if (press.pan || !editable || target.kind === "background" || target.kind === "edge") {
      if (press.shift && editable && !press.pan && target.kind === "background") {
        return { kind: "box", from: start, to: at };
      }
      return { kind: "pan", start, view };
    }
    canvas.holdView();
    if (target.kind === "handle") {
      return { kind: "connect", id: target.id, side: target.side, to: at };
    }
    if (target.kind === "group") {
      onSelect({ kind: "group", id: target.id });
      const ids = spec.nodes.filter((node) => node.group === target.id).map((node) => node.id);
      return { kind: "drag", ids, grabbed: ids[0] ?? "", whole: true, start, to: at };
    }
    const together = selection.kind === "nodes" && selectsNode(selection, target.id);
    if (!together) onSelect({ kind: "nodes", ids: [target.id] });
    return {
      kind: "drag",
      ids: together ? selection.ids : [target.id],
      grabbed: target.id,
      whole: false,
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
        event.currentTarget.setPointerCapture(event.pointerId);
        const next = beginMove(gesture, at);
        if (next.kind === "pan") {
          canvas.setView(panDiagramView(view, at.x - gesture.start.x, at.y - gesture.start.y));
        }
        return setGesture(next);
      }
      case "pan":
        return canvas.setView(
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
        return canvas.setView(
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
    onEdit([{ op: "add_edge", edge: { id, from, to, style: "sync" } }]);
    onSelect({ kind: "edge", id });
  };

  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    pointers.current.delete(event.pointerId);
    if (gesture === null) return;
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
        const groups = gesture.whole
          ? []
          : gesture.ids.flatMap((id) => {
              const group = diagramGroupOnDrop(spec, props.layout, layout, id);
              return group === undefined ? [] : [{ op: "update_node", node: id, group } as const];
            });
        return onEdit([...dragMoves(props.layout, gesture, view.scale), ...groups]);
      }
      case "connect": {
        const other = diagramNodeAt(layout, toDiagramPoint(view, gesture.to));
        if (other === undefined || other === gesture.id) return;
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
        if (rect !== undefined && !isInside(rect, view, viewport)) {
          canvas.setView(centerDiagramView(view, viewport, rectCenter(rect)));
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
    canvas.setView(zoomDiagramView(view, factor, { x: viewport.w / 2, y: viewport.h / 2 }));

  const onWheel = (event: WheelEvent) => {
    const element = event.currentTarget;
    if (!(element instanceof Element)) return;
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
      // Scrolling down (or pinching in) shrinks; one notch is about 100 pixels.
      const factor = Math.min(2, Math.max(0.5, 1 - event.deltaY / 300));
      return canvas.setView(zoomDiagramView(view, factor, placeOf(event, element)));
    }
    if (!props.wheelPans) return;
    event.preventDefault();
    const sideways = event.shiftKey && event.deltaX === 0;
    canvas.setView(
      panDiagramView(view, sideways ? -event.deltaY : -event.deltaX, sideways ? 0 : -event.deltaY),
    );
  };
  // React's own wheel listener is passive, so it could not keep the page from zooming.
  const listenToWheel = (element: HTMLDivElement) => {
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  };

  const dot = DIAGRAM_GRID * eased.view.scale * (eased.view.scale < 0.45 ? 2 : 1);
  const connection =
    gesture?.kind === "connect"
      ? { id: gesture.id, side: gesture.side, to: toDiagramPoint(view, gesture.to) }
      : undefined;
  const over = connection === undefined ? undefined : diagramNodeAt(layout, connection.to);

  return (
    <div ref={listenToWheel} className="absolute inset-0">
      <div
        ref={canvas.observeViewport}
        tabIndex={0}
        role="application"
        aria-label={props.label}
        aria-roledescription={gt`diagram`}
        className={cn(
          "group/canvas absolute inset-0 overflow-hidden outline-none select-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
          props.wheelPans ? "touch-none" : "touch-pan-y",
          gesture?.kind === "pan" || gesture?.kind === "drag"
            ? "cursor-grabbing"
            : gesture?.kind === "connect" || gesture?.kind === "box"
              ? "cursor-crosshair"
              : hovered.kind === "background"
                ? "cursor-grab"
                : "cursor-pointer",
        )}
        style={{
          backgroundImage:
            "radial-gradient(circle, color-mix(in oklab, var(--color-foreground) 14%, transparent) 1px, transparent 1px)",
          backgroundSize: `${dot}px ${dot}px`,
          backgroundPosition: `${eased.view.x}px ${eased.view.y}px`,
        }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={(event) => {
          pointers.current.delete(event.pointerId);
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
        <DiagramParts
          spec={shownSpec}
          layout={eased.layout}
          view={eased.view}
          editable={editable}
          selection={selection}
          hovered={hovered.kind === "background" ? undefined : hovered.id}
          connectingTo={over === connection?.id ? undefined : over}
          connection={connection}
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
        scale={view.scale}
        locked={props.locked}
        onLockedChange={props.onLockedChange}
        onZoom={zoomBy}
        onFit={canvas.fitWhole}
      />
      {props.crowded && viewport.h < 520 ? null : (
        <DiagramMinimap
          spec={shownSpec}
          layout={layout}
          view={view}
          viewport={viewport}
          onCenter={(point) => canvas.setView(centerDiagramView(view, viewport, point))}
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
