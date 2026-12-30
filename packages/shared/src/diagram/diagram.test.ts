import type { DiagramChange, DiagramSpec } from "@t3tools/contracts/diagram";
import { describe, expect, it } from "vite-plus/test";

import {
  applyDiagramChange,
  applyDiagramChanges,
  describeDiagramChanges,
  diagramGroupOnDrop,
  diffDiagram,
} from "./changes.ts";
import { diagramFileName, diagramToMermaid, diagramToSvg } from "./export.ts";
import {
  isStraight,
  pathDistance,
  pathEnd,
  pathLabelPoint,
  pathStart,
  rectAround,
  rectCenter,
  rectContains,
  rectInflate,
  rectsIntersect,
  samplePath,
  type DiagramPoint,
  type DiagramRect,
} from "./geometry.ts";
import {
  DIAGRAM_GROUP_HEADER,
  diagramChannels,
  diagramEdgeAt,
  diagramLabelSize,
  diagramNodeAt,
  layoutDiagram,
  moveDiagramNodes,
} from "./layout.ts";
import {
  freshDiagramEdgeId,
  freshDiagramId,
  freshDiagramName,
  parseDiagram,
  patchDiagram,
} from "./model.ts";
import { diagramLayoutNotes } from "./notes.ts";
import {
  diagramNodeToward,
  fitDiagramView,
  freeDiagramPlace,
  toDiagramPoint,
  zoomDiagramView,
} from "./view.ts";

function diagram(raw: unknown): DiagramSpec {
  const result = parseDiagram(raw);
  if (!result.ok) throw new Error(result.errors.join("\n"));
  return result.spec;
}

function errors(raw: unknown, root?: string): ReadonlyArray<string> {
  const result = parseDiagram(raw, root);
  return result.ok ? [] : result.errors;
}

const shop = diagram({
  groups: [{ id: "backend", label: "Backend" }],
  nodes: [
    { id: "api", label: "API", group: "backend", tech: "Go", status: "risk" },
    { id: "db", label: "Orders DB", kind: "database", description: "orders" },
    { id: "queue", label: "Queue", kind: "queue" },
    { id: "worker", label: "Worker", x: 400, y: 100 },
  ],
  edges: [
    { from: "api", to: "db", label: "reads" },
    { from: "api", to: "queue", style: "async" },
    { from: "queue", to: "worker" },
    { from: "worker", to: "db" },
  ],
});

