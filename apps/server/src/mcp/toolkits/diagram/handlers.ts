import {
  type DiagramError,
  type DiagramSpec,
  OrchestratorMcpFailure,
  type ThreadDiagram,
} from "@t3tools/contracts";
import { parseDiagram, patchDiagram } from "@t3tools/shared/diagram/model";
import { diagramLayoutNotes } from "@t3tools/shared/diagram/notes";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as Diagrams from "../../../diagram/Diagrams.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { loadCaller } from "../../threadAccess.ts";
import { DiagramToolkit } from "./tools.ts";

const refuse = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const toFailure = (error: DiagramError) =>
  error.code === "storage"
    ? new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message })
    : refuse(error.message);

/** Where the thread's code lives, so an absolute path in a `ref` becomes a relative one. */
const workspaceRoot = Effect.fn("DiagramToolkit.workspaceRoot")(function* () {
  const { caller } = yield* loadCaller();
  if (caller === undefined) return undefined;
  if (caller.worktreePath !== null) return caller.worktreePath;
  const projects = yield* ProjectService.ProjectService;
  const project = yield* projects
    .getById(caller.projectId)
    .pipe(Effect.orElseSucceed(() => Option.none()));
  return Option.getOrUndefined(project)?.workspaceRoot;
});

const counted = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

const sizeOf = (spec: DiagramSpec) =>
  [
    counted(spec.nodes.length, "node"),
    counted(spec.edges.length, "edge"),
    ...(spec.groups.length === 0 ? [] : [counted(spec.groups.length, "group")]),
  ].join(", ");

const layoutAdvice = (spec: DiagramSpec) => {
  const notes = diagramLayoutNotes(spec);
  return notes.length === 0
    ? ""
    : ` ${notes.join(" ")} If an update makes this clearer, make one; never change what the diagram says just to tidy it.`;
};

/** What read tells about each of several diagrams, which in full could be far too much. */
const listed = (diagrams: ReadonlyArray<ThreadDiagram>) =>
  [
    `This thread has ${diagrams.length} diagrams; read one by its id to see its parts:`,
    ...diagrams.map(
      (diagram) =>
        `- "${diagram.title}" (${diagram.id}, v${diagram.version}): ${sizeOf(diagram.spec)}`,
    ),
  ].join("\n");

/** The parts of `diagram` that open another one. */
const insides = (diagram: ThreadDiagram, all: ReadonlyArray<ThreadDiagram>) => {
  const inner = all.flatMap((item) =>
    item.inside?.diagram === diagram.id
      ? [`${item.inside.node} has "${item.title}" (${item.id}, v${item.version})`]
      : [],
  );
  return inner.length === 0 ? "" : ` Diagrams inside its parts: ${inner.join("; ")}.`;
};

const shown = (diagram: ThreadDiagram, verb: string) => ({
  diagram: { id: diagram.id, title: diagram.title, version: diagram.version },
  message: `Diagram "${diagram.title}" (${diagram.id}, v${diagram.version}) is ${verb}: ${sizeOf(diagram.spec)}. The user sees it and can edit it; don't restate it.${layoutAdvice(diagram.spec)}`,
});

export const layer = McpToolAccess.toLayer(DiagramToolkit, {
  t3_diagram: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const { thread } = yield* McpInvocationContext.requireThreadScope(scope, "t3_diagram");
      const { threadId } = thread;
      const diagrams = yield* Diagrams.Diagrams;

      if (input.action === "read") {
        const all = yield* diagrams.list(threadId);
        const found = input.id === undefined ? all : all.filter((item) => item.id === input.id);
        if (input.id !== undefined && found.length === 0) {
          return yield* Diagrams.missingDiagram(input.id, all);
        }
        if (found.length > 1) return { message: listed(found) };
        return {
          diagrams: found,
          message:
            found[0] === undefined
              ? "This thread has no diagrams."
              : `Current state.${insides(found[0], all)}`,
        };
      }

      if (input.action === "show") {
        if (input.asked === undefined) {
          return yield* refuse(
            'show needs "asked", from the user\'s words: "diagram", "visual" (a visualization, picture or chart) or "nothing".',
          );
        }
        if (input.asked === "visual") {
          return yield* refuse(
            "The user asked for a visual, not a diagram to edit. Make it as a page: html_preview, then html_render.",
          );
        }
        const settings = yield* ServerSettings.ServerSettingsService;
        const mode = yield* settings.getSettings.pipe(
          Effect.map((current) => current.agentDiagrams),
          Effect.orElseSucceed(() => "asked" as const),
        );
        if (mode === "asked" && input.asked === "nothing") {
          return yield* refuse(
            "The user wants diagrams only when they ask for one. Answer in text, and don't show one in this thread until they ask.",
          );
        }
        if (input.spec === undefined) return yield* refuse('show needs "spec".');
        const parsed = parseDiagram(input.spec, yield* workspaceRoot());
        if (!parsed.ok) return yield* refuse(parsed.errors.join("\n"));
        if (parsed.spec.nodes.length === 0) return yield* refuse("The diagram has no nodes.");
        return shown(
          yield* diagrams.show({
            threadId,
            id: input.id,
            title: input.title,
            spec: parsed.spec,
            inside: input.inside,
          }),
          "shown",
        );
      }

      const { id, patch, title, version } = input;
      if (id === undefined) return yield* refuse(`${input.action} needs the diagram's "id".`);
      if (input.action === "close") {
        yield* diagrams.remove(threadId, id);
        return { message: `Closed the diagram ${id}.` };
      }
      if (input.spec !== undefined) {
        return yield* refuse(
          'update takes a "patch" with only what changes, not a "spec": a whole spec would undo what the user changed.',
        );
      }
      if (patch === undefined && title === undefined) {
        return yield* refuse('update needs a "patch".');
      }
      if (version === undefined) {
        return yield* refuse(
          "update needs the \"version\" you last saw of the diagram, so it can't undo a change you haven't seen. Read it if you are unsure.",
        );
      }
      const root = yield* workspaceRoot();
      const updated = yield* diagrams.update({
        threadId,
        id,
        version,
        title,
        change: (current) => patchDiagram(current, patch ?? {}, root),
      });
      return shown(updated, updated.version === version ? "unchanged" : "updated");
    }).pipe(Effect.mapError((error) => (error._tag === "DiagramError" ? toFailure(error) : error))),
  ),
});
