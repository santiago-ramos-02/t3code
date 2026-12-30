import {
  DIAGRAM_LIMITS,
  type DiagramChange,
  type DiagramEdge,
  type DiagramGroup,
  type DiagramNode,
  type DiagramSpec,
} from "@t3tools/contracts/diagram";
import {
  type DiagramPoint,
  type DiagramRect,
  pathLabelPoint,
  rectAround,
  rectInflate,
  rectsIntersect,
} from "@t3tools/shared/diagram/geometry";
import {
  DIAGRAM_GROUP_HEADER,
  DIAGRAM_LABEL_MAX_WIDTH,
  type DiagramLayout,
} from "@t3tools/shared/diagram/layout";
import {
  diagramNodeLook,
  isDiagramFlowKind,
  isDiagramNameOnly,
  isDiagramStyleNamed,
} from "@t3tools/shared/diagram/style";
import { diagramTitleLines } from "@t3tools/shared/diagram/text";
import { type DiagramViewport, visibleDiagramRect } from "@t3tools/shared/diagram/view";
import { useGT } from "gt-react";
import { memo, useState, useSyncExternalStore } from "react";

import { cn } from "~/lib/utils";

import { type DiagramCamera, isMoving, placeLayer } from "./diagramCamera";
import { DiagramCodeIcon, DiagramInsideIcon } from "./DiagramCodeLink";
import { DIAGRAM_ICON_COMPONENTS } from "./diagramIcons";
import { STATUS_DOT_CLASS, useDiagramWords } from "./diagramLook";
import {
  type DiagramFocus,
  type DiagramRename,
  type DiagramSelection,
  focusLeavesGroup,
  selectsNode,
} from "./diagramSelection";

/** Below this zoom only names can be read, so cards show nothing else. */
const DETAIL_ZOOM = 0.35;
/** Cards come onto the page this many pixels before they come into view. */
const PARTS_ROOM = 256;
/** They come and go in squares of about this many pixels, so moving a little changes nothing. */
const PARTS_TILE = 512;

const isRenaming = (renaming: DiagramRename | null, kind: DiagramRename["kind"], id: string) =>
  renaming?.kind === kind && renaming.id === id;

function focusAndSelect(element: HTMLInputElement | null) {
  element?.focus({ preventScroll: true });
  element?.select();
}

/** Takes the new name on Enter or when left; Escape keeps the old one. */
function RenameField(props: {
  readonly name: string;
  readonly className: string;
  readonly onDone: (name: string | undefined) => void;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState(props.name);
  const [done, setDone] = useState(false);
  const finish = (name: string | undefined) => {
    if (done) return;
    setDone(true);
    props.onDone(name === props.name ? undefined : name);
  };
  return (
    <input
      ref={focusAndSelect}
      aria-label={gt`Name`}
      dir="auto"
      value={draft}
      maxLength={DIAGRAM_LIMITS.label}
      className={cn(
        "min-w-0 cursor-text rounded-sm bg-background text-foreground outline-none ring-2 ring-ring select-text",
        props.className,
      )}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => finish(draft)}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.nativeEvent.isComposing) return;
        if (event.key !== "Enter" && event.key !== "Escape") return;
        event.preventDefault();
        const canvas = event.currentTarget.closest<HTMLElement>("[role=application]");
        finish(event.key === "Enter" ? draft : undefined);
        canvas?.focus({ preventScroll: true });
      }}
    />
  );
}

/** Puts a part in its place; `dragged` ones move every frame. */
const placed = (transform: string, dragged: boolean) => (element: HTMLElement | null) =>
  element === null ? undefined : placeLayer(element, transform, dragged);

/** Parts the selection has nothing to do with. */
const FADED = "opacity-35";

/**
 * Over the parts that stay, which then share one layer instead of being split around these. The hint
 * keeps their pixels: without it Chrome draws each again whenever it lands between two of them.
 */
const DRAGGED = "z-1 will-change-transform";