describe("parseDiagram", () => {
  it("explains what the agent has to fix", () => {
    expect(errors([])).toEqual(["the spec must be a JSON object"]);
    expect(errors({ nodes: "a" })).toEqual(['"nodes" must be an array']);
    expect(
      errors({
        groups: [{ id: "g" }, { id: "g" }],
        nodes: [{ id: "api", group: "core" }, { id: "api" }, { label: "x" }],
        edges: [
          { from: "api", to: "db" },
          { id: "e", from: "api", to: "api", style: "wavy" },
          { id: "e", from: "api", to: "api" },
        ],
      }),
    ).toEqual([
      'duplicate group id "g"',
      'node "api": group "core" is not in groups',
      'duplicate node id "api"',
      "node #3 has no id",
      'edge "api->db": node "db" does not exist',
      expect.stringMatching(/^edge "e": unknown style "wavy" \(use sync, async, /),
      'duplicate edge id "e"',
    ]);
    expect(errors({ nodes: Array.from({ length: 250 }, (_, id) => ({ id })) })).toEqual([
      "too many nodes (250, at most 200)",
    ]);
    expect(
      errors({ direction: "up", nodes: [{ id: "a", kind: "spaceship", status: "meh" }] }),
    ).toEqual([
      expect.stringMatching(/^node "a": unknown kind "spaceship" \(use service, /),
      'node "a": unknown status "meh" (use planned, existing, deprecated, risk)',
      'unknown direction "up" (use LR, TB)',
    ]);
  });

  it("drops unknown looks and generates edge ids around explicit ones", () => {
    const spec = diagram({
      direction: "tb",
      nodes: [
        { id: 1, label: "  ", x: 10, color: "#f00", icon: "spaceship" },
        { id: "b", label: "x".repeat(100), kind: "Database", x: 1.4, y: 2.6, icon: "lambda" },
      ],
      edges: [
        { from: 1, to: "b" },
        { from: "1", to: "b", label: "" },
        { id: "1->b#3", from: "b", to: "1", style: "async", color: "orange" },
        { from: "1", to: "b" },
      ],
    });
    expect(spec.direction).toBe("TB");
    expect(spec.nodes[0]).toEqual({ id: "1", label: "1", kind: "service" });
    expect(spec.nodes[1]).toMatchObject({ kind: "database", x: 1, y: 3, icon: "square-function" });
    expect(spec.nodes[1]?.label).toBe(`${"x".repeat(79)}…`);
    expect(spec.edges).toEqual([
      { id: "1->b", from: "1", to: "b", style: "sync" },
      { id: "1->b#2", from: "1", to: "b", style: "sync" },
      { id: "1->b#3", from: "b", to: "1", style: "async", color: "yellow" },
      { id: "1->b#4", from: "1", to: "b", style: "sync" },
    ]);
    expect(diagram(spec)).toEqual(spec);
  });

  it("keeps code references inside the workspace", () => {
    const refs = (ref: unknown, root?: string) => {
      const result = parseDiagram({ nodes: [{ id: "a", ref }] }, root);
      return result.ok ? result.spec.nodes[0]?.ref : result.errors[0];
    };
    expect(refs("./src/api.rs:12-20")).toEqual({ path: "src/api.rs", line: 12, endLine: 20 });
    expect(refs({ path: "src\\a.ts", line: 3, endLine: 2 })).toEqual({ path: "src/a.ts", line: 3 });
    expect(refs("c:/work/app/src/a.ts:4", "C:\\work\\app")).toEqual({ path: "src/a.ts", line: 4 });
    expect(refs("../outside.rs")).toBe('node "a": ref path "../outside.rs" escapes the workspace');
    expect(refs("/etc/passwd", "/work/app")).toBe(
      'node "a": ref path "/etc/passwd" is outside the workspace',
    );
  });
});

describe("patchDiagram", () => {
  it("merges by id, clears with null and removes with what depended on it", () => {
    const result = patchDiagram(shop, {
      nodes: [
        { id: "db", tech: "Postgres", description: null },
        { id: "cache", label: "Cache", kind: "cache" },
      ],
      edges: [
        { from: "api", to: "db", label: "reads and writes" },
        { from: "api", to: "cache" },
      ],
      remove: { nodes: ["worker"], groups: ["backend"] },
    });
    expect(result).toEqual({
      ok: true,
      spec: {
        direction: "LR",
        groups: [],
        nodes: [
          { id: "api", label: "API", kind: "service", tech: "Go", status: "risk" },
          { id: "db", label: "Orders DB", kind: "database", tech: "Postgres" },
          { id: "queue", label: "Queue", kind: "queue" },
          { id: "cache", label: "Cache", kind: "cache" },
        ],
        edges: [
          { id: "api->db", from: "api", to: "db", label: "reads and writes", style: "sync" },
          { id: "api->queue", from: "api", to: "queue", style: "async" },
          { id: "api->cache", from: "api", to: "cache", style: "sync" },
        ],
      },
    });
  });
});

describe("patchDiagram refusals", () => {
  const twice = diagram({
    nodes: [{ id: "a" }, { id: "b" }],
    edges: [
      { from: "a", to: "b" },
      { from: "a", to: "b", style: "async" },
    ],
  });
  const removeShape = 'patch "remove" must be {nodes?, groups?, edges?}, each an array of ids';

  it.each<[unknown, string]>([
    [{ spec: {} }, "a patch has only direction, groups, nodes, edges, remove, not spec"],
    [{ remove: ["a"] }, removeShape],
    [{ remove: { nodes: "a" } }, removeShape],
    [{ remove: { node: ["a"] } }, removeShape],
    [{ remove: { edges: ["b->a"] } }, 'remove: there is no edge "b->a"'],
    [
      { nodes: [{ id: "c", status: "risk" }] },
      'there is no node "c" to change; a new one needs a label',
    ],
    [{ edges: [{ id: "c", label: "x" }] }, 'edge "c" needs both "from" and "to"'],
    [
      { edges: [{ from: "a", to: "b", label: "x" }] },
      'several edges go from "a" to "b": name one by its id (a->b, a->b#2)',
    ],
  ])("%j", (patch, error) => {
    expect(patchDiagram(twice, patch)).toEqual({ ok: false, errors: [error] });
  });

  it("finds edges between long ids again by the id they were given", () => {
    const ends = { from: "a".repeat(60), to: "b".repeat(60) };
    const long = diagram({ nodes: [{ id: ends.from }, { id: ends.to }], edges: [ends, ends] });
    for (const { id } of long.edges) {
      const result = patchDiagram(long, { edges: [{ id, label: "x" }] });
      expect(result.ok && result.spec.edges.find((edge) => edge.id === id)?.label).toBe("x");
    }
  });
});

describe("fresh ids", () => {
  it("skips used ones", () => {
    const taken = [{ id: "new-node" }, { id: "new-node-2" }];
    expect(freshDiagramId("New node", "node", taken)).toBe("new-node-3");
    expect(freshDiagramId("  Cache!! ", "node", taken)).toBe("cache");
    expect(freshDiagramId("!!", "node", taken)).toBe("node");
    expect(freshDiagramEdgeId(shop, "api", "db")).toBe("api->db#2");
  });
});

describe("diagram changes", () => {
  const after = diagram({
    direction: "TB",
    groups: [{ id: "data", label: "Data", description: "stores" }],
    nodes: [
      { id: "api", label: "Gateway", tech: "Go" },
      { id: "db", label: "Orders DB", kind: "storage", group: "data", tech: "Postgres" },
      { id: "queue", label: "Queue", kind: "queue", x: 0, y: 0 },
      { id: "cache", label: "Cache", kind: "cache" },
    ],
    edges: [
      { from: "api", to: "db" },
      { id: "api->queue", from: "queue", to: "api", style: "async" },
      { from: "api", to: "cache", label: "hot reads", style: "data" },
    ],
  });

  it("turns one version into the other and says so", () => {
    const changes = diffDiagram(shop, after);
    expect(applyDiagramChanges(shop, changes)).toEqual({ ok: true, spec: after });
    expect(diffDiagram(after, after)).toEqual([]);
    expect(describeDiagramChanges(changes, shop, after)).toEqual([
      // The edge kept its id but turned around, so its sentences name both ways.
      "disconnected Gateway → Queue",
      "removed Worker (and its 2 connections)",
      "removed the group Backend (its 1 node is now ungrouped)",
      "created the group Data",
      "laid the diagram out top to bottom",
      "added Cache (cache)",
      "renamed API to Gateway, cleared Gateway's status",
      "changed Orders DB's kind to storage, cleared Orders DB's description, updated Orders DB's tech to Postgres, moved Orders DB into Data",
      expect.stringMatching(/^moved Queue next to (Gateway|Orders DB|Cache)$/),
      "connected Queue → Gateway",
      "connected Gateway → Cache (label: hot reads)",
      "removed the label of Gateway → Orders DB",
    ]);
  });

  it("names connections without a direction", () => {
    const idea = diagram({
      nodes: [
        { id: "a", label: "A" },
        { id: "b", label: "B" },
      ],
    });
    const edge = { id: "e", from: "a", to: "b", style: "line" } as const;
    const joined = applyDiagramChange(idea, { op: "add_edge", edge });
    expect(
      joined.ok && describeDiagramChanges(diffDiagram(idea, joined.spec), idea, joined.spec),
    ).toEqual(["connected A – B"]);
  });

  it.each<[DiagramChange, string]>([
    [{ op: "move", node: "nope", x: 0, y: 0 }, 'unknown node "nope"'],
    [
      { op: "update_node", node: "api", label: "New", group: "front" },
      'node "api": group "front" is not in groups',
    ],
    [
      { op: "add_node", node: { id: "api", label: "API", kind: "service" } },
      'node "api" already exists',
    ],
    [
      { op: "add_edge", edge: { id: "x", from: "api", to: "ghost", style: "sync" } },
      'edge "x": node "ghost" does not exist',
    ],
    [{ op: "remove_edge", edge: "nope" }, 'unknown edge "nope"'],
    [{ op: "remove_group", group: "nope" }, 'unknown group "nope"'],
  ])("refuses %o", (change, error) => {
    expect(applyDiagramChange(shop, change)).toEqual({ ok: false, error });
  });

  it("moves a dropped node between groups", () => {
    const spec = diagram({
      groups: [{ id: "back" }, { id: "solo" }],
      nodes: [
        { id: "api", group: "back" },
        { id: "db", group: "back" },
        { id: "web" },
        { id: "lone", group: "solo" },
      ],
      edges: [
        { from: "web", to: "api" },
        { from: "api", to: "db" },
      ],
    });
    const before = layoutDiagram(spec);
    const dropped = (node: string, x: number, y: number) => {
      const moved = applyDiagramChange(spec, { op: "move", node, x, y });
      return moved.ok && diagramGroupOnDrop(moved.spec, before, layoutDiagram(moved.spec), node);
    };
    const place = (id: string) => before.nodes.get(id) ?? { x: 0, y: 0 };
    expect(dropped("web", place("api").x, place("api").y)).toBe("back");
    expect(dropped("db", place("db").x + 8, place("db").y + 8)).toBeUndefined();
    expect(dropped("db", -2000, -2000)).toBeNull();
    // The only node of its group can't leave it by being moved: the box moves along.
    expect(dropped("lone", -2000, -2000)).toBeUndefined();
  });
});

/** Groups listed so their traffic interleaves, edges skipping ranks and a cycle to the start. */
function platform(direction: "LR" | "TB") {
  const grouped = (group: string, ids: ReadonlyArray<string>) => ids.map((id) => ({ id, group }));
  return diagram({
    direction,
    groups: [{ id: "ui" }, { id: "data" }, { id: "ops" }, { id: "core" }],
    nodes: [
      { id: "user" },
      { id: "admin" },
      { id: "email" },
      ...grouped("ui", ["web", "app", "console"]),
      ...grouped("data", ["pg", "redis", "index", "s3"]),
      ...grouped("ops", ["metrics", "alerts"]),
      ...grouped("core", ["gateway", "orders", "billing", "search"]),
    ],
    edges: [
      "user>web user>app admin>console web>gateway app>gateway console>gateway gateway>orders",
      "gateway>billing gateway>search orders>pg billing>pg orders>redis search>index billing>email",
      "user>search app>s3 web>metrics gateway>metrics pg>metrics metrics>alerts alerts>admin",
      "console>pg",
    ].flatMap((line) =>
      line.split(" ").map((edge) => {
        const [from, to] = edge.split(">");
        return { from, to };
      }),
    ),
  });
}

/** One state feeding three, two answering back, all labelled, plus a link skipping a rank. */
function labelled(direction: "LR" | "TB") {
  return diagram({
    direction,
    nodes: [{ id: "work" }, { id: "blocked" }, { id: "review" }, { id: "done" }],
    edges: [
      { from: "work", to: "blocked", label: "asks" },
      { from: "blocked", to: "work", label: "you answer" },
      { from: "work", to: "review", label: "edits ready [review on]" },
      { from: "review", to: "work", label: "changes requested" },
      { from: "review", to: "done", label: "approved" },
      { from: "work", to: "done", label: "finishes", style: "async" },
      { from: "done", to: "review" },
      { from: "done", to: "done" },
    ],
  });
}

const crowded = diagram({
  groups: Array.from({ length: 5 }, (_, id) => ({ id: `g${id}` })),
  nodes: Array.from({ length: 200 }, (_, id) => ({ id, group: `g${id % 5}` })),
  edges: Array.from({ length: 400 }, (_, i) => ({ from: (i * 7) % 200, to: (i * 13 + 1) % 200 })),
});

function pairs<Item>(items: ReadonlyArray<Item>): ReadonlyArray<readonly [Item, Item]> {
  return items.flatMap((a, index) => items.slice(index + 1).map((b) => [a, b] as const));
}

function onBorder(rect: DiagramRect, point: DiagramPoint): boolean {
  const offsets = [
    point.x - rect.x,
    rect.x + rect.w - point.x,
    point.y - rect.y,
    rect.y + rect.h - point.y,
  ];
  return (
    rectContains(rectInflate(rect, 0.01), point) &&
    offsets.some((offset) => Math.abs(offset) < 0.01)
  );
}

describe("layoutDiagram", () => {
  describe.each([
    ["platform LR", platform("LR")],
    ["platform TB", platform("TB")],
    ["labelled LR", labelled("LR")],
    ["labelled TB", labelled("TB")],
    ["200 nodes", crowded],
  ])("%s", (_name, spec) => {
    const layout = layoutDiagram(spec);
    const rect = (id: string) => layout.nodes.get(id) ?? { x: 0, y: 0, w: 0, h: 0 };

    it("keeps boxes apart and members inside their group", () => {
      const nodeBoxes = pairs([...layout.nodes.values()]);
      expect(nodeBoxes.filter(([a, b]) => rectsIntersect(a, b))).toEqual([]);
      const groupBoxes = pairs([...layout.groups.values()]);
      expect(groupBoxes.filter(([a, b]) => rectsIntersect(a, b))).toEqual([]);
      for (const node of spec.nodes) {
        for (const [id, box] of layout.groups) {
          expect(rectsIntersect(box, rect(node.id))).toBe(node.group === id);
          if (node.group !== id) continue;
          expect(rectContains(box, rectCenter(rect(node.id)))).toBe(true);
          expect(rect(node.id).y - box.y).toBeGreaterThanOrEqual(DIAGRAM_GROUP_HEADER);
        }
      }
    });

    it("runs edges at right angles, border to border and around other boxes", () => {
      for (const edge of spec.edges) {
        const path = layout.edges.get(edge.id);
        if (path === undefined) throw new Error(`no path for ${edge.id}`);
        expect(onBorder(rect(edge.from), pathStart(path))).toBe(true);
        expect(onBorder(rect(edge.to), pathEnd(path))).toBe(true);
        for (const cubic of path.filter(isStraight)) {
          expect(
            Math.min(Math.abs(cubic.from.x - cubic.to.x), Math.abs(cubic.from.y - cubic.to.y)),
          ).toBeLessThan(0.01);
        }
        const points = samplePath(path, 16);
        const struck = spec.nodes.filter(
          (node) =>
            node.id !== edge.from &&
            node.id !== edge.to &&
            points.some((point) => rectContains(rect(node.id), point)),
        );
        expect(struck).toEqual([]);
      }
    });
  });

  it.each(["LR", "TB"] as const)("puts %s labels on their edges, clear of everything", (dir) => {
    const spec = labelled(dir);
    const layout = layoutDiagram(spec);
    const boxes = spec.edges.flatMap((edge) => {
      const point = layout.labels.get(edge.id);
      const path = layout.edges.get(edge.id);
      expect(point === undefined).toBe(edge.label === undefined);
      if (point === undefined || path === undefined || edge.label === undefined) return [];
      expect(pathDistance(path, point)).toBeLessThan(0.01);
      const size = diagramLabelSize(edge.label, edge.style === "async");
      return [rectAround(point, size.w, size.h)];
    });
    expect(boxes).toHaveLength(6);
    expect(pairs(boxes).filter(([a, b]) => rectsIntersect(a, b))).toEqual([]);
    for (const node of layout.nodes.values()) {
      expect(boxes.filter((box) => rectsIntersect(box, node))).toEqual([]);
    }
  });

  it("moves a pinned node without moving the others", () => {
    const before = layoutDiagram(platform("LR"));
    const moved = applyDiagramChange(platform("LR"), { op: "move", node: "pg", x: -500, y: 900 });
    const after = layoutDiagram(moved.ok ? moved.spec : crowded);
    expect(after.nodes.get("pg")).toMatchObject({ x: -500, y: 900 });
    for (const [id, rect] of before.nodes) {
      if (id !== "pg") expect(after.nodes.get(id)).toEqual(rect);
    }
    expect(rectContains(after.groups.get("data") ?? after.bounds, { x: -400, y: 940 })).toBe(true);
  });

  it("finds what is under the pointer", () => {
    const layout = layoutDiagram(
      diagram({ nodes: [{ id: "a" }, { id: "b" }], edges: [{ from: "a", to: "b" }] }),
    );
    const path = layout.edges.get("a->b");
    if (path === undefined) throw new Error("no path");
    expect(diagramNodeAt(layout, { x: 10, y: 10 })).toBe("a");
    expect(diagramNodeAt(layout, pathLabelPoint(path))).toBeUndefined();
    expect(diagramEdgeAt(layout, pathLabelPoint(path), 4)).toBe("a->b");
    expect(diagramEdgeAt(layout, { x: -50, y: -50 }, 4)).toBeUndefined();
  });

  it("orders the turns sharing one gap so they don't cross", () => {
    const positions = (jogs: Parameters<typeof diagramChannels<string>>[0]) =>
      Object.fromEntries(diagramChannels(jogs, 0, 30));
    expect(
      positions([
        { key: "a", enter: 0, leave: 100 },
        { key: "b", enter: 50, leave: 150 },
      ]),
    ).toEqual({ b: 10, a: 20 });
    expect(
      positions([
        { key: "a", enter: 150, leave: 50 },
        { key: "b", enter: 100, leave: 0 },
      ]),
    ).toEqual({ b: 10, a: 20 });
  });

  it("puts what only feeds a late step right before it", () => {
    const { nodes } = layoutDiagram(
      diagram({
        nodes: ["a", "b", "c", "d", "e", "source", "helper"].map((id) => ({ id })),
        edges: [
          { from: "a", to: "b" },
          { from: "b", to: "c" },
          { from: "c", to: "d" },
          { from: "d", to: "e" },
          { from: "source", to: "helper" },
          { from: "helper", to: "e" },
        ],
      }),
    );
    const x = (id: string) => nodes.get(id)?.x;
    expect(x("helper")).toBe(x("d"));
    expect(x("source")).toBe(x("c"));
    expect(x("a")).toBe(0);
  });

  it("keeps consecutive groups in one row and unlinked nodes beside the flow", () => {
    const { nodes, groups } = layoutDiagram(
      diagram({
        groups: [{ id: "one" }, { id: "two" }],
        nodes: [
          { id: "a", group: "one" },
          { id: "b", group: "one" },
          { id: "c", group: "two" },
          { id: "d", group: "two" },
          { id: "extra", group: "two" },
          { id: "readme" },
        ],
        edges: [
          { from: "a", to: "b" },
          { from: "b", to: "c" },
          { from: "c", to: "d" },
        ],
      }),
    );
    const one = groups.get("one")!;
    const two = groups.get("two")!;
    expect(two.x).toBeGreaterThan(one.x + one.w);
    expect(rectsIntersect(two, { ...one, x: two.x })).toBe(true);
    expect(nodes.get("extra")!.x).toBe(nodes.get("c")!.x);
    expect(nodes.get("readme")!.y).toBeGreaterThan(Math.max(one.y + one.h, two.y + two.h));
  });

  it("lays out a board without edges as a grid", () => {
    const { nodes } = layoutDiagram(diagram({ nodes: [0, 1, 2, 3, 4].map((id) => ({ id })) }));
    const at = (id: number) => nodes.get(String(id));
    expect(new Set([0, 1, 2].map((id) => at(id)?.y)).size).toBe(1);
    expect(at(3)?.x).toBe(at(0)?.x);
    expect(at(3)?.y).toBe(at(4)?.y);
  });

  it("tells the agent what came out badly, and nothing about a clean diagram", () => {
    expect(diagramLayoutNotes(labelled("LR"))).toEqual([]);
    expect(diagramLayoutNotes(diagram({ nodes: [{ id: "a" }, { id: "b" }] }))).toEqual([]);
    const ids = Array.from({ length: 9 }, (_, id) => `s${id}`);
    const notes = diagramLayoutNotes(
      diagram({
        nodes: [
          ...ids.map((id) => ({ id })),
          { id: "alone", label: "A title that needs far more than two lines of a card" },
          { id: "remark", kind: "note" },
        ],
        edges: [
          ...ids.slice(1).map((to, index) => ({ from: ids[index], to })),
          { id: "far", from: "s0", to: "s8" },
        ],
      }),
    );
    expect(notes).toEqual([
      "Edges running across most of the diagram: far.",
      "Nodes without edges, set aside from the flow: alone.",
      "Titles too long for their card: alone.",
    ]);
  });

  it("lays out an empty diagram", () => {
    expect(layoutDiagram(diagram({})).bounds).toEqual({ x: 0, y: 0, w: 0, h: 0 });
  });
});

describe("diagram view", () => {
  it("adds a part clear of the ones its arrival moves", () => {
    const chain = diagram({
      nodes: [{ id: "a" }, { id: "b" }, { id: "c" }],
      edges: [
        { from: "a", to: "b" },
        { from: "b", to: "c" },
      ],
    });
    const between = rectCenter(layoutDiagram(chain).nodes.get("b")!);
    const node = { id: "d", label: "d", kind: "service" as const };
    for (const middle of [between, { x: between.x - 160, y: between.y + 60 }]) {
      const place = freeDiagramPlace(chain, node, middle);
      const { nodes } = layoutDiagram({
        ...chain,
        nodes: [...chain.nodes, { ...node, ...place }],
      });
      const added = nodes.get("d")!;
      expect(added).toMatchObject(place);
      for (const id of ["a", "b", "c"]) expect(rectsIntersect(nodes.get(id)!, added)).toBe(false);
    }
  });

  const viewport = { w: 800, h: 400 };

  it("fits the whole diagram, or shows its first card where that would be unreadable", () => {
    const fitted = (bounds: DiagramRect, card: DiagramRect, minZoom: number) =>
      fitDiagramView(
        {
          bounds,
          nodes: new Map([
            ["far", { ...card, x: card.x + 900 }],
            ["first", card],
          ]),
        },
        viewport,
        minZoom,
      );
    const card = { x: 100, y: 50, w: 200, h: 100 };
    expect(fitted(card, card, 0.6)).toEqual({ scale: 1, x: 200, y: 100 });
    const wide = { x: 100, y: 0, w: 4000, h: 100 };
    const readable = fitted(wide, card, 0.6);
    expect(readable.scale).toBe(0.6);
    expect(toDiagramPoint(readable, { x: 24, y: 0 }).x).toBeCloseTo(100);
    expect(fitted(wide, card, 0.1).scale).toBeCloseTo(752 / 4000);
    // A large diagram's own corner is often empty.
    const large = { x: 0, y: 0, w: 4000, h: 4000 };
    const low = { x: 0, y: 2000, w: 200, h: 100 };
    const shown = toDiagramPoint(fitted(large, low, 0.6), { x: 24, y: 200 });
    expect(shown.x).toBeCloseTo(0);
    expect(shown.y).toBeCloseTo(2050);
  });

  it("zooms around the pointer and stops at the limits", () => {
    const view = { scale: 1, x: 30, y: -10 };
    const at = { x: 300, y: 200 };
    const zoomed = zoomDiagramView(view, 1.5, at);
    const under = toDiagramPoint(zoomed, at);
    expect(under.x).toBeCloseTo(toDiagramPoint(view, at).x);
    expect(under.y).toBeCloseTo(toDiagramPoint(view, at).y);
    expect(zoomDiagramView(view, 100, at).scale).toBe(2.5);
  });

  it("drags nodes to where a full layout puts them, keeping what they don't touch", () => {
    const at = (x: number, y: number) =>
      diagram({
        groups: [{ id: "g" }, { id: "still" }],
        nodes: [
          { id: "a", group: "g", x, y },
          { id: "b", group: "g" },
          { id: "c" },
          { id: "d", group: "still" },
          { id: "e" },
        ],
        edges: [
          { id: "ab", from: "a", to: "b" },
          { id: "ca", from: "c", to: "a" },
          { id: "aa", from: "a", to: "a" },
          { id: "de", from: "d", to: "e" },
        ],
      });
    const start = layoutDiagram(at(0, 0));
    const dragged = moveDiagramNodes(at(0, 0), start, ["a"], { x: 130, y: -45 });
    const dropped = layoutDiagram(at(130, -45));
    expect(dragged.nodes).toEqual(dropped.nodes);
    expect(dragged.groups).toEqual(dropped.groups);
    expect(dragged.edges).toEqual(dropped.edges);
    expect(dragged.nodes.get("b")).toBe(start.nodes.get("b"));
    expect(dragged.groups.get("still")).toBe(start.groups.get("still"));
    expect(dragged.edges.get("de")).toBe(start.edges.get("de"));
  });

  it("walks to the nearest node an arrow key points at", () => {
    const layout = layoutDiagram(
      diagram({
        nodes: [
          { id: "a", x: 0, y: 0 },
          { id: "right", x: 400, y: 0 },
          { id: "lower", x: 300, y: 600 },
        ],
      }),
    );
    expect(diagramNodeToward(layout, undefined, "ArrowRight")).toBe("a");
    expect(diagramNodeToward(layout, "a", "ArrowRight")).toBe("right");
    expect(diagramNodeToward(layout, "a", "ArrowDown")).toBe("lower");
    expect(diagramNodeToward(layout, "a", "ArrowLeft")).toBeUndefined();
  });
});

describe("diagram export", () => {
  const spec = diagram({
    direction: "TB",
    groups: [{ id: "end", label: 'The "core"' }],
    nodes: [
      { id: "a-1", label: "API <v2> #1", group: "end", tech: "Go & Rust", status: "planned" },
      { id: "a_1", label: "Jobs", kind: "queue", ref: "src/jobs.ts:12" },
      { id: "db", label: "Orders", kind: "database", status: "risk", description: "a\u0001b" },
    ],
    edges: [
      { from: "a-1", to: "a_1", style: "async", label: "a|b" },
      { from: "a_1", to: "db", style: "data" },
    ],
  });

  it("writes Mermaid that survives any label and id", () => {
    expect(diagramToMermaid({ title: 'My "shop"', spec })).toBe(
      [
        "---",
        'title: "My \\"shop\\""',
        "---",
        "flowchart TB",
        '  subgraph g_end["The #quot;core#quot;"]',
        '    n_a_1["API #lt;v2#gt; #35;1<br/><small>Go #amp; Rust</small>"]',
        "  end",
        '  n_a_1_2[["Jobs"]]',
        '  n_db[("Orders")]',
        '  n_a_1 -.->|"a|b"| n_a_1_2',
        "  n_a_1_2 ==> n_db",
        "  classDef planned stroke-dasharray:5 4",
        "  class n_a_1 planned",
        "  classDef risk stroke:#ef4444,stroke-width:2px",
        "  class n_db risk",
        "  %% n_a_1_2: src/jobs.ts:12",
        "",
      ].join("\n"),
    );
  });

  it("draws flowcharts and mind maps without the words of systems", () => {
    const flow = diagram({
      nodes: [
        { id: "ask", label: "Paid?", kind: "decision" },
        { id: "on", label: "Active", kind: "state" },
        { id: "idea", label: "Pricing", kind: "topic", tech: "Q3" },
      ],
      edges: [
        { from: "ask", to: "on", label: "yes" },
        { from: "on", to: "idea", style: "line" },
      ],
    });
    expect(diagramToMermaid({ title: "Flow", spec: flow }).split("\n").slice(4, -1)).toEqual([
      '  n_ask{"Paid?"}',
      '  n_on(["Active"])',
      '  n_idea("Pricing<br/><small>Q3</small>")',
      '  n_ask -->|"yes"| n_on',
      "  n_on --- n_idea",
    ]);
    const svg = diagramToSvg({ title: "Flow", spec: flow });
    expect(svg).not.toMatch(/DECISION|STATE|TOPIC/);
    expect(svg).toContain(">Q3</text>");
    // Two lines and one arrow head: the plain line has none.
    expect(svg.match(/<path /g)).toHaveLength(3);
  });

  it("draws an SVG that holds the whole diagram and stays valid XML", () => {
    const svg = diagramToSvg({ title: "Shop & co", spec });
    expect(svg).toContain("<title>Shop &amp; co</title>");
    expect(svg).toContain("API &lt;v2&gt; #1");
    expect(svg).toContain(">ab</text>");
    expect(svg.match(/<\w[^>]*(?<!\/)>/g)?.length).toBe(svg.match(/<\/\w+>/g)?.length);
    const box = svg
      .match(/viewBox="(-?[\d.]+) (-?[\d.]+) ([\d.]+) ([\d.]+)"/)
      ?.slice(1)
      .map(Number);
    const { bounds } = layoutDiagram(spec);
    expect(box).toEqual([bounds.x - 24, bounds.y - 24, bounds.w + 48, bounds.h + 48]);
  });

  it("names files and templates", () => {
    expect(diagramFileName("Orders & stock!", "svg")).toBe("orders-stock.svg");
    expect(diagramFileName("//", "mmd")).toBe("diagram.mmd");
    expect(freshDiagramName("Shop", ["shop", "Shop (2)"])).toBe("Shop (3)");
  });
});
