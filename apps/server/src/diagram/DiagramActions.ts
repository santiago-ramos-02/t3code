import { CommandId, MessageId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type DiagramAction,
  type DiagramActionResult,
  DiagramError,
  type ThreadDiagram,
} from "@t3tools/contracts/diagram";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as Diagrams from "./Diagrams.ts";

const undelivered = (cause?: unknown) =>
  new DiagramError({
    code: "undelivered",
    message: "Your edits could not be sent to the agent. They are kept here; send them again.",
    ...(cause === undefined ? {} : { cause }),
  });

/** Runs what a user does to diagrams; `send` also writes to the thread as the user. */
export const make = Effect.gen(function* () {
  const diagrams = yield* Diagrams.Diagrams;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const random = yield* SecureRandom.SecureRandom;

  const deliver = Effect.fn("DiagramActions.deliver")(function* (threadId: ThreadId, text: string) {
    const shell = yield* threads.getThreadShell(threadId).pipe(Effect.mapError(undelivered));
    if (shell === null || shell.deletedAt !== null) return yield* undelivered();
    const id = yield* random.uuidV4();
    yield* threads
      .sendToThread({
        projectId: shell.projectId,
        threadId,
        commandId: CommandId.make(`diagram-edits:${id}`),
        messageId: MessageId.make(`message:diagram-edits:${id}`),
        text,
        attachments: [],
        mode: "auto",
        createdBy: "user",
        creationSource: "web",
      })
      .pipe(Effect.mapError(undelivered));
  });

  const result = (diagram: ThreadDiagram | null): DiagramActionResult => ({ diagram });

  return (input: DiagramAction): Effect.Effect<DiagramActionResult, DiagramError> => {
    switch (input.action) {
      case "send":
        return diagrams
          .send(input, (text) => deliver(input.threadId, text))
          .pipe(Effect.map(result));
      case "add":
        return diagrams.add(input).pipe(Effect.map(result));
      case "remove":
        return diagrams.remove(input.threadId, input.id).pipe(Effect.as(result(null)));
      case "save_template":
        return diagrams
          .saveTemplate(input.name, input.spec, input.replaces)
          .pipe(Effect.as(result(null)));
      case "delete_template":
        return diagrams.deleteTemplate(input.name).pipe(Effect.as(result(null)));
    }
  };
});
