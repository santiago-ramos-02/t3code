import type { MemoryObservation, MemoryRelation } from "@t3tools/contracts/memory";
import { describe, expect, it } from "vite-plus/test";

import { brainDrawing } from "./memoryClusters";
import { memoryHistory } from "./memoryHistory";
import {
  buildMemoryGraph,
  memoryContentForDisplay,
  memoryProjectChoices,
  memoryActivity,
  parseMemoryTime,
  pendingConflicts,
  relationsInProject,
  sessionSummaryPreview,
} from "./memoryModel";

const memory = (id: number, extra: Partial<MemoryObservation> = {}): MemoryObservation => ({
  id,
  syncId: `obs-${id}`,
  sessionId: "s1",
  type: "decision",
  title: `Memory ${id}`,
  project: "t3code",
  scope: "project",
  topicKey: null,
  revisionCount: 1,
  createdAt: "2026-10-01 10:00:00",
  updatedAt: "2026-10-01 10:00:00",
  ...extra,
});

const link = (
  source: number,
  target: number,
  relation: string,
  judgmentStatus = "judged",
): MemoryRelation => ({
  syncId: `rel-${source}-${target}`,
  relation,
  judgmentStatus,
  sourceId: `obs-${source}`,
  targetId: `obs-${target}`,
  sourceTitle: `Memory ${source}`,
  targetTitle: `Memory ${target}`,
  updatedAt: "2026-10-01 10:00:00",
});

describe("memory kinds", () => {
  it("keeps all Engram kinds and custom types distinct", () => {
    const kinds = [
      "decision",
      "architecture",
      "pattern",
      "preference",
      "config",
      "bugfix",
      "discovery",
      "learning",
      "passive",
      "session_summary",
      "manual",
      "project_note",
    ];
    const graph = buildMemoryGraph(
      kinds.map((type, id) => memory(id, { type })),
      [],
      null,
    );
    expect(graph.nodes.map((node) => node.group)).toEqual(kinds);
  });
});

describe("buildMemoryGraph", () => {
  it("picks the nearest visible memory across cell boundaries and follows links both ways", () => {
    const graph = buildMemoryGraph(
      [memory(1), memory(2), memory(3, { sessionId: "s2" })],
      [link(2, 3, "related")],
      null,
    );
    const drawing = brainDrawing(
      graph,
      new Map([
        ["obs-1", { x: 15, y: 15 }],
        ["obs-2", { x: 21, y: 21 }],
        ["obs-3", { x: 49, y: 21 }],
        ["hidden", { x: 19, y: 19 }],
      ]),
      new Set(),
    );
    expect(drawing.nearest(19, 19, 11)?.id).toBe("obs-2");
    expect(drawing.nearest(19, 19, 2)).toBeUndefined();
    expect(drawing.nearest(76, 21, 30)?.id).toBe("obs-3");
    const neighbors = (id: string) =>
      drawing.points.get(id)?.links.map(({ neighbor }) => neighbor.node.id);
    expect(neighbors("obs-2")).toEqual(["obs-1", "obs-3"]);
    expect(neighbors("obs-3")).toEqual(["obs-2"]);
  });

  it("reveals a replacement only after the verdict, inside the same map window", () => {
    const verdict = { ...link(2, 1, "supersedes"), updatedAt: "2026-10-01 12:00:00" };
    const graph = buildMemoryGraph(
      [
        memory(0, { createdAt: "2026-09-01 10:00:00" }),
        memory(1),
        memory(2, { createdAt: "2026-10-01 11:00:00" }),
      ],
      [verdict],
      null,
      2,
    );
    const history = memoryHistory(graph, [verdict]);
    expect(history.times).toHaveLength(3);
    expect(history.changedAt(parseMemoryTime(verdict.updatedAt))).toEqual(
      new Set(["obs-1", "obs-2"]),
    );
    const first = history.through(parseMemoryTime("2026-10-01 10:00:00"));
    expect(first.nodes.map((node) => node.id)).toEqual(["obs-1"]);
    expect(first.threads).toEqual([]);
    const both = history.through(parseMemoryTime("2026-10-01 11:00:00"));
    expect(both.threads).toHaveLength(1);
    expect(both.nodes.some((node) => node.superseded)).toBe(false);
    expect(history.through(null).nodes.find((node) => node.id === "obs-1")?.superseded).toBe(true);
  });

  it("links memories that are both present, and skips verdicts that say they are unrelated", () => {
    const graph = buildMemoryGraph(
      [memory(1), memory(2), memory(3)],
      [link(1, 2, "related"), link(2, 9, "related"), link(1, 3, "not_conflict")],
      null,
    );
    expect(graph.edges.map((edge) => [edge.source, edge.target, edge.kind])).toEqual([
      ["obs-1", "obs-2", "related"],
    ]);
  });

  it("marks what was superseded and what is in conflict or waiting for a verdict", () => {
    const graph = buildMemoryGraph(
      [memory(1), memory(2), memory(3), memory(4), memory(5)],
      [link(2, 1, "supersedes"), link(3, 4, "conflicts_with"), link(4, 5, "pending", "pending")],
      null,
    );
    const node = (id: number) => graph.nodes.find((entry) => entry.id === `obs-${id}`);
    expect(node(1)?.superseded).toBe(true);
    expect(node(2)?.superseded).toBe(false);
    expect([3, 4, 5].map((id) => node(id)?.conflicted)).toEqual([true, true, true]);
    expect(node(1)?.conflicted).toBe(false);
  });

  it("keeps one project's memories, and only links inside it", () => {
    const graph = buildMemoryGraph(
      [memory(1), memory(2, { project: "other" })],
      [link(1, 2, "related")],
      "t3code",
    );
    expect(graph.nodes.map((node) => node.id)).toEqual(["obs-1"]);
    expect(graph.edges).toEqual([]);
  });
});

