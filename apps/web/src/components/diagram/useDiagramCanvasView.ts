import type { DiagramLayout } from "@t3tools/shared/diagram/layout";
import {
  DIAGRAM_MIN_ZOOM,
  DIAGRAM_READABLE_ZOOM,
  diagramLayoutBetween,
  diagramViewBetween,
  fitDiagramView,
  type DiagramView,
  type DiagramViewport,
} from "@t3tools/shared/diagram/view";
import { useLayoutEffect, useRef, useState } from "react";

import { observeResize } from "~/lib/observeResize";

const EASE_MS = 280;

/** `readable` stops shrinking where cards can still be read; `whole` shows everything. */
type FittedView = "readable" | "whole";

/** Follows the diagram's size until the user pans, zooms or edits; from then on it is theirs. */
export function useDiagramCanvasView(layout: DiagramLayout) {
  const [viewport, setViewport] = useState<DiagramViewport>({ w: 0, h: 0 });
  const [chosen, setChosen] = useState<DiagramView | FittedView>("readable");
  const view =
    typeof chosen === "string"
      ? fitDiagramView(
          layout.bounds,
          viewport,
          chosen === "whole" ? DIAGRAM_MIN_ZOOM : DIAGRAM_READABLE_ZOOM,
        )
      : chosen;
  const observeViewport = (element: HTMLDivElement) => {
    setViewport({ w: element.clientWidth, h: element.clientHeight });
    return observeResize(element, ([entry]) => {
      if (entry) setViewport({ w: entry.contentRect.width, h: entry.contentRect.height });
    });
  };
  return {
    view,
    viewport,
    observeViewport,
    setView: (next: DiagramView) => setChosen(next),
    fitWhole: () => setChosen("whole"),
    /** An edit moves the diagram's edges, which must not move the canvas under the pointer. */
    holdView: () => setChosen(view),
  };
}

interface Shown {
  readonly layout: DiagramLayout;
  readonly view: DiagramView;
}

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Eases from what the canvas showed to `target` whenever `revision` changes. */
export function useEasedDiagram(revision: string, target: Shown): Shown {
  const [ease, setEase] = useState<{ readonly from: Shown; readonly t: number } | null>(null);
  const shown =
    ease === null
      ? target
      : {
          layout: diagramLayoutBetween(ease.from.layout, target.layout, ease.t),
          view: diagramViewBetween(ease.from.view, target.view, ease.t),
        };
  const painted = useRef(target);
  const eased = useRef(revision);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives a frame-by-frame animation from what was last painted
  useLayoutEffect(() => {
    if (eased.current === revision) return;
    eased.current = revision;
    if (reducedMotion()) return;
    const from = painted.current;
    const start = performance.now();
    let frame = 0;
    const step = (now: number) => {
      const progress = Math.min(1, (now - start) / EASE_MS);
      if (progress === 1) return setEase(null);
      setEase({ from, t: 1 - (1 - progress) ** 3 });
      frame = requestAnimationFrame(step);
    };
    setEase({ from, t: 0 });
    frame = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(frame);
      setEase(null);
    };
  }, [revision]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records what is on screen, which only a commit knows
  useLayoutEffect(() => {
    painted.current = shown;
  });
  return shown;
}
