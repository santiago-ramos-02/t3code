import type { DiagramSpec } from "@t3tools/contracts";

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

export function selectsNode(selection: DiagramSelection, id: string): boolean {
  return selection.kind === "nodes" && selection.ids.includes(id);
}
