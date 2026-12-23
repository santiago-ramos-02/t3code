import { assert, describe, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as Effect from "effect/Effect";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";

describe("Spec: Gentle AI per thread", () => {
  const instanceId = ProviderInstanceId.make("codex");
  const on = { instanceId, model: "gpt-5.4" };
  const off = { ...on, options: [{ id: "gentleAi", value: false }] };

  it.effect.each(["pooled", "exclusive"] as const)(
    "turning Gentle AI off and on again resumes the thread in a new session (%s)",
    (mode) =>
      Effect.gen(function* () {
        const worktreePath = yield* checkpointWorkspace(`gentle-ai-switch-${mode}`);
        const story = Story.make({
          name: `gentle-ai-switch-${mode}`,
          defaultModel: on,
          providers: {
            codex: {
              driver: "codex",
              scriptResumeThread: true,
              capabilities:
                mode === "pooled"
                  ? {}
                  : { sessions: { supportsMultipleProviderThreadsPerSession: false } },
            },
          },
        });
        const thread = Thread.ref(`gentle-switch-${mode}`);
        const neighbor = Thread.ref(`gentle-neighbor-${mode}`);
        const sessionIds: Array<string | null | undefined> = [];
        const recordSession = Story.projection(thread, (p) => {
          assert.lengthOf(p.providerThreads, 1);
          assert.isEmpty(p.contextHandoffs);
          sessionIds.push(p.providerThreads[0]?.providerSessionId);
        });
        const unloads =
          mode === "pooled"
            ? [
                Story.call(Provider.unloadThread, { threadId: thread }),
                Story.succeed(Provider.unloadThread),
              ]
            : [];

        yield* story(
          Story.when(Thread.create(neighbor, { worktreePath })),
          Story.when(Thread.send(neighbor, "hello")),
          Story.turnStarts(neighbor, "hello"),
          Story.emit(Provider.turnCompleted(neighbor)),

          Story.when(Thread.create(thread, { worktreePath })),
          Story.when(Thread.send(thread, "first")),
          Story.turnStarts(thread, "first"),
          Story.emit(Provider.turnCompleted(thread)),
          recordSession,

          Story.when(Thread.send(thread, "second", { modelSelection: off })),
          ...unloads,
          Story.call(Provider.resumeThread, { threadId: thread }),
          Story.succeed(Provider.resumeThread),
          Story.turnStarts(thread, "second"),
          Story.emit(Provider.turnCompleted(thread)),
          recordSession,

          // Nothing changed, so the session stays.
          Story.when(Thread.send(thread, "third", { modelSelection: off })),
          Story.turnStarts(thread, "third"),
          Story.emit(Provider.turnCompleted(thread)),
          recordSession,

          Story.when(Thread.send(thread, "fourth", { modelSelection: on })),
          ...unloads,
          Story.call(Provider.resumeThread, { threadId: thread }),
          Story.succeed(Provider.resumeThread),
          Story.turnStarts(thread, "fourth"),
          Story.emit(Provider.turnCompleted(thread)),
          recordSession,

          Story.projection(neighbor, (p) => {
            const [first, second, third, fourth] = sessionIds;
            assert.notEqual(second, first);
            assert.equal(third, second);
            assert.notEqual(fourth, second);
            // Threads with Gentle AI on share a pooled process; one without it never joins them.
            const shared = p.providerThreads[0]?.providerSessionId;
            assert.equal(first === shared, mode === "pooled");
            assert.equal(fourth === shared, mode === "pooled");
            assert.notEqual(second, shared);
          }),
        );
      }),
  );
});
