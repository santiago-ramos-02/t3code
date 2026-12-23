// oxlint-disable effecttsgo/node-builtin-import -- a file name from a thread id is a synchronous sha256
import * as NodeCrypto from "node:crypto";

import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  DIAGRAM_LIMITS,
  type DiagramAction,
  type DiagramChange,
  DiagramError,
  type DiagramInside,
  type DiagramSpec,
  DiagramTemplates,
  type ThreadDiagram,
  ThreadDiagrams,
} from "@t3tools/contracts/diagram";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { applyDiagramChanges, describeDiagramChanges } from "@t3tools/shared/diagram/changes";
import { diagramToMermaid } from "@t3tools/shared/diagram/export";
import {
  type DiagramParseResult,
  diagramText,
  freshDiagramId,
  parseDiagram,
} from "@t3tools/shared/diagram/model";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";

type SendInput = Extract<DiagramAction, { readonly action: "send" }>;

/** The diagrams users and agents edit together: one file per thread, plus saved templates. */
export class Diagrams extends Context.Service<
  Diagrams,
  {
    readonly list: (
      threadId: ThreadId,
    ) => Effect.Effect<ReadonlyArray<ThreadDiagram>, DiagramError>;
    readonly subscribe: (threadId: ThreadId) => Stream.Stream<ThreadDiagrams>;
    /** A new diagram by an agent. */
    readonly show: (input: {
      readonly threadId: ThreadId;
      readonly id?: string | undefined;
      readonly title?: string | undefined;
      readonly spec: DiagramSpec;
      readonly inside?: DiagramInside | undefined;
    }) => Effect.Effect<ThreadDiagram, DiagramError>;
    /** An agent's change to version `version`; refused when someone changed the diagram since. */
    readonly update: (input: {
      readonly threadId: ThreadId;
      readonly id: string;
      readonly version: number;
      readonly title?: string | undefined;
      readonly change: (spec: DiagramSpec) => DiagramParseResult;
    }) => Effect.Effect<ThreadDiagram, DiagramError>;
    readonly add: (input: {
      readonly threadId: ThreadId;
      readonly title: string;
      readonly spec: DiagramSpec;
      readonly inside?: DiagramInside | undefined;
    }) => Effect.Effect<ThreadDiagram, DiagramError>;
    readonly remove: (threadId: ThreadId, id: string) => Effect.Effect<void, DiagramError>;
    /** Applies the user's edits and hands `deliver` the message that tells the agent about them. */
    readonly send: <E>(
      input: Omit<SendInput, "action">,
      deliver: (message: string) => Effect.Effect<void, E>,
    ) => Effect.Effect<ThreadDiagram, DiagramError | E>;
    /** Gives a forked thread its own copies. */
    readonly copy: (from: ThreadId, to: ThreadId) => Effect.Effect<void, DiagramError>;
    readonly forget: (threadId: ThreadId) => Effect.Effect<void>;
    readonly subscribeTemplates: Stream.Stream<DiagramTemplates>;
    readonly saveTemplate: (
      name: string,
      spec: DiagramSpec,
      replaces?: string,
    ) => Effect.Effect<void, DiagramError>;
    readonly deleteTemplate: (name: string) => Effect.Effect<void, DiagramError>;
  }
>()("t3/diagram/Diagrams") {}

const TEMPLATES = "templates";
const UNTITLED = "Diagram";

const threadFile = Schema.fromJsonString(ThreadDiagrams);
const templatesFile = Schema.fromJsonString(DiagramTemplates);

const fail = (code: DiagramError["code"], message: string) => new DiagramError({ code, message });

const checked = (result: DiagramParseResult) =>
  result.ok ? Effect.succeed(result.spec) : Effect.fail(fail("invalid", result.errors.join("\n")));

export const missingDiagram = (id: string, diagrams: ReadonlyArray<ThreadDiagram>) =>
  fail(
    "not_found",
    diagrams.length === 0
      ? `There is no diagram "${id}": this thread has none.`
      : `There is no diagram "${id}". This thread has: ${diagrams.map((item) => item.id).join(", ")}.`,
  );

