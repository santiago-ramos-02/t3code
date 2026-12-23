import * as Schema from "effect/Schema";

import { IsoDateTime, ThreadId } from "./baseSchemas.ts";

/**
 * Diagrams the user and an agent edit together. The shapes and the change list follow Gentle
 * Desktop's `gentle_ui` diagrams, plus what flowcharts, state machines and mind maps need.
 */

export const DIAGRAM_LIMITS = {
  nodes: 200,
  edges: 400,
  groups: 50,
  id: 64,
  label: 80,
  text: 1_000,
  path: 1_000,
  errors: 10,
  note: 4_000,
  changes: 2_000,
  /** Diagrams in a thread, and saved templates. */
  stored: 100,
} as const;

export const DiagramNodeKind = Schema.Literals([
  "service",
  "database",
  "queue",
  "cache",
  "client",
  "external",
  "storage",
  "function",
  "step",
  "decision",
  "state",
  "topic",
  "note",
]);
export type DiagramNodeKind = typeof DiagramNodeKind.Type;

export const DiagramStatus = Schema.Literals(["planned", "existing", "deprecated", "risk"]);
export type DiagramStatus = typeof DiagramStatus.Type;

/** `line` has no arrow: it relates two parts without a direction. */
export const DiagramEdgeStyle = Schema.Literals(["sync", "async", "data", "dependency", "line"]);
export type DiagramEdgeStyle = typeof DiagramEdgeStyle.Type;

export const DiagramDirection = Schema.Literals(["LR", "TB"]);
export type DiagramDirection = typeof DiagramDirection.Type;

export const DiagramColor = Schema.Literals([
  "blue",
  "green",
  "yellow",
  "red",
  "purple",
  "teal",
  "pink",
  "gold",
  "gray",
]);
export type DiagramColor = typeof DiagramColor.Type;

/** Code a node stands for. `path` is relative to the thread's workspace; lines are 1-based. */
export const DiagramCodeRef = Schema.Struct({
  path: Schema.String,
  line: Schema.optionalKey(Schema.Number),
  endLine: Schema.optionalKey(Schema.Number),
});
export type DiagramCodeRef = typeof DiagramCodeRef.Type;

export const DiagramNode = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  kind: DiagramNodeKind,
  group: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.String),
  tech: Schema.optionalKey(Schema.String),
  status: Schema.optionalKey(DiagramStatus),
  /** Set together, and only when someone placed the node; otherwise the layout places it. */
  x: Schema.optionalKey(Schema.Number),
  y: Schema.optionalKey(Schema.Number),
  ref: Schema.optionalKey(DiagramCodeRef),
  color: Schema.optionalKey(DiagramColor),
  /** A Lucide icon name. */
  icon: Schema.optionalKey(Schema.String),
});
export type DiagramNode = typeof DiagramNode.Type;

export const DiagramEdge = Schema.Struct({
  id: Schema.String,
  from: Schema.String,
  to: Schema.String,
  label: Schema.optionalKey(Schema.String),
  style: DiagramEdgeStyle,
  color: Schema.optionalKey(DiagramColor),
});
export type DiagramEdge = typeof DiagramEdge.Type;

export const DiagramGroup = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  description: Schema.optionalKey(Schema.String),
  color: Schema.optionalKey(DiagramColor),
});
export type DiagramGroup = typeof DiagramGroup.Type;

export const DiagramSpec = Schema.Struct({
  direction: DiagramDirection,
  groups: Schema.Array(DiagramGroup),
  nodes: Schema.Array(DiagramNode),
  edges: Schema.Array(DiagramEdge),
});
export type DiagramSpec = typeof DiagramSpec.Type;

