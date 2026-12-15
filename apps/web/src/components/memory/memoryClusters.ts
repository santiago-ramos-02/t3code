import type { MemoryGraph, MemoryGraphNode } from "./memoryModel";
import { layoutMemoryGraph } from "./memoryLayout";

// Type names remain the identity. A custom Engram type gets a stable hue and its own legend row.
const colors = new Map([
  ["architecture", "#6585ef"],
  ["bugfix", "#ed744b"],
  ["config", "#c28c37"],
  ["decision", "#2689ef"],
  ["discovery", "#18ad9c"],
  ["learning", "#b580eb"],
  ["manual", "#cc6a93"],
  ["passive", "#8390a5"],
  ["pattern", "#1da1c4"],
  ["preference", "#e4678c"],
  ["session_summary", "#40ac6d"],
]);

export function memoryColor(kind: string) {
  const color = colors.get(kind);
  if (color) return color;
  let hash = 0;
  for (const char of kind) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return `hsl(${Math.abs(hash) % 360} 62% 55%)`;
}

export function memoryRegions(nodes: readonly MemoryGraphNode[]) {
  const regions = new Map<string, MemoryGraphNode[]>();
  for (const node of nodes) {
    const bucket = regions.get(node.group);
    if (bucket) bucket.push(node);
    else regions.set(node.group, [node]);
  }
  return regions;
}

type Positions = ReturnType<typeof layoutMemoryGraph>["positions"];

// One SVG path per kind and state, so moving the cursor never mounts thousands of elements.
export function brainDrawing(
  graph: MemoryGraph,
  positions: Positions,
  focus: string | undefined,
  changed: ReadonlySet<string>,
) {
  const connected = new Set([focus]);
  const paths = { threads: "", relations: "", warnings: "", highlighted: "" };
  for (const edge of [...graph.threads, ...graph.edges]) {
    const from = positions.get(edge.source);
    const to = positions.get(edge.target);
    if (!from || !to) continue;
    const lit = edge.source === focus || edge.target === focus;
    if (lit) {
      connected.add(edge.source);
      connected.add(edge.target);
    }
    const kind =
      lit || (!focus && changed.has(edge.source) && changed.has(edge.target))
        ? "highlighted"
        : "pending" in edge && (edge.pending || ("kind" in edge && edge.kind === "conflicts_with"))
          ? "warnings"
          : "kind" in edge
            ? "relations"
            : "threads";
    const mid = (from.x + to.x) / 2;
    paths[kind] +=
      `M${from.x} ${from.y}Q${mid} ${(from.y + to.y) / 2 + (from.x - to.x) * 0.1} ${to.x} ${to.y}`;
  }
  const dots = new Map<string, { group: string; dim: boolean; path: string }>();
  const rings = [];
  for (const node of graph.nodes) {
    const point = positions.get(node.id);
    if (!point) continue;
    const lit = focus === node.id || (!focus && changed.has(node.id));
    const dim = !lit && (node.superseded || (focus !== undefined && !connected.has(node.id)));
    const key = `${dim}:${node.group}`;
    let entry = dots.get(key);
    if (!entry) {
      entry = { group: node.group, dim, path: "" };
      dots.set(key, entry);
    }
    entry.path += `M${point.x} ${point.y}h0.01`;
    if (lit || node.conflicted) rings.push({ id: node.id, point, lit, warning: node.conflicted });
  }
  return { paths, dots, rings };
}
