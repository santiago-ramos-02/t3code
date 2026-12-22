import type { DiagramView } from "@t3tools/shared/diagram/view";

/** How long the canvas must be still before React hears where it stopped. */
const REST_MS = 140;
/** Matches the `easing` transition in `index.css`. */
const EASE_MS = 280;

type Motion = "still" | "panning" | "zooming" | "easing";
type Painter = (view: DiagramView, motion: Motion) => void;

export const isMoving = (motion: Motion) => motion === "panning" || motion === "zooming";

/**
 * Where the canvas looks, right now. Panning and zooming paint straight to the page at the
 * display's rate, without rendering; `onRest` puts the final view in React's state.
 */
export function createDiagramCamera(onRest: (view: DiagramView) => void) {
  let view: DiagramView = { scale: 1, x: 0, y: 0 };
  let motion: Motion = "still";
  let timer: ReturnType<typeof setTimeout> | undefined;
  const painters = new Set<Painter>();
  const paint = (next: Motion) => {
    motion = next;
    for (const painter of painters) painter(view, motion);
  };
  const rest = () => {
    if (!isMoving(motion)) return;
    clearTimeout(timer);
    paint("still");
    onRest(view);
  };
  return {
    view: () => view,
    move: (next: DiagramView) => {
      const zooms = motion === "zooming" || next.scale !== view.scale;
      view = next;
      clearTimeout(timer);
      timer = setTimeout(rest, REST_MS);
      paint(zooms ? "zooming" : "panning");
    },
    rest,
    /** Shows the view React decided on, which a hand on the canvas overrides. */
    show: (next: DiagramView) => {
      if (isMoving(motion)) return;
      if (next.x === view.x && next.y === view.y && next.scale === view.scale) return;
      view = next;
      paint(motion);
    },
    /** Makes the change about to be shown glide into place. */
    ease: () => {
      if (isMoving(motion)) return;
      clearTimeout(timer);
      timer = setTimeout(() => paint("still"), EASE_MS);
      paint("easing");
    },
    watch: (painter: Painter) => {
      painters.add(painter);
      painter(view, motion);
      return () => {
        painters.delete(painter);
      };
    },
  };
}

const players = new WeakMap<HTMLElement, Animation>();

/**
 * Places `element` with a transform. While it moves, that goes through a paused animation: Chrome
 * answers a changed `style.transform` by sorting every layer of the page again, which costs
 * milliseconds a frame in a long chat, and answers a changed animation by moving the one layer.
 */
export function placeLayer(element: HTMLElement, transform: string, moves: boolean) {
  const player = players.get(element);
  if (!moves) {
    element.style.transform = transform;
    player?.cancel();
    players.delete(element);
    return;
  }
  const keyframes = { transform: [transform, transform] };
  if (player?.effect instanceof KeyframeEffect) return player.effect.setKeyframes(keyframes);
  const started = element.animate(keyframes, { duration: 1, fill: "both" });
  started.pause();
  players.set(element, started);
}

export type DiagramCamera = ReturnType<typeof createDiagramCamera>;