// Parts are memoized: a drag or a hover renders the canvas, but only the parts it touches change.
const GroupHeader = memo(function GroupHeader(props: {
  readonly group: DiagramGroup;
  readonly rect: DiagramRect;
  readonly width: number;
  readonly dragged: boolean;
  readonly faded: boolean;
  readonly renaming: boolean;
  readonly onRenamed: (change: DiagramChange | undefined) => void;
}) {
  const { group, rect } = props;
  return (
    <div
      ref={placed(`translate(${rect.x}px, ${rect.y}px)`, props.dragged)}
      data-tone={group.color ?? "gray"}
      data-diagram-part="group"
      data-diagram-id={group.id}
      className={cn(
        "diagram-part absolute top-0 left-0 flex cursor-pointer items-center px-2.5 pt-1.5",
        props.dragged && DRAGGED,
        props.faded && FADED,
      )}
      style={{ width: props.width, height: DIAGRAM_GROUP_HEADER }}
    >
      {props.renaming ? (
        <RenameField
          name={group.label}
          className="h-5 w-40 px-1.5 font-semibold text-3xs"
          onDone={(label) =>
            props.onRenamed(
              label === undefined ? undefined : { op: "update_group", group: group.id, label },
            )
          }
        />
      ) : (
        <span
          dir="auto"
          className="truncate rounded-md border border-tone/40 bg-tone-tag px-1.5 py-0.5 font-semibold text-3xs text-tone-text uppercase leading-3 tracking-wide"
        >
          {group.label}
        </span>
      )}
    </div>
  );
});

const EdgeLabel = memo(function EdgeLabel(props: {
  readonly edge: DiagramEdge;
  readonly at: DiagramPoint;
  readonly dragged: boolean;
  readonly caption: string | undefined;
  readonly selected: boolean;
  readonly hovered: boolean;
  readonly faded: boolean;
  readonly renaming: boolean;
  readonly onRenamed: (change: DiagramChange | undefined) => void;
}) {
  const { edge, at } = props;
  if (!props.renaming && edge.label === undefined) return null;
  return (
    <div
      ref={placed(`translate(${at.x}px, ${at.y}px) translate(-50%, -50%)`, props.dragged)}
      data-diagram-part="edge"
      data-diagram-id={edge.id}
      className={cn(
        "diagram-part absolute top-0 left-0 cursor-pointer rounded-md border bg-background px-1.5 py-px text-center text-2xs text-foreground/82 leading-3.5",
        props.dragged && DRAGGED,
        props.faded && !props.hovered && FADED,
        props.hovered && "border-foreground/40",
        props.selected && "border-primary ring-2 ring-primary/35",
      )}
      style={{ maxWidth: DIAGRAM_LABEL_MAX_WIDTH, width: "max-content" }}
    >
      {props.renaming ? (
        <RenameField
          name={edge.label ?? ""}
          className="w-32 px-1 text-center"
          onDone={(label) =>
            props.onRenamed(
              label === undefined
                ? undefined
                : { op: "update_edge", edge: edge.id, label: label.trim() === "" ? null : label },
            )
          }
        />
      ) : (
        <span dir="auto" className="line-clamp-2">
          {edge.label}
        </span>
      )}
      {props.caption === undefined || props.renaming ? null : (
        <span className="block font-mono text-4xs text-muted-foreground leading-3">
          {props.caption}
        </span>
      )}
    </div>
  );
});

/** Whether an edge follows the nodes being dragged. */
const touches = (edge: DiagramEdge, moving: ReadonlyArray<string>) =>
  moving.includes(edge.from) || moving.includes(edge.to);

interface EdgesProps {
  readonly edges: ReadonlyArray<DiagramEdge>;
  readonly layout: DiagramLayout;
  readonly selected: string | undefined;
  readonly hovered: string | undefined;
  readonly focus: DiagramFocus | undefined;
  readonly area: DiagramRect;
}

/** A label is never larger than this. */
const LABEL_ROOM = DIAGRAM_LABEL_MAX_WIDTH + 40;

const fades = (edge: DiagramEdge, focus: DiagramFocus | undefined) =>
  focus !== undefined && !focus.edges.has(edge.id);