/** What the agent reads, and the user sees, once their edits are applied. */
function diagramEditsMessage(input: {
  readonly diagram: ThreadDiagram;
  readonly before: DiagramSpec;
  readonly changes: ReadonlyArray<DiagramChange>;
  readonly note?: string | undefined;
  readonly document?: boolean | undefined;
  /** The agent already knows this version, so only the request to document it is news. */
  readonly known?: boolean | undefined;
}): string {
  const { diagram, changes } = input;
  const name = (now: string) =>
    `the diagram “${diagram.title}” (\`${diagram.id}\`, ${now}v${diagram.version})`;
  const note = input.note?.trim();
  const place =
    diagram.inside === undefined
      ? ""
      : ` inside the part \`${diagram.inside.node}\` of \`${diagram.inside.diagram}\``;
  const news =
    changes.length === 0
      ? `I added ${name("now ")}${place}.`
      : `I edited ${name("now ")}:\n\n${describeDiagramChanges(changes, input.before, diagram.spec)
          .map((sentence) => `- ${sentence}`)
          .join("\n")}`;
  return [
    ...(input.known === true ? [] : [news]),
    ...(note === undefined || note === "" ? [] : [note]),
    ...(input.document === true
      ? [
          `Add ${input.known === true ? name("") : "it"} to the project's documentation as Mermaid: put it where it belongs under docs/ (extend a fitting file or create one), with a short introduction, and tell me where it went.`,
          `\`\`\`mermaid\n${diagramToMermaid(diagram)}\`\`\``,
        ]
      : []),
  ].join("\n\n");
}