describe("buildMemoryGraph threads and limit", () => {
  it("chains each session's memories in the order they were saved", () => {
    const graph = buildMemoryGraph(
      [
        memory(3, { createdAt: "2026-10-01 12:00:00" }),
        memory(1, { createdAt: "2026-10-01 10:00:00" }),
        memory(9, { sessionId: "s2" }),
        memory(2, { createdAt: "2026-10-01 11:00:00" }),
      ],
      [],
      null,
    );
    expect(graph.threads).toEqual([
      { source: "obs-1", target: "obs-2" },
      { source: "obs-2", target: "obs-3" },
    ]);
  });

  it("keeps the newest memories and says how many it left out", () => {
    const graph = buildMemoryGraph(
      [
        memory(1, { createdAt: "2026-10-01 10:00:00" }),
        memory(2, { createdAt: "2026-10-02 10:00:00" }),
        memory(3, { createdAt: "2026-10-03 10:00:00" }),
      ],
      [link(1, 2, "related")],
      null,
      2,
    );
    expect(graph.nodes.map((node) => node.id)).toEqual(["obs-3", "obs-2"]);
    expect(graph.edges).toEqual([]);
    expect(graph.hidden).toBe(1);
  });
});

describe("relationsInProject", () => {
  it("keeps relations that touch the project's memories", () => {
    const memories = [memory(1), memory(2, { project: "other" }), memory(3, { project: "other" })];
    const relations = [link(1, 2, "related"), link(2, 3, "related")];
    expect(relationsInProject(memories, relations, "t3code").map((r) => r.syncId)).toEqual([
      "rel-1-2",
    ]);
    expect(relationsInProject(memories, relations, null)).toBe(relations);
  });
});

describe("pendingConflicts", () => {
  it("lists relations still waiting for a verdict, newest first", () => {
    const older = { ...link(1, 2, "pending", "pending"), updatedAt: "2026-09-01 10:00:00" };
    const newer = { ...link(3, 4, "pending", "pending"), updatedAt: "2026-10-01 10:00:00" };
    expect(pendingConflicts([older, link(5, 6, "related"), newer]).map((r) => r.syncId)).toEqual([
      newer.syncId,
      older.syncId,
    ]);
  });

  it("drops pairs Engram marked orphaned because one memory was deleted", () => {
    const gone = { ...link(1, 9, "pending", "orphaned"), targetTitle: "" };
    expect(pendingConflicts([gone, link(1, 2, "pending", "pending")]).map((r) => r.syncId)).toEqual(
      ["rel-1-2"],
    );
  });
});

