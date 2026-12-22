import type { DiagramSpec } from "@t3tools/contracts";
import { type DiagramPoint, rectUnion } from "@t3tools/shared/diagram/geometry";
import type { DiagramLayout } from "@t3tools/shared/diagram/layout";
import { diagramNodeLook } from "@t3tools/shared/diagram/style";
import {
  DIAGRAM_ZOOM_STEP,
  type DiagramView,
  type DiagramViewport,
  visibleDiagramRect,
} from "@t3tools/shared/diagram/view";
import { useGT } from "gt-react";
import { LockIcon, LockOpenIcon, MaximizeIcon, MinusIcon, PlusIcon } from "lucide-react";
import type { PointerEvent, ReactNode } from "react";

import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export function DiagramTool(props: {
  readonly label: string;
  readonly onClick?: () => void;
  readonly disabled?: boolean;
  readonly pressed?: boolean;
  readonly side?: "top" | "bottom";
  readonly children: ReactNode;
}) {
  return (
    <SharedTooltipTrigger
      label={props.label}
      side={props.side ?? "bottom"}
      render={
        <Button
          aria-label={props.label}
          aria-pressed={props.pressed}
          size="icon-xs"
          variant="ghost-muted"
          disabled={props.disabled ?? false}
          onClick={props.onClick}
        />
      }
    >
      {props.children}
    </SharedTooltipTrigger>
  );
}

export function DiagramControls(props: {
  readonly scale: number;
  readonly locked: boolean;
  /** Absent where the diagram can only be looked at. */
  readonly onLockedChange: ((locked: boolean) => void) | undefined;
  readonly onZoom: (factor: number) => void;
  readonly onFit: () => void;
}) {
  const gt = useGT();
  const { onLockedChange } = props;
  return (
    <div className="absolute bottom-2 left-2 flex items-center rounded-lg border bg-popover p-0.5 shadow-xs/5">
      <DiagramTool
        label={gt`Zoom out`}
        side="top"
        onClick={() => props.onZoom(1 / DIAGRAM_ZOOM_STEP)}
      >
        <MinusIcon />
      </DiagramTool>
      <span className="w-9 text-center text-muted-foreground text-xs tabular-nums">
        {Math.round(props.scale * 100)}%
      </span>
      <DiagramTool label={gt`Zoom in`} side="top" onClick={() => props.onZoom(DIAGRAM_ZOOM_STEP)}>
        <PlusIcon />
      </DiagramTool>
      <DiagramTool label={gt`Show everything`} side="top" onClick={props.onFit}>
        <MaximizeIcon />
      </DiagramTool>
      {onLockedChange === undefined ? null : (
        <DiagramTool
          label={props.locked ? gt`Unlock editing` : gt`Lock editing`}
          side="top"
          pressed={props.locked}
          onClick={() => onLockedChange(!props.locked)}
        >
          {props.locked ? <LockIcon /> : <LockOpenIcon />}
        </DiagramTool>
      )}
    </div>
  );
}

const MAP_WIDTH = 168;
const MAP_MAX_HEIGHT = 108;
const MAP_PADDING = 40;

/** The whole diagram in the corner, once the canvas shows only part of it. */
export function DiagramMinimap(props: {
  readonly spec: DiagramSpec;
  readonly layout: DiagramLayout;
  readonly view: DiagramView;
  readonly viewport: DiagramViewport;
  readonly onCenter: (point: DiagramPoint) => void;
}) {
  const { spec, layout, view, viewport } = props;
  const gt = useGT();
  const seen = visibleDiagramRect(view, viewport);
  const all = rectUnion(layout.bounds, seen);
  const partial =
    layout.bounds.x < seen.x ||
    layout.bounds.y < seen.y ||
    layout.bounds.x + layout.bounds.w > seen.x + seen.w ||
    layout.bounds.y + layout.bounds.h > seen.y + seen.h;
  if (!partial || viewport.w < 480 || spec.nodes.length === 0) return null;

  const scale = Math.min(MAP_WIDTH / (all.w + MAP_PADDING), MAP_MAX_HEIGHT / (all.h + MAP_PADDING));
  const height = Math.round((all.h + MAP_PADDING) * scale);
  const left = all.x - (MAP_WIDTH / scale - all.w) / 2;
  const top = all.y - (height / scale - all.h) / 2;
  const center = (event: PointerEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    props.onCenter({
      x: left + (event.clientX - box.left) / scale,
      y: top + (event.clientY - box.top) / scale,
    });
  };
  return (
    <svg
      aria-label={gt`Overview`}
      role="img"
      width={MAP_WIDTH}
      height={height}
      viewBox={`${left} ${top} ${MAP_WIDTH / scale} ${height / scale}`}
      className="absolute right-2 bottom-2 cursor-pointer touch-none rounded-lg border bg-popover shadow-xs/5"
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        center(event);
      }}
      onPointerMove={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) center(event);
      }}
    >
      {spec.nodes.map((node) => {
        const rect = layout.nodes.get(node.id);
        return rect === undefined ? null : (
          <rect
            key={node.id}
            x={rect.x}
            y={rect.y}
            width={rect.w}
            height={rect.h}
            rx={12}
            data-tone={diagramNodeLook(node).color}
            className="fill-tone opacity-60"
          />
        );
      })}
      <rect
        x={seen.x}
        y={seen.y}
        width={seen.w}
        height={seen.h}
        className="fill-foreground/5 stroke-foreground/50"
        strokeWidth={1.5 / scale}
      />
    </svg>
  );
}
