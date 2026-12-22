import type { DiagramSpec } from "@t3tools/contracts";
import { type DiagramPoint, pathBounds, rectCenter } from "@t3tools/shared/diagram/geometry";
import type { DiagramLayout } from "@t3tools/shared/diagram/layout";
import type { DiagramView, DiagramViewport } from "@t3tools/shared/diagram/view";

/** What the user picked on the canvas: some nodes, one edge or one group. */
export type DiagramSelection =
  | { readonly kind: "nodes"; readonly ids: ReadonlyArray<string> }
  | { readonly kind: "edge"; readonly id: string }
  | { readonly kind: "group"; readonly id: string };

export const NOTHING_SELECTED: DiagramSelection = { kind: "nodes", ids: [] };

/** One part whose name is being typed. */
export interface DiagramRename {
  readonly kind: "node" | "edge" | "group";
  readonly id: string;
}

/** The selection without what the diagram no longer has. */
export function existingSelection(
  selection: DiagramSelection,
  spec: DiagramSpec,
): DiagramSelection {
  if (selection.kind === "nodes") {
    const ids = selection.ids.filter((id) => spec.nodes.some((node) => node.id === id));
    return ids.length === selection.ids.length ? selection : { kind: "nodes", ids };
  }
  const items = selection.kind === "edge" ? spec.edges : spec.groups;
  return items.some((item) => item.id === selection.id) ? selection : NOTHING_SELECTED;
}

export function isNothing(selection: DiagramSelection): boolean {
  return selection.kind === "nodes" && selection.ids.length === 0;
}

/** Where the user looks for what is selected, in diagram units. */
function selectionPoint(
  selection: DiagramSelection,
  layout: DiagramLayout,
): DiagramPoint | undefined {
  if (selection.kind === "edge") {
    const path = layout.edges.get(selection.id);
    return layout.labels.get(selection.id) ?? (path && rectCenter(pathBounds(path)));
  }
  if (selection.kind === "group") {
    const rect = layout.groups.get(selection.id);
    return rect && { x: rect.x + rect.w / 2, y: rect.y };
  }
  const rect = layout.nodes.get(selection.ids.at(-1) ?? "");
  return rect && rectCenter(rect);
}

/** The canvas left over by the details, which sit beside it (`@xl/diagram`) or take its lower half. */
export function clearOfDetails({ w, h }: DiagramViewport): DiagramViewport {
  return w >= 576 ? { w: w - 276, h } : { w, h: h / 2 };
}

export function underDetails(
  selection: DiagramSelection,
  layout: DiagramLayout,
  view: DiagramView,
  viewport: DiagramViewport,
): boolean {
  const point = selectionPoint(selection, layout);
  const clear = clearOfDetails(viewport);
  return (
    point !== undefined &&
    (point.x * view.scale + view.x > clear.w || point.y * view.scale + view.y > clear.h)
  );
}

export function selectsNode(selection: DiagramSelection, id: string): boolean {
  return selection.kind === "nodes" && selection.ids.includes(id);
}
