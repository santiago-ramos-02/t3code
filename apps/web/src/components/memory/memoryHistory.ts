import type { MemoryRelation } from "@t3tools/contracts/memory";

import { buildMemoryGraph, parseMemoryTime, type MemoryGraph } from "./memoryModel";

// Keep the map's window fixed. Scrubbing must never pull older memories into the layout.
export function memoryHistory(graph: MemoryGraph, relations: readonly MemoryRelation[]) {
  const saves = graph.nodes.map(({ observation }) => ({
    observation,
    time: parseMemoryTime(observation.createdAt),
  }));
  const ids = new Set(graph.edges.map((edge) => edge.id));
  const changes = relations
    .filter((relation) => ids.has(relation.syncId))
    .map((relation) => ({ relation, time: parseMemoryTime(relation.updatedAt) }));
  const times = [...new Set([...saves, ...changes].map(({ time }) => time).filter(Number.isFinite))]
    .filter((time) => time >= (saves.at(-1)?.time ?? 0))
    .toSorted((a, b) => a - b);
  return {
    times,
    changedAt(time: number | null) {
      const ids = new Set<string>();
      if (time === null) return ids;
      for (const save of saves) {
        if (save.time === time) ids.add(save.observation.syncId);
      }
      for (const change of changes) {
        if (change.time !== time) continue;
        ids.add(change.relation.sourceId);
        ids.add(change.relation.targetId);
      }
      return ids;
    },
    through(time: number | null) {
      if (time === null) return graph;
      return buildMemoryGraph(
        saves.filter((entry) => entry.time <= time).map((entry) => entry.observation),
        changes.filter((entry) => entry.time <= time).map((entry) => entry.relation),
        null,
      );
    },
  };
}
