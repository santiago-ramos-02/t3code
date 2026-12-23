import type { DiagramSpec } from "@t3tools/contracts/diagram";
import type { DiagramPoint, DiagramRect } from "@t3tools/shared/diagram/geometry";
import type { DiagramLayout } from "@t3tools/shared/diagram/layout";
import { diagramNodeLook } from "@t3tools/shared/diagram/style";
import {
  DIAGRAM_ZOOM_STEP,
  type DiagramViewport,
  visibleDiagramRect,
} from "@t3tools/shared/diagram/view";
import { T, useGT } from "gt-react";
import { LockIcon, LockOpenIcon, MaximizeIcon, MinusIcon, PlusIcon } from "lucide-react";
import { memo, type PointerEvent, type ReactNode, useId, useSyncExternalStore } from "react";

import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { type DiagramCamera, isMoving, placeLayer } from "./diagramCamera";
import { DiagramLegend, useDiagramLegend } from "./DiagramLegend";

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

/** Its own component, so zooming renders only this number. */
function ZoomLevel(props: { readonly camera: DiagramCamera }) {
  const { camera } = props;
  const percent = useSyncExternalStore(camera.watch, () => Math.round(camera.view().scale * 100));
  return (
    <span className="w-9 text-center text-muted-foreground text-xs tabular-nums">{percent}%</span>
  );
}

export function DiagramControls(props: {
  readonly spec: DiagramSpec;
  readonly viewport: DiagramViewport;
  readonly camera: DiagramCamera;
  readonly locked: boolean;
  /** Absent where the diagram can only be looked at. */
  readonly onLockedChange: ((locked: boolean) => void) | undefined;
  readonly onZoom: (factor: number) => void;
  readonly onFit: () => void;
}) {
  const gt = useGT();
  const { spec, onLockedChange } = props;
  const legend = useDiagramLegend(props.viewport);
  const legendId = useId();
  const empty = spec.nodes.length === 0;
  return (
    <div className="pointer-events-none absolute bottom-2 left-2 flex max-h-[calc(100%-1rem)] flex-col items-start gap-1.5 *:pointer-events-auto">
      {legend.open && !empty ? <DiagramLegend id={legendId} spec={spec} /> : null}
      <div className="flex shrink-0 items-center rounded-lg border bg-popover p-0.5 shadow-xs/5">
        <DiagramTool
          label={gt`Zoom out`}
          side="top"
          onClick={() => props.onZoom(1 / DIAGRAM_ZOOM_STEP)}
        >
          <MinusIcon />
        </DiagramTool>
        <ZoomLevel camera={props.camera} />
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
        {empty ? null : (
          <Button
            size="xs"
            variant="ghost-muted"
            aria-expanded={legend.open}
            aria-controls={legendId}
            onClick={() => legend.setOpen(!legend.open)}
          >
            <T>Legend</T>
          </Button>
        )}
      </div>
    </div>
  );
}

const MAP_WIDTH = 168;
const MAP_MAX_HEIGHT = 108;
const MAP_PADDING = 40;

/** Shades the part of the diagram on screen, moving with the canvas without rendering. */
function watchSeen(
  element: HTMLDivElement,
  camera: DiagramCamera,
  viewport: DiagramViewport,
  map: DiagramRect,
) {
  return camera.watch((view, motion) => {
    const seen = visibleDiagramRect(view, viewport);
    const x = ((seen.x - map.x) / map.w) * 100;
    const y = ((seen.y - map.y) / map.h) * 100;
    placeLayer(
      element,
      `translate(${x}%, ${y}%) scale(${seen.w / map.w}, ${seen.h / map.h})`,
      isMoving(motion),
    );
  });
}

/** The whole diagram in the corner, once the canvas shows only part of it. */
export const DiagramMinimap = memo(function DiagramMinimap(props: {
  readonly spec: DiagramSpec;
  readonly layout: DiagramLayout;
  readonly camera: DiagramCamera;
  readonly viewport: DiagramViewport;
  readonly onCenter: (point: DiagramPoint) => void;
}) {
  const { spec, layout, camera, viewport } = props;
  const gt = useGT();
  const all = layout.bounds;
  const partial = useSyncExternalStore(camera.watch, () => {
    const seen = visibleDiagramRect(camera.view(), viewport);
    return (
      all.x < seen.x ||
      all.y < seen.y ||
      all.x + all.w > seen.x + seen.w ||
      all.y + all.h > seen.y + seen.h
    );
  });
  if (!partial || viewport.w < 480 || spec.nodes.length === 0) return null;

  const scale = Math.min(MAP_WIDTH / (all.w + MAP_PADDING), MAP_MAX_HEIGHT / (all.h + MAP_PADDING));
  const height = Math.round((all.h + MAP_PADDING) * scale);
  const map = {
    x: all.x - (MAP_WIDTH / scale - all.w) / 2,
    y: all.y - (height / scale - all.h) / 2,
    w: MAP_WIDTH / scale,
    h: height / scale,
  };
  const center = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    props.onCenter({
      x: map.x + (event.clientX - box.left) / scale,
      y: map.y + (event.clientY - box.top) / scale,
    });
  };
  return (
    <div
      role="img"
      aria-label={gt`Overview`}
      className="absolute right-2 bottom-2 cursor-pointer touch-none overflow-hidden rounded-lg border bg-popover shadow-xs/5"
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        center(event);
      }}
      onPointerMove={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) center(event);
      }}
    >
      <svg
        aria-hidden
        className="block"
        width={MAP_WIDTH}
        height={height}
        viewBox={`${map.x} ${map.y} ${map.w} ${map.h}`}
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
      </svg>
      <div
        ref={(element) =>
          element === null ? undefined : watchSeen(element, camera, viewport, map)
        }
        className="pointer-events-none absolute inset-0 origin-top-left bg-foreground/15 will-change-transform"
      />
    </div>
  );
});
