import type { MemoryGraph, MemoryGraphNode, MemoryGraphThread } from "./memoryModel";
import type { layoutMemoryGraph } from "./memoryLayout";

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

type Positions = ReturnType<typeof layoutMemoryGraph>["positions"];

interface PlotPoint {
  readonly node: MemoryGraphNode;
  readonly x: number;
  readonly y: number;
  readonly links: { neighbor: PlotPoint; path: string }[];
}

const cell = (coordinate: number) => Math.floor(coordinate / 20);

// The base paths and hit targets depend only on the visible timeline, never on the pointer.
export function brainDrawing(
  graph: MemoryGraph,
  positions: Positions,
  changed: ReadonlySet<string>,
) {
  const points = new Map<string, PlotPoint>();
  const cells = new Map<string, PlotPoint[]>();
  const dots = new Map<string, { group: string; dim: boolean; path: string }>();
  const rings = [];
  const groups = new Map<string, MemoryGraphNode[]>();
  for (const node of graph.nodes) {
    const members = groups.get(node.group);
    if (members) members.push(node);
    else groups.set(node.group, [node]);

    const position = positions.get(node.id);
    if (!position) continue;
    const point: PlotPoint = { node, ...position, links: [] };
    points.set(node.id, point);
    const bucket = `${cell(point.x)}:${cell(point.y)}`;
    const nearby = cells.get(bucket);
    if (nearby) nearby.push(point);
    else cells.set(bucket, [point]);

    const lit = changed.has(node.id);
    const dim = !lit && node.superseded;
    const key = `${dim}:${node.group}`;
    let entry = dots.get(key);
    if (!entry) {
      entry = { group: node.group, dim, path: "" };
      dots.set(key, entry);
    }
    entry.path += `M${point.x} ${point.y}h0.01`;
    if (lit || node.conflicted) rings.push({ node, x: point.x, y: point.y, changed: lit });
  }

  const paths = { threads: "", relations: "", warnings: "", highlighted: "" };
  function addLink(edge: MemoryGraphThread, kind: "threads" | "warnings" | "relations") {
    const from = points.get(edge.source);
    const to = points.get(edge.target);
    if (!from || !to) return;
    const mid = (from.x + to.x) / 2;
    const path = `M${from.x} ${from.y}Q${mid} ${(from.y + to.y) / 2 + (from.x - to.x) * 0.1} ${to.x} ${to.y}`;
    from.links.push({ neighbor: to, path });
    to.links.push({ neighbor: from, path });
    if (changed.has(edge.source) && changed.has(edge.target)) paths.highlighted += path;
    paths[kind] += path;
  }
  for (const thread of graph.threads) addLink(thread, "threads");
  for (const edge of graph.edges) {
    addLink(edge, edge.pending || edge.kind === "conflicts_with" ? "warnings" : "relations");
  }

  function nearest(x: number, y: number, radius: number) {
    let best = radius ** 2;
    let target: MemoryGraphNode | undefined;
    for (let i = cell(x - radius); i <= cell(x + radius); i++) {
      for (let j = cell(y - radius); j <= cell(y + radius); j++) {
        const bucket = cells.get(`${i}:${j}`);
        if (!bucket) continue;
        for (const point of bucket) {
          const distance = (point.x - x) ** 2 + (point.y - y) ** 2;
          if (distance < best) {
            best = distance;
            target = point.node;
          }
        }
      }
    }
    return target;
  }

  return { paths, dots, rings, groups, points, nearest };
}
