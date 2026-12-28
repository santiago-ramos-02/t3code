import {
  DIAGRAM_LIMITS,
  type DiagramChange,
  type DiagramEdge,
  type DiagramGroup,
  type DiagramNode,
  type DiagramSpec,
} from "@t3tools/contracts/diagram";
import {
  type DiagramPath,
  type DiagramPoint,
  type DiagramRect,
  pathArrow,
  pathLabelPoint,
  pathToSvg,
  rectInflate,
} from "@t3tools/shared/diagram/geometry";
import {
  DIAGRAM_GROUP_HEADER,
  DIAGRAM_LABEL_MAX_WIDTH,
  type DiagramLayout,
} from "@t3tools/shared/diagram/layout";
import {
  type DiagramEdgeLook,
  diagramEdgeLook,
  diagramNodeLook,
  isDiagramFlowKind,
  isDiagramNameOnly,
  isDiagramStyleNamed,
} from "@t3tools/shared/diagram/style";
import { diagramTitleLines } from "@t3tools/shared/diagram/text";
import { useGT } from "gt-react";
import { type CSSProperties, memo, type ReactNode, useState } from "react";

import { cn } from "~/lib/utils";

import { type DiagramCamera, isMoving, placeLayer } from "./diagramCamera";
import { DiagramCodeIcon, DiagramInsideIcon } from "./DiagramCodeLink";
import { DIAGRAM_ICON_COMPONENTS } from "./diagramIcons";
import { diagramEdgeStroke, STATUS_DOT_CLASS, useDiagramWords } from "./diagramLook";
import {
  type DiagramFocus,
  type DiagramRename,
  type DiagramSelection,
  selectsNode,
} from "./diagramSelection";

/** Below this zoom only names can be read, so cards show nothing else. */
const DETAIL_ZOOM = 0.35;
/** How far past the diagram a drag stays cheap. */
const DRAG_ROOM = 2000;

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

/** Over the parts that stay, which then share one layer instead of being split around these. */
const DRAGGED = "z-1";

/**
 * Shapes drawn under the cards, on a layer of their own. `reach` is for shapes that change while
 * dragged: a clear backdrop that size keeps what the layer covers the same, or Chrome sorts every
 * layer of the page again each frame. Lines that flow go without, as it makes them dear to repaint.
 */
function DrawnLayer(props: {
  readonly className?: string;
  readonly reach?: DiagramRect | undefined;
  readonly children: ReactNode;
}) {
  const { reach } = props;
  return (
    <svg
      aria-hidden
      className={cn(
        "diagram-drawn pointer-events-none absolute top-0 left-0 size-px overflow-visible",
        props.className,
      )}
    >
      {reach === undefined ? null : (
        <rect x={reach.x} y={reach.y} width={reach.w} height={reach.h} fill="transparent" />
      )}
      {props.children}
    </svg>
  );
}

// Parts are memoized: a drag or a hover renders the canvas, but only the parts it touches change.
const GroupBox = memo(function GroupBox(props: {
  readonly group: DiagramGroup;
  readonly rect: DiagramRect;
  readonly selected: boolean;
  readonly faded: boolean;
}) {
  const { group, rect, selected } = props;
  const box = { x: rect.x, y: rect.y, width: rect.w, height: rect.h, rx: 16 };
  return (
    <g data-tone={group.color ?? "gray"} className={props.faded ? FADED : undefined}>
      {selected ? (
        <rect {...box} className="diagram-part fill-transparent stroke-4 stroke-primary/35" />
      ) : null}
      <rect
        {...box}
        className={cn("diagram-part fill-tone/7", selected ? "stroke-primary" : "stroke-tone/42")}
      />
    </g>
  );
});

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

/** Dashes that travel toward the arrow. */
const isFlowing = ({ style }: DiagramEdge) => style === "async" || style === "data";

/**
 * How much longer dashes are drawn when zoomed out, in doublings, so they stay about their own size
 * on screen: thousands of 2px ones cannot be told apart, and cost too much to redraw as they flow.
 */
const dashStretch = (scale: number) => 2 ** Math.max(0, Math.round(-Math.log2(scale)));

const dashOf = ({ dash }: DiagramEdgeLook, stretch: number) =>
  dash?.map((length) => length * stretch).join(" ");

function flowOf({ dash = [0, 0] }: DiagramEdgeLook, stretch: number): CSSProperties {
  return { "--diagram-dash": `${-(dash[0] + dash[1]) * stretch}px` } as CSSProperties;
}

/** On the stroke: fading the element would draw flowing lines twice every frame. */
const LINE_FADED = 0.3;

