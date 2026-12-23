import type { DiagramLayout } from "@t3tools/shared/diagram/layout";
import {
  DIAGRAM_MIN_ZOOM,
  DIAGRAM_READABLE_ZOOM,
  fitDiagramView,
  panDiagramView,
  type DiagramView,
  type DiagramViewport,
} from "@t3tools/shared/diagram/view";
import { useLayoutEffect, useRef, useState } from "react";

import { observeResize } from "~/lib/observeResize";

import { createDiagramCamera } from "./diagramCamera";

/** `readable` stops shrinking where cards can still be read; `whole` shows everything. */
type FittedView = "readable" | "whole";

/**
 * Follows the diagram's size until the user pans, zooms or edits; from then on it is theirs.
 * `revision` changes when someone else changed the diagram, which then eases into place.
 */
export function useDiagramCanvasView(layout: DiagramLayout, revision: string) {
  const [viewport, setViewport] = useState<DiagramViewport>({ w: 0, h: 0 });
  const [chosen, setChosen] = useState<DiagramView | FittedView>("readable");
  const [camera] = useState(() => createDiagramCamera(setChosen));
  const view =
    typeof chosen === "string"
      ? fitDiagramView(
          layout.bounds,
          viewport,
          chosen === "whole" ? DIAGRAM_MIN_ZOOM : DIAGRAM_READABLE_ZOOM,
        )
      : chosen;
  const shownRevision = useRef(revision);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the camera paints outside React, so a commit hands it the new view
  useLayoutEffect(() => {
    if (shownRevision.current !== revision) camera.ease();
    shownRevision.current = revision;
    camera.show(view);
  }, [camera, view, revision]);
  const observeViewport = (element: HTMLDivElement) => {
    let size = { w: element.clientWidth, h: element.clientHeight };
    setViewport(size);
    return observeResize(element, ([entry]) => {
      if (entry === undefined) return;
      const next = { w: entry.contentRect.width, h: entry.contentRect.height };
      const dx = (next.w - size.w) / 2;
      const dy = (next.h - size.h) / 2;
      size = next;
      setViewport(next);
      // A view the user chose keeps its middle, or a narrower canvas would leave it off screen.
      setChosen((at) => (typeof at === "string" ? at : panDiagramView(at, dx, dy)));
    });
  };
  return {
    camera,
    /** The view the canvas last rested at. Handlers want `camera.view()`. */
    view,
    viewport,
    observeViewport,
    fitWhole: () => {
      camera.rest();
      setChosen("whole");
    },
    /** An edit moves the diagram's edges, which must not move the canvas under the pointer. */
    holdView: () => {
      camera.rest();
      setChosen(camera.view());
    },
  };
}
