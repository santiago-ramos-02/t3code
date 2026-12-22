import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import * as Diagrams from "./Diagrams.ts";

/** A fork starts with its parent's diagrams, and a deleted thread's go with it. */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const orchestrator = yield* OrchestratorV2;
    const diagrams = yield* Diagrams.Diagrams;
    yield* orchestrator.streamReactorEvents("lifecycle").pipe(
      Stream.runForEach((event) => {
        if (event.type === "thread.deleted") return diagrams.forget(event.threadId);
        return event.type === "thread.created" && event.payload.forkedFrom?.type === "run"
          ? diagrams
              .copy(event.payload.forkedFrom.threadId, event.threadId)
              .pipe(Effect.catch((error) => Effect.logWarning(error.message, error)))
          : Effect.void;
      }),
      Effect.catchCause((cause) => Effect.logWarning("Diagrams stopped following threads.", cause)),
      Effect.forkScoped,
    );
  }),
);
