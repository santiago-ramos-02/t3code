import {
  DIAGRAM_LIMITS,
  type DiagramChange,
  type DiagramEdge,
  type DiagramGroup,
  type DiagramNode,
  type DiagramSpec,
} from "@t3tools/contracts";
import {
  type DiagramPath,
  type DiagramPoint,
  type DiagramRect,
  pathEnd,
  pathEndDirection,
  pathLabelPoint,
  pathToSvg,
} from "@t3tools/shared/diagram/geometry";
import {
  DIAGRAM_GROUP_HEADER,
  DIAGRAM_LABEL_MAX_WIDTH,
  type DiagramLayout,
} from "@t3tools/shared/diagram/layout";
import { diagramEdgeLook, diagramNodeLook } from "@t3tools/shared/diagram/style";
import type { DiagramView } from "@t3tools/shared/diagram/view";
import { useGT } from "gt-react";
import { FileCodeIcon } from "lucide-react";
import { type CSSProperties, useState } from "react";

import { cn } from "~/lib/utils";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";

import { DIAGRAM_ICON_COMPONENTS } from "./diagramIcons";
import { STATUS_DOT_CLASS, useDiagramWords } from "./diagramLook";
import { type DiagramRename, type DiagramSelection, selectsNode } from "./diagramSelection";

const ARROW_LENGTH = 8;
const ARROW_HALF = 4.5;
/** Below this zoom only names can be read, so cards show nothing else. */
const DETAIL_ZOOM = 0.35;

const isRenaming = (renaming: DiagramRename | null, kind: DiagramRename["kind"], id: string) =>
  renaming?.kind === kind && renaming.id === id;

function arrowHead(path: DiagramPath): string {
  const tip = pathEnd(path);
  const { x, y } = pathEndDirection(path);
  const back = { x: tip.x - x * ARROW_LENGTH, y: tip.y - y * ARROW_LENGTH };
  return `M${back.x - y * ARROW_HALF} ${back.y + x * ARROW_HALF}L${tip.x} ${tip.y}L${back.x + y * ARROW_HALF} ${back.y - x * ARROW_HALF}`;
}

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

function GroupBox(props: {
  readonly group: DiagramGroup;
  readonly rect: DiagramRect;
  readonly selected: boolean;
  readonly renaming: boolean;
  readonly onRenamed: (change: DiagramChange | undefined) => void;
}) {
  const { group, rect } = props;
  return (
    <div
      data-tone={group.color ?? "gray"}
      className={cn(
        "absolute top-0 left-0 rounded-2xl border border-tone/42 bg-tone/7",
        props.selected && "border-primary ring-2 ring-primary/35",
      )}
      style={{ transform: `translate(${rect.x}px, ${rect.y}px)`, width: rect.w, height: rect.h }}
    >
      <div
        data-diagram-part="group"
        data-diagram-id={group.id}
        className="flex max-w-full items-center px-2.5 pt-1.5"
        style={{ height: DIAGRAM_GROUP_HEADER }}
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
    </div>
  );
}

function EdgeLine(props: {
  readonly edge: DiagramEdge;
  readonly path: DiagramPath;
  readonly selected: boolean;
  readonly hovered: boolean;
}) {
  const { edge, path, selected, hovered } = props;
  const look = diagramEdgeLook(edge);
  const flows = edge.style === "async" || edge.style === "data";
  const dash = flows && look.dash !== undefined ? look.dash[0] + look.dash[1] : undefined;
  return (
    <g
      data-tone={look.color}
      fill="none"
      strokeLinejoin="round"
      className={cn(
        look.color === undefined
          ? edge.style === "dependency"
            ? "stroke-muted-foreground/60"
            : "stroke-muted-foreground/85"
          : "stroke-tone",
        hovered && "stroke-foreground",
        selected && "stroke-primary",
      )}
      strokeWidth={look.width + (selected || hovered ? 0.75 : 0)}
    >
      <path
        d={pathToSvg(path)}
        strokeDasharray={look.dash?.join(" ")}
        className={dash === undefined ? undefined : "diagram-edge-flow"}
        style={
          dash === undefined ? undefined : ({ "--diagram-dash": `${-dash}px` } as CSSProperties)
        }
      />
      <path d={arrowHead(path)} />
    </g>
  );
}

