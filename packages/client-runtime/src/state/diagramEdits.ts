import type { DiagramChange, DiagramSpec, ThreadDiagram } from "@t3tools/contracts/diagram";
import {
  applyDiagramChange,
  applyDiagramChanges,
  diffDiagram,
} from "@t3tools/shared/diagram/changes";

const UNDO_DEPTH = 100;

export type DiagramSendState =
  | { readonly status: "idle" }
  /** What went out, so its echo is told apart from a change by the agent. */
  | { readonly status: "sending"; readonly spec: DiagramSpec }
  | { readonly status: "sent" }
  | { readonly status: "failed"; readonly error: string };

/** One user's edits on top of the diagram's latest version, until they send them. */
export interface DiagramEdits {
  readonly version: number;
  readonly updatedAt: string;
  /** The latest version the server has. */
  readonly base: DiagramSpec;
  /** `base` plus the edits not sent yet: what the canvas shows. */
  readonly working: DiagramSpec;
  readonly undo: ReadonlyArray<DiagramSpec>;
  readonly redo: ReadonlyArray<DiagramSpec>;
  readonly send: DiagramSendState;
  /** Why the last edit was refused. */
  readonly refused: string | undefined;
  /** Unsent edits a newer version made impossible. */
  readonly dropped: number;
}

export function openDiagramEdits(diagram: ThreadDiagram): DiagramEdits {
  return {
    version: diagram.version,
    updatedAt: diagram.updatedAt,
    base: diagram.spec,
    working: diagram.spec,
    undo: [],
    redo: [],
    send: { status: "idle" },
    refused: undefined,
    dropped: 0,
  };
}

export function pendingDiagramChanges(edits: DiagramEdits): ReadonlyArray<DiagramChange> {
  return edits.base === edits.working ? [] : diffDiagram(edits.base, edits.working);
}

/** A new edit answers for the last send's result and refusal. */
function settled(send: DiagramSendState): DiagramSendState {
  return send.status === "sending" ? send : { status: "idle" };
}

/**
 * A version from the server. The unsent edits are replayed on top of it, those that still apply;
 * undo starts over, because its steps belong to the previous version.
 * A diagram closed and drawn again under its old id counts from 1: a different one.
 */
export function receiveDiagram(edits: DiagramEdits, diagram: ThreadDiagram): DiagramEdits {
  if (diagram.version <= edits.version) {
    return diagram.updatedAt > edits.updatedAt ? openDiagramEdits(diagram) : edits;
  }
  if (edits.send.status === "sending" && diffDiagram(edits.send.spec, diagram.spec).length === 0) {
    return {
      ...edits,
      version: diagram.version,
      updatedAt: diagram.updatedAt,
      base: diagram.spec,
      send: { status: "sent" },
    };
  }
  let working = diagram.spec;
  let dropped = 0;
  for (const change of pendingDiagramChanges(edits)) {
    const result = applyDiagramChange(working, change);
    if (result.ok) working = result.spec;
    else dropped += 1;
  }
  return {
    ...edits,
    version: diagram.version,
    updatedAt: diagram.updatedAt,
    base: diagram.spec,
    working,
    undo: [],
    redo: [],
    send: edits.send.status === "sent" ? { status: "idle" } : edits.send,
    refused: undefined,
    dropped,
  };
}

/** Applies the user's changes as one undo step, all or none. */
export function editDiagram(
  edits: DiagramEdits,
  changes: ReadonlyArray<DiagramChange>,
): DiagramEdits {
  const result = applyDiagramChanges(edits.working, changes);
  if (!result.ok) return { ...edits, refused: result.error };
  if (diffDiagram(edits.working, result.spec).length === 0) return edits;
  return {
    ...edits,
    working: result.spec,
    undo: [...edits.undo, edits.working].slice(-UNDO_DEPTH),
    redo: [],
    send: settled(edits.send),
    refused: undefined,
    dropped: 0,
  };
}

export function undoDiagramEdit(edits: DiagramEdits): DiagramEdits {
  const working = edits.undo.at(-1);
  if (working === undefined) return edits;
  return {
    ...edits,
    working,
    undo: edits.undo.slice(0, -1),
    redo: [...edits.redo, edits.working],
    send: settled(edits.send),
    refused: undefined,
  };
}

export function redoDiagramEdit(edits: DiagramEdits): DiagramEdits {
  const working = edits.redo.at(-1);
  if (working === undefined) return edits;
  return {
    ...edits,
    working,
    undo: [...edits.undo, edits.working],
    redo: edits.redo.slice(0, -1),
    send: settled(edits.send),
    refused: undefined,
  };
}

/** Back to the server's version, as an edit the user can undo. */
export function discardDiagramEdits(edits: DiagramEdits): DiagramEdits {
  if (edits.send.status === "sending" || edits.base === edits.working) return edits;
  return {
    ...edits,
    working: edits.base,
    undo: [...edits.undo, edits.working].slice(-UNDO_DEPTH),
    redo: [],
    send: { status: "idle" },
    refused: undefined,
    dropped: 0,
  };
}

export function startSendingDiagram(edits: DiagramEdits): DiagramEdits {
  return { ...edits, send: { status: "sending", spec: edits.working }, dropped: 0 };
}

/** The server took what was sent. Edits made since stay pending. */
export function diagramSent(edits: DiagramEdits, diagram: ThreadDiagram): DiagramEdits {
  const received = receiveDiagram(edits, diagram);
  return received.send.status === "sending" ? { ...received, send: { status: "sent" } } : received;
}

/** The edits stay, to send again. */
export function diagramSendFailed(edits: DiagramEdits, error: string): DiagramEdits {
  return edits.send.status === "sending" ? { ...edits, send: { status: "failed", error } } : edits;
}