const EdgeLabels = memo(function EdgeLabels(
  props: EdgesProps & {
    readonly dragged: boolean;
    readonly renaming: DiagramRename | null;
    readonly onRenamed: (change: DiagramChange | undefined) => void;
  },
) {
  const { layout, area } = props;
  const { styles } = useDiagramWords();
  return props.edges.map((edge) => {
    const path = layout.edges.get(edge.id);
    if (path === undefined) return null;
    const at = layout.labels.get(edge.id) ?? pathLabelPoint(path);
    const renamed = isRenaming(props.renaming, "edge", edge.id);
    if (!renamed && !rectsIntersect(rectAround(at, LABEL_ROOM, LABEL_ROOM), area)) return null;
    return (
      <EdgeLabel
        key={edge.id}
        edge={edge}
        at={at}
        dragged={props.dragged}
        caption={isDiagramStyleNamed(edge.style) ? styles[edge.style].toLowerCase() : undefined}
        selected={props.selected === edge.id}
        hovered={props.hovered === edge.id}
        faded={fades(edge, props.focus)}
        renaming={renamed}
        onRenamed={props.onRenamed}
      />
    );
  });
});

/** About how many characters of the title fit beside the links and the status dot. */
function titleWidth(node: DiagramNode, nested: boolean): number {
  return (
    19 - (node.ref === undefined ? 0 : 3) - (nested ? 3 : 0) - (node.status === undefined ? 0 : 2)
  );
}

const NodeCard = memo(function NodeCard(props: {
  readonly node: DiagramNode;
  /** Has a diagram inside. */
  readonly nested: boolean;
  readonly rect: DiagramRect;
  readonly dragged: boolean;
  readonly leftRight: boolean;
  readonly detail: boolean;
  readonly editable: boolean;
  readonly selected: boolean;
  readonly hovered: boolean;
  readonly faded: boolean;
  readonly target: boolean;
  readonly renaming: boolean;
  readonly onRenamed: (change: DiagramChange | undefined) => void;
}) {
  const { node, rect, detail } = props;
  const { kinds, statuses } = useDiagramWords();
  const look = diagramNodeLook(node);
  const Icon = DIAGRAM_ICON_COMPONENTS[look.icon];
  const flat = node.kind === "note" || node.kind === "external";
  const nameOnly = isDiagramNameOnly(node);
  const flow = isDiagramFlowKind(node.kind);
  const handles = props.editable && (props.hovered || props.selected);
  return (
    <div
      ref={placed(`translate(${rect.x}px, ${rect.y}px)`, props.dragged)}
      data-tone={look.color}
      data-diagram-part="node"
      data-diagram-id={node.id}
      className={cn(
        "diagram-part absolute top-0 left-0 flex cursor-pointer flex-col border bg-tone-card py-2",
        node.kind === "state" ? "rounded-3xl px-4" : "rounded-xl px-3",
        props.dragged && DRAGGED,
        !flat && "shadow-md/10",
        node.status === "risk" ? "border-destructive/70" : "border-tone/55",
        node.status === "planned" && "border-dashed",
        node.status === "deprecated" && "opacity-55",
        props.faded && !props.hovered && FADED,
        props.hovered && "bg-tone-card-hover",
        props.selected && "ring-2 ring-primary/50 ring-offset-2 ring-offset-background",
        props.target && "ring-2 ring-primary",
        props.editable && "touch-none",
      )}
      style={{ width: rect.w, height: rect.h }}
    >
      <div className={cn("flex min-w-0 items-center gap-2", (!detail || nameOnly) && "h-full")}>
        <span
          className={cn(
            "flex shrink-0 items-center justify-center bg-tone text-white",
            node.kind === "decision"
              ? "mx-0.5 size-5.5 rotate-45 rounded-md"
              : "size-6.5 rounded-lg",
          )}
        >
          <Icon className={cn("size-4", node.kind === "decision" && "-rotate-45")} />
        </span>
        {props.renaming ? (
          <RenameField
            name={node.label}
            className="h-6 flex-1 px-1.5 font-semibold text-sm"
            onDone={(label) =>
              props.onRenamed(
                label === undefined ? undefined : { op: "update_node", node: node.id, label },
              )
            }
          />
        ) : (
          <span
            dir="auto"
            className={cn(
              "min-w-0 flex-1 font-semibold text-foreground",
              "wrap-anywhere",
              nameOnly && detail ? "line-clamp-4" : "line-clamp-2",
              detail ? "text-sm leading-4" : "text-xl leading-6",
            )}
          >
            {node.label}
          </span>
        )}
        {props.nested && detail ? <DiagramInsideIcon node={node.id} /> : null}
        {node.ref !== undefined && detail ? <DiagramCodeIcon codeRef={node.ref} /> : null}
        {node.status !== undefined ? (
          <span
            role="img"
            aria-label={statuses[node.status]}
            className={cn("size-2 shrink-0 rounded-full", STATUS_DOT_CLASS[node.status])}
          />
        ) : null}
      </div>
      {detail && !nameOnly ? (
        <>
          <div className="mt-1 min-h-0 flex-1">
            <p
              dir="auto"
              className={cn(
                // Whole lines only, also where the title wraps sooner than its length suggests.
                "max-h-[round(down,100%,0.875rem)] text-2xs text-foreground/75 leading-3.5",
                diagramTitleLines(node, titleWidth(node, props.nested)).length > 1
                  ? "line-clamp-1"
                  : "line-clamp-2",
                node.kind === "note" && "italic",
              )}
            >
              {node.description}
            </p>
          </div>
          <p className="truncate font-mono text-3xs text-foreground/60 leading-3">
            {flow ? null : <span className="uppercase">{kinds[node.kind]}</span>}
            {flow || node.tech === undefined ? node.tech : ` · ${node.tech}`}
          </p>
        </>
      ) : null}
      {handles
        ? (["in", "out"] as const).map((side) => (
            <span
              key={side}
              data-diagram-part={side}
              data-diagram-id={node.id}
              className={cn(
                "absolute flex size-5 cursor-crosshair items-center justify-center after:size-2.5 after:rounded-full after:border-2 after:border-background after:bg-primary",
                // Margins, not transforms, which would sort the page's layers again on every hover.
                props.leftRight ? "top-1/2 -mt-2.5" : "left-1/2 -ml-2.5",
                props.leftRight
                  ? side === "in"
                    ? "-left-2.5"
                    : "-right-2.5"
                  : side === "in"
                    ? "-top-2.5"
                    : "-bottom-2.5",
              )}
            />
          ))
        : null}
    </div>
  );
});