/** `null` clears a field; a missing key leaves it as it is. */
export const DiagramChange = Schema.Union([
  Schema.Struct({
    op: Schema.Literal("move"),
    node: Schema.String,
    x: Schema.Finite,
    y: Schema.Finite,
  }),
  Schema.Struct({
    op: Schema.Literal("update_node"),
    node: Schema.String,
    label: Schema.optionalKey(Schema.String),
    kind: Schema.optionalKey(DiagramNodeKind),
    group: Schema.optionalKey(Schema.NullOr(Schema.String)),
    description: Schema.optionalKey(Schema.NullOr(Schema.String)),
    tech: Schema.optionalKey(Schema.NullOr(Schema.String)),
    status: Schema.optionalKey(Schema.NullOr(DiagramStatus)),
  }),
  Schema.Struct({ op: Schema.Literal("add_node"), node: DiagramNode }),
  Schema.Struct({ op: Schema.Literal("remove_node"), node: Schema.String }),
  Schema.Struct({ op: Schema.Literal("add_edge"), edge: DiagramEdge }),
  Schema.Struct({
    op: Schema.Literal("update_edge"),
    edge: Schema.String,
    label: Schema.optionalKey(Schema.NullOr(Schema.String)),
    style: Schema.optionalKey(DiagramEdgeStyle),
  }),
  Schema.Struct({ op: Schema.Literal("remove_edge"), edge: Schema.String }),
  Schema.Struct({ op: Schema.Literal("add_group"), group: DiagramGroup }),
  Schema.Struct({
    op: Schema.Literal("update_group"),
    group: Schema.String,
    label: Schema.optionalKey(Schema.String),
    description: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
  Schema.Struct({ op: Schema.Literal("remove_group"), group: Schema.String }),
  Schema.Struct({ op: Schema.Literal("set_direction"), direction: DiagramDirection }),
]);
export type DiagramChange = typeof DiagramChange.Type;

/** A part of another diagram in the same thread, for the diagram that shows what is inside it. */
export const DiagramInside = Schema.Struct({ diagram: Schema.String, node: Schema.String });
export type DiagramInside = typeof DiagramInside.Type;

export const ThreadDiagram = Schema.Struct({
  /** A slug, unique in its thread. */
  id: Schema.String,
  title: Schema.String,
  /** Either end may be gone by now; the diagram then stands on its own. */
  inside: Schema.optionalKey(DiagramInside),
  /** Goes up by one with every accepted change, whoever made it. */
  version: Schema.Number,
  spec: DiagramSpec,
  updatedBy: Schema.Literals(["agent", "user"]),
  updatedAt: IsoDateTime,
});
export type ThreadDiagram = typeof ThreadDiagram.Type;

export const ThreadDiagrams = Schema.Struct({
  threadId: ThreadId,
  diagrams: Schema.Array(ThreadDiagram),
});
export type ThreadDiagrams = typeof ThreadDiagrams.Type;

/** A diagram the user saved to start others from. */
export const DiagramTemplate = Schema.Struct({
  /** Unique, whatever its case. */
  name: Schema.String,
  spec: DiagramSpec,
  savedAt: IsoDateTime,
});
export type DiagramTemplate = typeof DiagramTemplate.Type;

export const DiagramTemplates = Schema.Struct({ templates: Schema.Array(DiagramTemplate) });
export type DiagramTemplates = typeof DiagramTemplates.Type;

export const DiagramsSubscribeInput = Schema.Struct({ threadId: ThreadId });
export type DiagramsSubscribeInput = typeof DiagramsSubscribeInput.Type;

/** What a user does to a thread's diagrams, and to their saved templates. */
export const DiagramAction = Schema.Union([
  /** Applies the user's edits to version `version` and tells the thread's agent. */
  Schema.Struct({
    action: Schema.Literal("send"),
    threadId: ThreadId,
    id: Schema.String,
    version: Schema.Number,
    changes: Schema.Array(DiagramChange).check(Schema.isMaxLength(DIAGRAM_LIMITS.changes)),
    note: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(DIAGRAM_LIMITS.note))),
    /** Also asks the agent to put the diagram in the project's docs. */
    document: Schema.optionalKey(Schema.Boolean),
  }),
  /** Puts a new diagram in the thread. The agent hears of it once the user sends it. */
  Schema.Struct({
    action: Schema.Literal("add"),
    threadId: ThreadId,
    title: Schema.String,
    spec: DiagramSpec,
    inside: Schema.optionalKey(DiagramInside),
  }),
  Schema.Struct({ action: Schema.Literal("remove"), threadId: ThreadId, id: Schema.String }),
  /** Replaces the template of that name. */
  Schema.Struct({
    action: Schema.Literal("save_template"),
    name: Schema.String,
    spec: DiagramSpec,
    /** The template's name so far, when this renames it. */
    replaces: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({ action: Schema.Literal("delete_template"), name: Schema.String }),
]);
export type DiagramAction = typeof DiagramAction.Type;

export const DiagramActionResult = Schema.Struct({
  /** The diagram as it is now, for `send` and `add`. */
  diagram: Schema.NullOr(ThreadDiagram),
});
export type DiagramActionResult = typeof DiagramActionResult.Type;

export class DiagramError extends Schema.TaggedError<DiagramError>()("DiagramError", {
  /** `stale`: the diagram moved on; the same edits can be sent again on its new version. */
  code: Schema.Literals(["stale", "invalid", "not_found", "undelivered", "storage"]),
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}