function EdgeLabel(props: {
  readonly edge: DiagramEdge;
  readonly at: DiagramPoint;
  readonly caption: string | undefined;
  readonly selected: boolean;
  readonly hovered: boolean;
  readonly renaming: boolean;
  readonly onRenamed: (change: DiagramChange | undefined) => void;
}) {
  const { edge, at } = props;
  if (!props.renaming && edge.label === undefined) return null;
  return (
    <div
      data-diagram-part="edge"
      data-diagram-id={edge.id}
      className={cn(
        "absolute top-0 left-0 rounded-md border bg-background px-1.5 py-px text-center text-2xs text-foreground/82 leading-3.5",
        props.hovered && "border-foreground/40",
        props.selected && "border-primary ring-2 ring-primary/35",
      )}
      style={{
        transform: `translate(${at.x}px, ${at.y}px) translate(-50%, -50%)`,
        maxWidth: DIAGRAM_LABEL_MAX_WIDTH,
        width: "max-content",
      }}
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
}

function NodeCard(props: {
  readonly node: DiagramNode;
  readonly rect: DiagramRect;
  readonly leftRight: boolean;
  readonly detail: boolean;
  readonly editable: boolean;
  readonly selected: boolean;
  readonly hovered: boolean;
  readonly target: boolean;
  readonly renaming: boolean;
  readonly onRenamed: (change: DiagramChange | undefined) => void;
}) {
  const { node, rect, detail } = props;
  const { kinds, statuses } = useDiagramWords();
  const look = diagramNodeLook(node);
  const Icon = DIAGRAM_ICON_COMPONENTS[look.icon];
  const flat = node.kind === "note" || node.kind === "external";
  const handles = props.editable && (props.hovered || props.selected);
  return (
    <div
      data-tone={look.color}
      data-diagram-part="node"
      data-diagram-id={node.id}
      className={cn(
        "absolute top-0 left-0 flex flex-col rounded-xl border bg-tone-card px-3 py-2",
        !flat && "shadow-md/10",
        node.status === "risk" ? "border-destructive/70" : "border-tone/55",
        node.status === "planned" && "border-dashed",
        node.status === "deprecated" && "opacity-55",
        props.hovered && "bg-tone-card-hover",
        props.selected && "ring-2 ring-primary/50 ring-offset-2 ring-offset-background",
        props.target && "ring-2 ring-primary",
        props.editable && "touch-none",
      )}
      style={{ transform: `translate(${rect.x}px, ${rect.y}px)`, width: rect.w, height: rect.h }}
    >
      <div className={cn("flex min-w-0 items-center gap-2", !detail && "h-full")}>
        <span className="flex size-6.5 shrink-0 items-center justify-center rounded-lg bg-tone text-white">
          <Icon className="size-4" />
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
              detail ? "truncate text-sm" : "line-clamp-2 text-xl leading-6",
            )}
          >
            {node.label}
          </span>
        )}
        {node.ref !== undefined && detail ? (
          <FileCodeIcon className="size-3 shrink-0 text-muted-foreground" />
        ) : null}
        {node.status !== undefined ? (
          <span
            role="img"
            aria-label={statuses[node.status]}
            className={cn("size-2 shrink-0 rounded-full", STATUS_DOT_CLASS[node.status])}
          />
        ) : null}
      </div>
      {detail ? (
        <>
          <p
            dir="auto"
            className={cn(
              "mt-1 line-clamp-2 min-h-0 flex-1 text-2xs text-foreground/75 leading-3.5",
              node.kind === "note" && "italic",
            )}
          >
            {node.description}
          </p>
          <p className="truncate font-mono text-3xs text-foreground/60 leading-3">
            <span className="uppercase">{kinds[node.kind]}</span>
            {node.tech === undefined ? null : ` · ${node.tech}`}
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
                props.leftRight ? "top-1/2 -translate-y-1/2" : "left-1/2 -translate-x-1/2",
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
}

/** Where a connection is drawn from, on the side its handle sits. */
function handlePoint(rect: DiagramRect, side: "in" | "out", leftRight: boolean): DiagramPoint {
  const far = side === "out" ? 1 : 0;
  return leftRight
    ? { x: rect.x + rect.w * far, y: rect.y + rect.h / 2 }
    : { x: rect.x + rect.w / 2, y: rect.y + rect.h * far };
}

/** Groups, edges, cards and labels, in diagram units under one transform. */
export function DiagramParts(props: {
  readonly spec: DiagramSpec;
  readonly layout: DiagramLayout;
  readonly view: DiagramView;
  readonly editable: boolean;
  readonly selection: DiagramSelection;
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
  const { spec, layout, view, selection, hovered, connection, renaming } = props;
  const { styles } = useDiagramWords();
  const leftRight = spec.direction === "LR";
  const origin = connection === undefined ? undefined : layout.nodes.get(connection.id);
  const from =
    origin === undefined || connection === undefined
      ? undefined
      : handlePoint(origin, connection.side, leftRight);
  const edgeSelected = (id: string) => selection.kind === "edge" && selection.id === id;
  return (
    <div
      className="absolute top-0 left-0 origin-top-left"
      style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}
    >
      {spec.groups.map((group) => {
        const rect = layout.groups.get(group.id);
        return rect === undefined ? null : (
          <GroupBox
            key={group.id}
            group={group}
            rect={rect}
            selected={selection.kind === "group" && selection.id === group.id}
            renaming={isRenaming(renaming, "group", group.id)}
            onRenamed={props.onRenamed}
          />
        );
      })}
      <svg
        ref={observeVisibleAnimation}
        aria-hidden
        className="pointer-events-none absolute top-0 left-0 size-px overflow-visible"
      >
        {spec.edges.map((edge) => {
          const path = layout.edges.get(edge.id);
          return path === undefined ? null : (
            <EdgeLine
              key={edge.id}
              edge={edge}
              path={path}
              selected={edgeSelected(edge.id)}
              hovered={hovered === edge.id}
            />
          );
        })}
        {from === undefined || connection === undefined ? null : (
          <path
            d={`M${from.x} ${from.y}L${connection.to.x} ${connection.to.y}`}
            strokeDasharray="5 4"
            strokeWidth={1.5}
            fill="none"
            className="stroke-primary"
          />
        )}
      </svg>
      {spec.nodes.map((node) => {
        const rect = layout.nodes.get(node.id);
        return rect === undefined ? null : (
          <NodeCard
            key={node.id}
            node={node}
            rect={rect}
            leftRight={leftRight}
            detail={view.scale >= DETAIL_ZOOM}
            editable={props.editable}
            selected={selectsNode(selection, node.id)}
            hovered={hovered === node.id}
            target={props.connectingTo === node.id}
            renaming={isRenaming(renaming, "node", node.id)}
            onRenamed={props.onRenamed}
          />
        );
      })}
      {view.scale < DETAIL_ZOOM
        ? null
        : spec.edges.map((edge) => {
            const path = layout.edges.get(edge.id);
            return path === undefined ? null : (
              <EdgeLabel
                key={edge.id}
                edge={edge}
                at={layout.labels.get(edge.id) ?? pathLabelPoint(path)}
                caption={edge.style === "sync" ? undefined : styles[edge.style].toLowerCase()}
                selected={edgeSelected(edge.id)}
                hovered={hovered === edge.id}
                renaming={isRenaming(renaming, "edge", edge.id)}
                onRenamed={props.onRenamed}
              />
            );
          })}
    </div>
  );
}