/** Where a connection is drawn from, on the side its handle sits. */
export function handlePoint(
  rect: DiagramRect,
  side: "in" | "out",
  leftRight: boolean,
): DiagramPoint {
  const far = side === "out" ? 1 : 0;
  return leftRight
    ? { x: rect.x + rect.w * far, y: rect.y + rect.h / 2 }
    : { x: rect.x + rect.w / 2, y: rect.y + rect.h * far };
}

/** Zooming out this far draws the parts again, smaller. */
const REDRAW_RATIO = 2;

/**
 * Moves the parts without drawing them again: Chrome keeps a layer's pixels while a transform
 * around it animates, so the wrapper runs an animation nobody can see. Those pixels are let go
 * each time the zoom halves, or a large diagram fills the graphics memory and the app goes blank
 * in places. `will-change: transform` cannot do this, as it never keeps fewer than at full size.
 */
function watchParts(element: HTMLDivElement, camera: DiagramCamera) {
  let keeper: Animation | undefined;
  let drawnAt = 0;
  const redraw = (scale: number) => {
    keeper?.cancel();
    keeper = undefined;
    drawnAt = scale;
  };
  const stop = camera.watch(({ x, y, scale }, motion) => {
    if (element.dataset.motion !== motion) element.dataset.motion = motion;
    const moves = isMoving(motion);
    if (!moves || scale * REDRAW_RATIO < drawnAt) redraw(scale);
    else {
      keeper ??= element.parentElement?.animate(
        { transform: ["translateX(0)", "translateX(0.01px)"] },
        { duration: 1e7 },
      );
      // Zooming in, Chrome draws them larger by itself.
      drawnAt = Math.max(drawnAt, scale);
    }
    placeLayer(element, `translate(${x}px, ${y}px) scale(${scale})`, moves);
  });
  return () => {
    stop();
    keeper?.cancel();
  };
}

/**
 * The part of the diagram whose cards are on the page: a little more than the canvas shows. Chrome
 * sorts everything on the page again for each hover and click, so a large diagram's far cards would
 * slow down the near ones.
 */
function usePlacedArea(camera: DiagramCamera, viewport: DiagramViewport): DiagramRect {
  // Text, as a snapshot must stay equal to itself while the area is the same.
  const area = useSyncExternalStore(camera.watch, () => {
    const view = camera.view();
    const tile = PARTS_TILE * 2 ** Math.ceil(-Math.log2(view.scale));
    const { x, y, w, h } = rectInflate(visibleDiagramRect(view, viewport), PARTS_ROOM / view.scale);
    const left = Math.floor(x / tile) * tile;
    const top = Math.floor(y / tile) * tile;
    const right = Math.ceil((x + w) / tile) * tile;
    const bottom = Math.ceil((y + h) / tile) * tile;
    return [left, top, right - left, bottom - top].join(" ");
  });
  const [x = 0, y = 0, w = 0, h = 0] = area.split(" ").map(Number);
  return { x, y, w, h };
}

