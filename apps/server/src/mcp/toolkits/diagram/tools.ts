import { DiagramInside, OrchestratorMcpFailure, ThreadDiagram } from "@t3tools/contracts";
import { DIAGRAM_TOOL_NAME } from "@t3tools/shared/diagram/tool";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as Diagrams from "../../../diagram/Diagrams.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const JsonObject = Schema.Record(Schema.String, Schema.Json);
// Some models send nested objects as a string.
const LooseObject = Schema.Union([JsonObject, Schema.fromJsonString(JsonObject)]);

const DiagramTool = Tool.make(DIAGRAM_TOOL_NAME, {
  description: `Show, update, read or close a diagram in this thread that the user edits with you on a canvas. Use it when the user asks for a diagram, flowchart, state machine or mind map: architecture, dependencies, data flow, steps, ideas. Asked for a visualization, visual, picture, chart or mockup: html_render, not this, also when it shows parts of a system. Unasked, only when how 4 or more parts connect is the point of your reply. Not for simple answers or decoration; one new diagram per reply.

show: \`spec\` {direction?: "LR"|"TB", groups?: [{id, label, description?, color?}], nodes: [{id, label, kind, group?, description, tech?, status?, ref?, color?, icon?}], edges: [{from, to, label, style?}]}. kind: service, database, queue, cache, client (people and apps that start the flow), external (systems you don't own), storage, function; step, decision (a question, its answers as edge labels), state, topic (an idea in a mind map); note. status: planned, existing, deprecated, risk. style: sync (the plain arrow, default), async, data, dependency, line (no arrow). direction: LR, or TB for flowcharts. ids are short stable slugs. description: one line on what the part does; leave it out for steps, states and topics whose label says it. Edge labels: short verb phrases ("Reads orders"). ref {path, line?, endLine?} opens the part's code; add one for each part that has code here. Leave out x and y; the layout places parts. Keep a big system readable: show the parts, then, when the user wants to look into one, show another diagram with \`inside\`.

update: \`version\` you last saw and \`patch\` {direction?, groups?, nodes?, edges?, remove?: {nodes?, groups?, edges?}} with only what changes. Items merge by id, null clears a field, remove takes ids. An edge's id is "from->to" unless you gave one. Update a diagram already shown instead of showing another. Refused as changed meanwhile: read it, then update what still fits.

The user's edits arrive as a message "I edited the diagram …". They are already applied and they decide: read the diagram, build on them, never undo them.`,
  parameters: Schema.Struct({
    action: Schema.Literals(["show", "update", "read", "close"]),
    id: Schema.optional(
      Schema.String.annotate({
        description: "Stable slug. Omit with read to list the diagrams here.",
      }),
    ),
    title: Schema.optional(Schema.String),
    spec: Schema.optional(LooseObject.annotate({ description: "With show." })),
    patch: Schema.optional(LooseObject.annotate({ description: "With update." })),
    version: Schema.optional(
      Schema.Number.annotate({ description: "With update: the version you last saw." }),
    ),
    inside: Schema.optional(
      DiagramInside.annotate({
        description: "With show: the part of an earlier diagram this one shows the inside of.",
      }),
    ),
    asked: Schema.optional(
      Schema.Literals(["diagram", "visual", "nothing"]).annotate({
        description:
          'With show, required: what the user\'s words asked for. "diagram": a diagram, flowchart, state machine or mind map, or to draw it. "visual": a visualization, visual, picture, chart or mockup; that is html_render\'s job. "nothing": neither.',
      }),
    ),
  }),
  success: Schema.Struct({
    diagram: Schema.optional(
      Schema.Struct({ id: Schema.String, title: Schema.String, version: Schema.Number }),
    ),
    diagrams: Schema.optional(Schema.Array(ThreadDiagram)),
    message: Schema.String,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    Diagrams.Diagrams,
    McpInvocationContext.McpInvocationContext,
    ProjectService.ProjectService,
    ServerSettings.ServerSettingsService,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Diagram")
  // This affects only the caller's thread, not its workspace, so read-only sandboxes and plan mode may use it.
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileDiagramsOff);

export const DiagramToolkit = Toolkit.make(DiagramTool);