/** All flowing edges that look the same, as one path: each animated element costs every frame. */
const FlowingLines = memo(function FlowingLines(props: {
  readonly look: DiagramEdgeLook;
  readonly stretch: number;
  readonly lines: string;
  readonly arrows: string;
  readonly faded: boolean;
}) {
  const { look, stretch } = props;
  return (
    <g
      data-tone={look.color}
      fill="none"
      strokeLinejoin="round"
      strokeWidth={look.width}
      strokeOpacity={props.faded ? LINE_FADED : undefined}
      className="stroke-tone"
    >
      <path
        d={props.lines}
        strokeDasharray={dashOf(look, stretch)}
        className="diagram-edge-flow"
        style={flowOf(look, stretch)}
      />
      <path d={props.arrows} />
    </g>
  );
});

const EdgeLine = memo(function EdgeLine(props: {
  readonly edge: DiagramEdge;
  readonly path: DiagramPath;
  readonly stretch: number;
  readonly selected: boolean;
  readonly hovered: boolean;
  readonly faded: boolean;
}) {
  const { edge, path, stretch, selected, hovered } = props;
  const look = diagramEdgeLook(edge);
  const flows = isFlowing(edge);
  return (
    <g
      data-tone={look.color}
      fill="none"
      strokeLinejoin="round"
      className={cn(
        diagramEdgeStroke(edge),
        hovered && "stroke-foreground",
        selected && "stroke-primary",
      )}
      strokeWidth={look.width + (selected || hovered ? 0.75 : 0)}
      strokeOpacity={props.faded && !hovered ? LINE_FADED : undefined}
    >
      <path
        d={pathToSvg(path)}
        strokeDasharray={dashOf(look, stretch)}
        className={flows ? "diagram-edge-flow" : undefined}
        style={flows ? flowOf(look, stretch) : undefined}
      />
      {look.arrow ? <path d={pathArrow(path)} /> : null}
    </g>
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
}

const fades = (edge: DiagramEdge, focus: DiagramFocus | undefined) =>
  focus !== undefined && !focus.edges.has(edge.id);

function EdgeLines(props: EdgesProps & { readonly stretch: number }) {
  return props.edges.map((edge) => {
    const path = props.layout.edges.get(edge.id);
    return path === undefined ? null : (
      <EdgeLine
        key={edge.id}
        edge={edge}
        path={path}
        stretch={props.stretch}
        selected={props.selected === edge.id}
        hovered={props.hovered === edge.id}
        faded={fades(edge, props.focus)}
      />
    );
  });
}

/** Flowing lines on a layer of their own, so repainting them never repaints the others. */
const SteadyLines = memo(function SteadyLines(props: EdgesProps & { readonly stretch: number }) {
  const { edges, layout, stretch, selected, hovered, focus } = props;
  const together = (edge: DiagramEdge) =>
    isFlowing(edge) && edge.id !== selected && edge.id !== hovered;
  const lookKey = (edge: DiagramEdge) =>
    `${edge.style} ${diagramEdgeLook(edge).color} ${fades(edge, focus)}`;
  const flowing = edges.filter(together);
  return (
    <>
      <DrawnLayer className="diagram-lines">
        {Array.from(new Map(flowing.map((edge) => [lookKey(edge), edge])), ([key, sample]) => {
          const paths = flowing.flatMap((edge) => {
            const path = lookKey(edge) === key ? layout.edges.get(edge.id) : undefined;
            return path === undefined ? [] : [path];
          });
          return (
            <FlowingLines
              key={key}
              look={diagramEdgeLook(sample)}
              stretch={stretch}
              lines={paths.map(pathToSvg).join("")}
              arrows={paths.map(pathArrow).join("")}
              faded={fades(sample, focus)}
            />
          );
        })}
      </DrawnLayer>
      <DrawnLayer className="diagram-lines">
        <EdgeLines {...props} edges={edges.filter((edge) => !together(edge))} />
      </DrawnLayer>
    </>
  );
});

const EdgeLabels = memo(function EdgeLabels(
  props: EdgesProps & {
    readonly dragged: boolean;
    readonly renaming: DiagramRename | null;
    readonly onRenamed: (change: DiagramChange | undefined) => void;
  },
) {
  const { layout } = props;
  const { styles } = useDiagramWords();
  return props.edges.map((edge) => {
    const path = layout.edges.get(edge.id);
    return path === undefined ? null : (
      <EdgeLabel
        key={edge.id}
        edge={edge}
        at={layout.labels.get(edge.id) ?? pathLabelPoint(path)}
        dragged={props.dragged}
        caption={isDiagramStyleNamed(edge.style) ? styles[edge.style].toLowerCase() : undefined}
        selected={props.selected === edge.id}
        hovered={props.hovered === edge.id}
        faded={fades(edge, props.focus)}
        renaming={isRenaming(props.renaming, "edge", edge.id)}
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

/** Groups, edges, cards and labels, in diagram units under one transform the camera moves. */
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
  /** The zoom the canvas last rested at, for how much a card shows. */
  readonly scale: number;
  readonly editable: boolean;
  readonly selection: DiagramSelection;
  /** The parts that stay as they are while the others fade. */
  readonly focus: DiagramFocus | undefined;
  /** The id of the part under the pointer. */
  readonly hovered: string | undefined;
  readonly connection:
    | { readonly id: string; readonly side: "in" | "out"; readonly to: DiagramPoint }
    | undefined;
  /** The node a connection would end at. */
  readonly connectingTo: string | undefined;
  readonly renaming: DiagramRename | null;
  readonly onRenamed: (change: DiagramChange | undefined) => void;
}) {
  const { spec, layout, still, moving, camera, selection, focus, hovered, connection, renaming } =
    props;
  const leftRight = spec.direction === "LR";
  const origin = connection === undefined ? undefined : layout.nodes.get(connection.id);
  const from =
    origin === undefined || connection === undefined
      ? undefined
      : handlePoint(origin, connection.side, leftRight);
  const selectedEdge = selection.kind === "edge" ? selection.id : undefined;
  const detail = props.scale >= DETAIL_ZOOM;
  const stretch = dashStretch(props.scale);
  const reach = moving.length === 0 ? undefined : rectInflate(still.bounds, DRAG_ROOM);
  const fadedGroup = (id: string) =>
    focus !== undefined &&
    !(selection.kind === "group" && selection.id === id) &&
    !spec.nodes.some((node) => node.group === id && focus.nodes.has(node.id));
  const steadyEdges = spec.edges.filter((edge) => !touches(edge, moving));
  const movingEdges = spec.edges.filter((edge) => touches(edge, moving));
  return (
    <div className="absolute top-0 left-0">
      <div
        ref={(element) => (element === null ? undefined : watchParts(element, camera))}
        className="diagram-parts absolute top-0 left-0 origin-top-left"
      >
        <DrawnLayer reach={reach}>
          {spec.groups.map((group) => {
            const rect = layout.groups.get(group.id);
            return rect === undefined ? null : (
              <GroupBox
                key={group.id}
                group={group}
                rect={rect}
                selected={selection.kind === "group" && selection.id === group.id}
                faded={fadedGroup(group.id)}
              />
            );
          })}
        </DrawnLayer>
        {spec.groups.map((group) => {
          const rect = layout.groups.get(group.id);
          const before = still.groups.get(group.id);
          return rect === undefined ? null : (
            <GroupHeader
              key={group.id}
              group={group}
              rect={rect}
              width={before?.w ?? rect.w}
              dragged={before !== rect}
              faded={fadedGroup(group.id)}
              renaming={isRenaming(renaming, "group", group.id)}
              onRenamed={props.onRenamed}
            />
          );
        })}
        <SteadyLines
          edges={steadyEdges}
          layout={still}
          stretch={stretch}
          selected={selectedEdge}
          hovered={hovered}
          focus={focus}
        />
        <DrawnLayer className="diagram-lines" reach={reach}>
          <EdgeLines
            edges={movingEdges}
            layout={layout}
            stretch={stretch}
            selected={selectedEdge}
            hovered={hovered}
            focus={focus}
          />
          {from === undefined || connection === undefined ? null : (
            <path
              d={`M${from.x} ${from.y}L${connection.to.x} ${connection.to.y}`}
              strokeDasharray="5 4"
              strokeWidth={1.5}
              fill="none"
              className="stroke-primary"
            />
          )}
        </DrawnLayer>
        {spec.nodes.map((node) => {
          const rect = layout.nodes.get(node.id);
          return rect === undefined ? null : (
            <NodeCard
              key={node.id}
              node={node}
              nested={props.nested.has(node.id)}
              rect={rect}
              dragged={still.nodes.get(node.id) !== rect}
              leftRight={leftRight}
              detail={detail}
              editable={props.editable}
              selected={selectsNode(selection, node.id)}
              hovered={hovered === node.id}
              faded={focus !== undefined && !focus.nodes.has(node.id)}
              target={props.connectingTo === node.id}
              renaming={isRenaming(renaming, "node", node.id)}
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
              renaming={renaming}
              onRenamed={props.onRenamed}
            />
          </>
        ) : null}
      </div>
    </div>
  );
}