describe("memoryActivity", () => {
  it("counts memories per day over the window, oldest first, with empty days", () => {
    const now = parseMemoryTime("2026-10-03 12:00:00");
    const counts = [
      { day: "2026-10-03", project: "t3code", count: 2 },
      { day: "2026-10-03", project: "engram", count: 5 },
      { day: "2026-10-01", project: "t3code", count: 1 },
      { day: "2026-08-01", project: "t3code", count: 9 },
    ];
    expect(memoryActivity(counts, null, 3, now)).toEqual([
      { day: "2026-10-01", count: 1 },
      { day: "2026-10-02", count: 0 },
      { day: "2026-10-03", count: 7 },
    ]);
    expect(memoryActivity(counts, "t3code", 3, now).map((entry) => entry.count)).toEqual([1, 0, 2]);
  });
});

describe("parseMemoryTime", () => {
  it("reads Engram's UTC timestamps", () => {
    expect(new Date(parseMemoryTime("2026-10-01 10:00:00")).toISOString()).toBe(
      "2026-10-01T10:00:00.000Z",
    );
    expect(new Date(parseMemoryTime("2026-10-01T10:00:00Z")).toISOString()).toBe(
      "2026-10-01T10:00:00.000Z",
    );
    // Session times carry Go's nanoseconds.
    expect(new Date(parseMemoryTime("2026-10-03 06:20:28.579015200")).toISOString()).toBe(
      "2026-10-03T06:20:28.579Z",
    );
  });
});

describe("memoryProjectChoices", () => {
  const project = (title: string, workspaceRoot: string, repositoryName?: string) => ({
    title,
    workspaceRoot,
    repositoryIdentity: repositoryName === undefined ? null : { name: repositoryName },
  });

  const choices = (
    engramProjects: ReadonlyArray<string>,
    projects: ReadonlyArray<ReturnType<typeof project>>,
  ) =>
    memoryProjectChoices(
      engramProjects.map((name) => ({ name, observationCount: 1, sessionCount: 1 })),
      projects,
    ).map((choice) => [choice.name, choice.label, choice.project?.title ?? null]);

  it("names a project after the T3 project whose folder or title it is", () => {
    expect(
      choices(
        ["mappstock", "geolibre", "ivp"],
        // A Windows checkout without a remote: Engram names it after the folder.
        [project("Mapp Stock", "C:\\Users\\me\\MappStock\\"), project("GeoLibre", "/code/geo")],
      ),
    ).toEqual([
      ["mappstock", "Mapp Stock", "Mapp Stock"],
      ["geolibre", "GeoLibre", "GeoLibre"],
      ["ivp", "ivp", null],
    ]);
  });

  it("keeps Engram's name when a T3 project only shares the repository", () => {
    // A T3 project opened on a subfolder of the t3code clone, beside the clone itself.
    const subfolder = project("server", "/code/t3code/apps/server", "t3code");
    expect(choices(["t3code"], [subfolder])).toEqual([["t3code", "t3code", "server"]]);
    const clone = project("t3code", "/code/t3code", "t3code");
    expect(choices(["t3code"], [subfolder, clone])).toEqual([["t3code", "t3code", "t3code"]]);
  });

  it("reads names the way Engram canonicalizes them, and leaves out empty projects", () => {
    expect(choices(["my-repo_x"], [project("x", "/a/My--Repo__X")])).toEqual([
      ["my-repo_x", "x", "x"],
    ]);
    expect(
      memoryProjectChoices([{ name: "pi-smoke", observationCount: 0, sessionCount: 1 }], []),
    ).toEqual([]);
  });
});

describe("memoryContentForDisplay", () => {
  it("gives each labeled field its own paragraph", () => {
    expect(memoryContentForDisplay("**What**: a. **Why**: b **Where**: c")).toBe(
      "**What**: a.\n\n**Why**: b\n\n**Where**: c",
    );
    expect(memoryContentForDisplay("**What**: a\n**Why**: b\n\n\n**Learned**: c")).toBe(
      "**What**: a\n\n**Why**: b\n\n**Learned**: c",
    );
  });

  it("leaves the opening field and other bold text alone", () => {
    expect(memoryContentForDisplay("  **What**: a and **bold**: kept")).toBe(
      "**What**: a and **bold**: kept",
    );
  });
});

describe("sessionSummaryPreview", () => {
  it("reads the first paragraph past the headings, without Markdown marks", () => {
    expect(
      sessionSummaryPreview(
        "## Goal\nShip the **Memory** page\nfor web.\n\n## Instructions\n- Do it all",
      ),
    ).toBe("Ship the Memory page for web.");
  });

  it("is empty for a summary that is only headings", () => {
    expect(sessionSummaryPreview("## Goal\n\n## Next")).toBe("");
  });
});