const make = Effect.gen(function* () {
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const directory = path.join(stateDir, "diagrams");
  const locks = yield* KeyedLock.make<string>();
  // Subscribers read the file again, so a signal only names what changed.
  const changes = yield* PubSub.unbounded<string>();

  const fileOf = (key: string) =>
    path.join(
      directory,
      key === TEMPLATES
        ? "templates.json"
        : `${NodeCrypto.createHash("sha256").update(key).digest("hex")}.json`,
    );

  const read = <A, I extends string>(key: string, codec: Schema.Codec<A, I>, empty: A) =>
    fs.readFileString(fileOf(key)).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(codec)),
      Effect.catchIf(
        (error) => error._tag === "PlatformError" && error.reason._tag === "NotFound",
        () => Effect.succeed(empty),
      ),
      Effect.mapError(
        (cause) =>
          new DiagramError({ code: "storage", message: "Could not read the diagrams.", cause }),
      ),
    );

  const write = <A, I extends string>(key: string, codec: Schema.Codec<A, I>, value: A) =>
    Schema.encodeEffect(codec)(value).pipe(
      Effect.flatMap((contents) =>
        writeFileStringAtomically({ filePath: fileOf(key), contents }).pipe(
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.provideService(Path.Path, path),
          Effect.provideService(HostProcess.Platform, platform),
        ),
      ),
      Effect.mapError(
        (cause) =>
          new DiagramError({ code: "storage", message: "Could not save the diagram.", cause }),
      ),
    );

  const readThread = (threadId: ThreadId) =>
    read(threadId, threadFile, { threadId, diagrams: [] }).pipe(
      Effect.map((stored) => stored.diagrams),
    );
  const writeThread = (threadId: ThreadId, diagrams: ReadonlyArray<ThreadDiagram>) =>
    write(threadId, threadFile, { threadId, diagrams });
  const readTemplates = read(TEMPLATES, templatesFile, { templates: [] });

  const follow = <A>(key: string, current: Effect.Effect<A, DiagramError>, empty: A) => {
    // An unreadable file must not end a subscription that later writes would repair.
    const shown = current.pipe(
      Effect.catch((error) => Effect.logWarning(error.message, error).pipe(Effect.as(empty))),
    );
    return Stream.unwrap(
      Effect.gen(function* () {
        // Subscribe before reading so a change between the two is not lost.
        const subscription = yield* PubSub.subscribe(changes);
        return Stream.concat(
          Stream.fromEffect(shown),
          Stream.fromSubscription(subscription).pipe(
            Stream.filter((changed) => changed === key),
            Stream.mapEffect(() => shown),
          ),
        );
      }),
    );
  };

  /** Runs one change of a thread's or the templates' file, then tells subscribers. */
  const changing = <A, E>(key: string, effect: Effect.Effect<A, E>) =>
    locks.withLock(
      key,
      effect.pipe(
        Effect.tap(() => PubSub.publish(changes, key)),
        Effect.uninterruptible,
      ),
    );

  const stamped = (diagram: Omit<ThreadDiagram, "updatedAt">): Effect.Effect<ThreadDiagram> =>
    Effect.map(DateTime.now, (now) => ({ ...diagram, updatedAt: DateTime.formatIso(now) }));

  const roomFor = (diagrams: ReadonlyArray<ThreadDiagram>) =>
    diagrams.length < DIAGRAM_LIMITS.stored
      ? Effect.void
      : Effect.fail(
          fail(
            "invalid",
            `This thread already has ${DIAGRAM_LIMITS.stored} diagrams. Close one first.`,
          ),
        );

  /** A part holds one diagram, so there is never a question of which one opens. */
  const placed = Effect.fn("Diagrams.placed")(function* (
    diagrams: ReadonlyArray<ThreadDiagram>,
    inside: DiagramInside | undefined,
  ) {
    if (inside === undefined) return {};
    const outer = diagrams.find((item) => item.id === inside.diagram);
    if (outer === undefined) return yield* missingDiagram(inside.diagram, diagrams);
    if (!outer.spec.nodes.some((node) => node.id === inside.node)) {
      return yield* fail("invalid", `The diagram "${outer.id}" has no part "${inside.node}".`);
    }
    const taken = diagrams.find(
      (item) => item.inside?.diagram === outer.id && item.inside.node === inside.node,
    );
    if (taken !== undefined) {
      return yield* fail(
        "invalid",
        `The part "${inside.node}" already has "${taken.id}" (v${taken.version}) inside. Update that one.`,
      );
    }
    return { inside };
  });

  const titled = (title: string | undefined, fallback: string) =>
    diagramText(title, DIAGRAM_LIMITS.label) ?? fallback;

  const show: Diagrams["Service"]["show"] = Effect.fn("Diagrams.show")((input) =>
    changing(
      input.threadId,
      Effect.gen(function* () {
        const diagrams = yield* readThread(input.threadId);
        const id =
          input.id === undefined
            ? freshDiagramId(input.title ?? UNTITLED, "diagram", diagrams)
            : freshDiagramId(input.id, "diagram", []);
        const existing = diagrams.find((item) => item.id === id);
        if (existing !== undefined) {
          return yield* fail(
            "invalid",
            `This thread already has the diagram "${id}" (v${existing.version}). Update that one, or show a new one under another id.`,
          );
        }
        yield* roomFor(diagrams);
        const diagram = yield* stamped({
          id,
          title: titled(input.title, UNTITLED),
          ...(yield* placed(diagrams, input.inside)),
          version: 1,
          spec: input.spec,
          updatedBy: "agent",
        });
        yield* writeThread(input.threadId, [...diagrams, diagram]);
        return diagram;
      }),
    ),
  );

  const replace = (
    threadId: ThreadId,
    diagrams: ReadonlyArray<ThreadDiagram>,
    diagram: ThreadDiagram,
  ) =>
    writeThread(
      threadId,
      diagrams.map((item) => (item.id === diagram.id ? diagram : item)),
    );

  const update: Diagrams["Service"]["update"] = Effect.fn("Diagrams.update")((input) =>
    changing(
      input.threadId,
      Effect.gen(function* () {
        const diagrams = yield* readThread(input.threadId);
        const current = diagrams.find((item) => item.id === input.id);
        if (current === undefined) return yield* missingDiagram(input.id, diagrams);
        if (current.version !== input.version) {
          return yield* fail(
            "stale",
            `Nothing was changed: "${current.id}" is now v${current.version}, last changed by ${current.updatedBy === "user" ? "the user" : "an agent"}, not v${input.version}. Read it, then send the update that still fits with version ${current.version}.`,
          );
        }
        const title = titled(input.title, current.title);
        const spec = yield* checked(input.change(current.spec));
        if (title === current.title && Equal.equals(spec, current.spec)) return current;
        const diagram = yield* stamped({
          ...current,
          title,
          version: current.version + 1,
          spec,
          updatedBy: "agent",
        });
        yield* replace(input.threadId, diagrams, diagram);
        return diagram;
      }),
    ),
  );

  const add: Diagrams["Service"]["add"] = Effect.fn("Diagrams.add")((input) =>
    changing(
      input.threadId,
      Effect.gen(function* () {
        const diagrams = yield* readThread(input.threadId);
        yield* roomFor(diagrams);
        const diagram = yield* stamped({
          id: freshDiagramId(input.title, "diagram", diagrams),
          title: titled(input.title, UNTITLED),
          ...(yield* placed(diagrams, input.inside)),
          version: 1,
          spec: yield* checked(parseDiagram(input.spec)),
          updatedBy: "user",
        });
        yield* writeThread(input.threadId, [...diagrams, diagram]);
        return diagram;
      }),
    ),
  );

  const remove: Diagrams["Service"]["remove"] = Effect.fn("Diagrams.remove")((threadId, id) =>
    changing(
      threadId,
      Effect.gen(function* () {
        const diagrams = yield* readThread(threadId);
        if (!diagrams.some((item) => item.id === id)) return yield* missingDiagram(id, diagrams);
        yield* writeThread(
          threadId,
          diagrams.filter((item) => item.id !== id),
        );
      }),
    ),
  );

  const send: Diagrams["Service"]["send"] = (input, deliver) =>
    changing(
      input.threadId,
      Effect.gen(function* () {
        const diagrams = yield* readThread(input.threadId);
        const current = diagrams.find((item) => item.id === input.id);
        if (current === undefined) {
          return yield* fail("not_found", "The agent closed this diagram.");
        }
        if (current.version !== input.version) {
          return yield* fail(
            "stale",
            `The agent changed this diagram meanwhile (now v${current.version}). Review your edits on it and send again.`,
          );
        }
        const known =
          input.document === true &&
          input.changes.length === 0 &&
          !(current.updatedBy === "user" && current.version === 1);
        if (known) {
          yield* deliver(
            diagramEditsMessage({ ...input, diagram: current, before: current.spec, known }),
          );
          return current;
        }
        const applied = applyDiagramChanges(current.spec, input.changes);
        if (!applied.ok) return yield* fail("invalid", applied.error);
        const diagram = yield* stamped({
          ...current,
          version: current.version + 1,
          spec: yield* checked(parseDiagram(applied.spec)),
          updatedBy: "user",
        });
        // Saved before the message goes out, so an agent that reads at once finds the edits.
        yield* replace(input.threadId, diagrams, diagram);
        yield* deliver(
          diagramEditsMessage({
            diagram,
            before: current.spec,
            changes: input.changes,
            note: input.note,
            document: input.document,
          }),
        ).pipe(Effect.tapCause(() => Effect.ignore(writeThread(input.threadId, diagrams))));
        return diagram;
      }),
    ).pipe(Effect.withSpan("Diagrams.send"));

  const copy: Diagrams["Service"]["copy"] = Effect.fn("Diagrams.copy")(function* (from, to) {
    const diagrams = yield* readThread(from);
    if (diagrams.length > 0) yield* changing(to, writeThread(to, diagrams));
  });

  const forget: Diagrams["Service"]["forget"] = Effect.fn("Diagrams.forget")((threadId) =>
    changing(threadId, fs.remove(fileOf(threadId), { force: true }).pipe(Effect.ignore)),
  );

  const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

  const saveTemplate: Diagrams["Service"]["saveTemplate"] = Effect.fn("Diagrams.saveTemplate")(
    (rawName, spec, replaces) =>
      changing(
        TEMPLATES,
        Effect.gen(function* () {
          const name = diagramText(rawName.replace(/\s+/g, " "), DIAGRAM_LIMITS.label);
          if (name === undefined) return yield* fail("invalid", "A template needs a name.");
          const { templates } = yield* readTemplates;
          const others = templates.filter(
            (item) => !sameName(item.name, name) && !sameName(item.name, replaces ?? name),
          );
          if (others.length >= DIAGRAM_LIMITS.stored) {
            return yield* fail(
              "invalid",
              `There are already ${DIAGRAM_LIMITS.stored} templates. Delete one first.`,
            );
          }
          const savedAt = DateTime.formatIso(yield* DateTime.now);
          const template = { name, spec: yield* checked(parseDiagram(spec)), savedAt };
          yield* write(TEMPLATES, templatesFile, { templates: [template, ...others] });
        }),
      ),
  );

  const deleteTemplate: Diagrams["Service"]["deleteTemplate"] = Effect.fn(
    "Diagrams.deleteTemplate",
  )((name) =>
    changing(
      TEMPLATES,
      Effect.gen(function* () {
        const { templates } = yield* readTemplates;
        yield* write(TEMPLATES, templatesFile, {
          templates: templates.filter((item) => !sameName(item.name, name)),
        });
      }),
    ),
  );

  return Diagrams.of({
    list: readThread,
    subscribe: (threadId) =>
      follow(
        threadId,
        Effect.map(readThread(threadId), (diagrams) => ({ threadId, diagrams })),
        { threadId, diagrams: [] },
      ),
    show,
    update,
    add,
    remove,
    send,
    copy,
    forget,
    subscribeTemplates: follow(TEMPLATES, readTemplates, { templates: [] }),
    saveTemplate,
    deleteTemplate,
  });
});

export const layer = Layer.effect(Diagrams, make);
