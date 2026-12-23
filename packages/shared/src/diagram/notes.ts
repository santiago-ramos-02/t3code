/** What an agent, who never sees the canvas, should know about how its diagram came out. */

import type { DiagramSpec } from "@t3tools/contracts/diagram";

import { layoutDiagram } from "./layout.ts";
import { diagramTitleLines } from "./text.ts";

/** About five steps of a left-to-right diagram: more than most canvases show at a readable zoom. */
const FAR = 1_600;
const LISTED = 5;

function listed(items: ReadonlyArray<string>): string {
  const more = items.length - LISTED;
  return `${items.slice(0, LISTED).join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
}

/** One sentence per problem the agent can fix; nodes placed by hand are the user's business. */
export function diagramLayoutNotes(spec: DiagramSpec): ReadonlyArray<string> {
  const { edges } = layoutDiagram(spec);
  const placed = new Set(spec.nodes.flatMap((node) => (node.x === undefined ? [] : [node.id])));
  const far = spec.edges
    .flatMap((edge) => {
      if (placed.has(edge.from) || placed.has(edge.to)) return [];
      const length = (edges.get(edge.id) ?? []).reduce(
        (sum, { from, to }) => sum + Math.hypot(to.x - from.x, to.y - from.y),
        0,
      );
      return length > FAR ? [{ id: edge.id, length }] : [];
    })
    .sort((a, b) => b.length - a.length)
    .map(({ id }) => id);
  const linked = new Set(spec.edges.flatMap((edge) => [edge.from, edge.to]));
  const alone = spec.nodes
    .filter((node) => node.kind !== "note" && !linked.has(node.id))
    .map((node) => node.id);
  const cut = spec.nodes
    .filter((node) => diagramTitleLines(node).at(-1)?.endsWith("…"))
    .map((node) => node.id);
  return [
    ...(far.length === 0 ? [] : [`Edges running across most of the diagram: ${listed(far)}.`]),
    // A board without any edges is meant to have none.
    ...(alone.length === 0 || linked.size === 0
      ? []
      : [`Nodes without edges, set aside from the flow: ${listed(alone)}.`]),
    ...(cut.length === 0 ? [] : [`Titles too long for their card: ${listed(cut)}.`]),
  ];
}
