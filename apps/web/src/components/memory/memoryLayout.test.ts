import { describe, expect, it } from "vite-plus/test";

import { layoutMemoryGraph } from "./memoryLayout";

const node = (id: string, group = "decision") => ({ id, group });

describe("layoutMemoryGraph", () => {
  const graph = {
    nodes: ["a", "b", "c", "d", "e", "f"].map((id) => node(id)),
    edges: [{ source: "a", target: "b" }],
    threads: [
      { source: "c", target: "d" },
      { source: "d", target: "e" },
    ],
  };

  it("places every memory the same way each time", () => {
    const first = layoutMemoryGraph(graph);
    const second = layoutMemoryGraph(graph);
    expect([...first.positions.values()].every((p) => Number.isFinite(p.x + p.y))).toBe(true);
    expect([...second.positions]).toEqual([...first.positions]);
  });

  it("frames every memory inside the view box", () => {
    const { positions, viewBox } = layoutMemoryGraph(graph);
    for (const { x, y } of positions.values()) {
      expect(x).toBeGreaterThan(viewBox.x);
      expect(y).toBeGreaterThan(viewBox.y);
      expect(x).toBeLessThan(viewBox.x + viewBox.width);
      expect(y).toBeLessThan(viewBox.y + viewBox.height);
    }
  });

  it("puts related memories closer than unrelated ones", () => {
    const { positions } = layoutMemoryGraph(graph);
    const distance = (from: string, to: string) => {
      const a = positions.get(from);
      const b = positions.get(to);
      return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : Number.NaN;
    };
    expect(distance("a", "b")).toBeLessThan(distance("a", "f"));
  });

  it("keeps every point distinct across both hemispheres at the full overview size", () => {
    const { positions } = layoutMemoryGraph({
      nodes: Array.from({ length: 2000 }, (_, index) =>
        node(String(index), index % 2 ? "preference" : "decision"),
      ),
      edges: [],
      threads: [],
    });
    const points = [...positions.values()];
    expect(new Set(points.map(({ x, y }) => `${x}:${y}`)).size).toBe(2000);
    expect(points.filter((point) => point.x < 300)).toHaveLength(1000);
    expect(points.every((point) => Math.abs(point.x - 300) > 5)).toBe(true);
  });

  it("places every memory even when a single kind spans several pages", () => {
    const nodes = Array.from({ length: 8407 }, (_, i) => node(String(i), "config"));
    const { positions } = layoutMemoryGraph({ nodes, edges: [], threads: [] });
    expect(new Set([...positions.values()].map((p) => `${p.x},${p.y}`)).size).toBe(nodes.length);
  });

  it("keeps a busy kind in its region when other kinds disappear", () => {
    for (const group of [
      "decision",
      "preference",
      "architecture",
      "config",
      "bugfix",
      "project_note",
      "manual",
      "passive",
      "learning",
      "pattern",
      "discovery",
      "session_summary",
    ]) {
      const nodes = Array.from({ length: 2000 }, (_, index) => node(String(index), group));
      const layout = layoutMemoryGraph({ nodes, edges: [], threads: [] });
      expect(new Set([...layout.positions.values()].map((p) => `${p.x},${p.y}`)).size, group).toBe(
        2000,
      );
      const withOther = layoutMemoryGraph({
        nodes: [node("other", group === "decision" ? "pattern" : "decision"), ...nodes],
        edges: [],
        threads: [],
      });
      expect(withOther.positions.get("0")).toEqual(layout.positions.get("0"));
    }
  });
});
