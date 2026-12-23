import type { DiagramSpec, ThreadDiagram } from "@t3tools/contracts/diagram";
import { patchDiagram } from "@t3tools/shared/diagram/model";
import { describe, expect, it } from "vite-plus/test";

import {
  diagramSendFailed,
  diagramSent,
  discardDiagramEdits,
  editDiagram,
  openDiagramEdits,
  pendingDiagramChanges,
  receiveDiagram,
  redoDiagramEdit,
  startSendingDiagram,
  undoDiagramEdit,
} from "./diagramEdits.ts";

const first: ThreadDiagram = {
  id: "shop",
  title: "Shop",
  version: 1,
  updatedBy: "agent",
  updatedAt: "2026-12-21T00:00:00.000Z",
  spec: {
    direction: "LR",
    groups: [],
    nodes: [
      { id: "api", label: "API", kind: "service" },
      { id: "db", label: "DB", kind: "database" },
    ],
    edges: [{ id: "api->db", from: "api", to: "db", style: "sync" }],
  },
};

function next(diagram: ThreadDiagram, patch: unknown): ThreadDiagram {
  const result = patchDiagram(diagram.spec, patch);
  if (!result.ok) throw new Error(result.errors.join("\n"));
  return { ...diagram, version: diagram.version + 1, spec: result.spec };
}

const accepted = (spec: DiagramSpec): ThreadDiagram => ({
  ...first,
  version: 2,
  updatedBy: "user",
  spec,
});

const renameApi = { op: "update_node", node: "api", label: "Gateway" } as const;
const moveDb = { op: "move", node: "db", x: 40, y: 60 } as const;

describe("diagram edits", () => {
  it("undoes and redoes one edit at a time", () => {
    let edits = editDiagram(openDiagramEdits(first), [renameApi]);
    edits = editDiagram(edits, [moveDb]);
    const dragged = edits.working;
    expect(pendingDiagramChanges(edits)).toEqual([renameApi, moveDb]);

    edits = undoDiagramEdit(edits);
    expect(pendingDiagramChanges(edits)).toEqual([renameApi]);
    expect(redoDiagramEdit(edits).working).toEqual(dragged);
    expect(pendingDiagramChanges(undoDiagramEdit(edits))).toEqual([]);
  });

  it("says why an edit was refused and keeps everything as it was", () => {
    const edits = editDiagram(openDiagramEdits(first), [
      renameApi,
      { op: "remove_node", node: "ghost" },
    ]);
    expect(edits.refused).toBe('unknown node "ghost"');
    expect(edits.working).toBe(first.spec);
    expect(edits.undo).toEqual([]);
  });

  it("starts over when a closed diagram's id is drawn again", () => {
    const sent = receiveDiagram(openDiagramEdits(first), accepted(first.spec));
    expect(receiveDiagram(sent, first)).toBe(sent);
    const redrawn = { ...first, updatedAt: "2026-12-21T01:00:00.000Z" };
    expect(receiveDiagram(sent, redrawn)).toEqual(openDiagramEdits(redrawn));
  });

  it("replays unsent edits on the agent's newer version and counts those that no longer fit", () => {
    const edits = editDiagram(openDiagramEdits(first), [renameApi, moveDb]);
    const second = next(first, {
      nodes: [{ id: "cache", label: "cache" }],
      remove: { nodes: ["db"] },
    });
    const rebased = receiveDiagram(edits, second);
    expect(rebased).toMatchObject({ version: 2, dropped: 1, undo: [] });
    expect(pendingDiagramChanges(rebased)).toEqual([renameApi]);
    expect(rebased.working.nodes.map((node) => node.label)).toEqual(["Gateway", "cache"]);
    expect(receiveDiagram(rebased, first)).toBe(rebased);
  });

  it("keeps edits made while sending, whichever of the echo and the answer comes first", () => {
    const sending = startSendingDiagram(editDiagram(openDiagramEdits(first), [renameApi]));
    const echo = accepted(sending.working);
    const later = editDiagram(sending, [moveDb]);
    const echoFirst = diagramSent(receiveDiagram(later, echo), echo);
    const answerFirst = receiveDiagram(diagramSent(later, echo), echo);
    for (const edits of [echoFirst, answerFirst]) {
      expect(edits).toMatchObject({ version: 2, send: { status: "sent" } });
      expect(pendingDiagramChanges(edits)).toEqual([moveDb]);
      expect(edits.undo).toHaveLength(2);
      const answered = receiveDiagram(
        edits,
        next(echo, { nodes: [{ id: "cache", label: "cache" }] }),
      );
      expect(answered.send).toEqual({ status: "idle" });
    }
  });

  it("keeps the edits after a failed send, and discards them as an undoable step", () => {
    const sending = startSendingDiagram(editDiagram(openDiagramEdits(first), [renameApi]));
    expect(discardDiagramEdits(sending)).toBe(sending);
    const failed = diagramSendFailed(sending, "The agent changed it");
    expect(failed.send).toEqual({ status: "failed", error: "The agent changed it" });
    expect(pendingDiagramChanges(failed)).toEqual([renameApi]);
    const discarded = discardDiagramEdits(failed);
    expect(pendingDiagramChanges(discarded)).toEqual([]);
    expect(pendingDiagramChanges(undoDiagramEdit(discarded))).toEqual([renameApi]);
  });
});