/** Group names, cards and labels, in diagram units under one transform the camera moves. */
export function DiagramParts(props: {
  readonly spec: DiagramSpec;
  /** The nodes with a diagram inside. */
  readonly nested: ReadonlySet<string>;
  readonly layout: DiagramLayout;
  /** The layout a drag started from, where everything that does not move still is. */
  readonly still: DiagramLayout;
  /** The nodes being dragged. */
  readonly moving: ReadonlyArray<string>;
  readonly camera: DiagramCamera;
  readonly viewport: DiagramViewport;
  /** The zoom the canvas last rested at, for how much a card shows. */
  readonly scale: number;
  readonly editable: boolean;
  readonly selection: DiagramSelection;
  /** The parts that stay as they are while the others fade. */
  readonly focus: DiagramFocus | undefined;
  /** The id of the part under the pointer. */
  readonly hovered: string | undefined;
  /** The node a connection would end at. */
  readonly connectingTo: string | undefined;
  readonly renaming: DiagramRename | null;
  readonly onRenamed: (change: DiagramChange | undefined) => void;
}) {
  const { spec, layout, still, moving, camera, selection, focus, hovered, renaming } = props;
  const leftRight = spec.direction === "LR";
  const placedArea = usePlacedArea(camera, props.viewport);
  const selectedEdge = selection.kind === "edge" ? selection.id : undefined;
  const detail = props.scale >= DETAIL_ZOOM;
  const selectedGroup = selection.kind === "group" ? selection.id : undefined;
  const near = (rect: DiagramRect) => rectsIntersect(rect, placedArea);
  const steadyEdges = spec.edges.filter((edge) => !touches(edge, moving));
  const movingEdges = spec.edges.filter((edge) => touches(edge, moving));
  return (
    <div className="absolute top-0 left-0">
      <div
        ref={(element) => (element === null ? undefined : watchParts(element, camera))}
        className="diagram-parts absolute top-0 left-0 origin-top-left"
      >
        {spec.groups.map((group) => {
          const rect = layout.groups.get(group.id);
          const before = still.groups.get(group.id);
          const renamed = isRenaming(renaming, "group", group.id);
          return rect === undefined ||
            !(renamed || near({ ...rect, h: DIAGRAM_GROUP_HEADER })) ? null : (
            <GroupHeader
              key={group.id}
              group={group}
              rect={rect}
              width={before?.w ?? rect.w}
              dragged={before !== rect}
              faded={focusLeavesGroup(focus, spec, group.id, selectedGroup)}
              renaming={renamed}
              onRenamed={props.onRenamed}
            />
          );
        })}
        {spec.nodes.map((node) => {
          const rect = layout.nodes.get(node.id);
          const dragged = still.nodes.get(node.id) !== rect;
          const renamed = isRenaming(renaming, "node", node.id);
          return rect === undefined || !(dragged || renamed || near(rect)) ? null : (
            <NodeCard
              key={node.id}
              node={node}
              nested={props.nested.has(node.id)}
              rect={rect}
              dragged={dragged}
              leftRight={leftRight}
              detail={detail}
              editable={props.editable}
              selected={selectsNode(selection, node.id)}
              hovered={hovered === node.id}
              faded={focus !== undefined && !focus.nodes.has(node.id)}
              target={props.connectingTo === node.id}
              renaming={renamed}
              onRenamed={props.onRenamed}
            />
          );
        })}
        {detail ? (
          <>
            <EdgeLabels
              edges={steadyEdges}
              layout={still}
              dragged={false}
              selected={selectedEdge}
              hovered={hovered}
              focus={focus}
              area={placedArea}
              renaming={renaming}
              onRenamed={props.onRenamed}
            />
            <EdgeLabels
              edges={movingEdges}
              layout={layout}
              dragged
              selected={selectedEdge}
              hovered={hovered}
              focus={focus}
              area={placedArea}
              renaming={renaming}
              onRenamed={props.onRenamed}
            />
          </>
        ) : null}
      </div>
    </div>
  );
}
