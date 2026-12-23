import { assert, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { GentleDesktopError, type GentleDesktopReviewMode } from "@t3tools/contracts/gentleDesktop";
import {
  PiDesktopSessionRegistry,
  type PiDesktopEvent,
  type PiDesktopSession,
} from "@t3tools/provider-pi/server/gentleHooks";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as PubSub from "effect/PubSub";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as GentleDesktop from "./GentleDesktop.ts";

const REVIEW_ENABLED: GentleDesktopReviewMode = {
  effective: "enabled",
  source: "default",
  scopes: { global: "unset", clone: "unset" },
};

const answers = new Map<string, unknown>([
  [
    "capabilities",
    {
      methods: ["capabilities", "get_review_mode", "list_jobs"],
      events: ["review_mode_changed", "jobs_update"],
    },
  ],
  ["get_review_mode", REVIEW_ENABLED],
  ["list_jobs", { jobs: [] }],
  [
    "set_permission_mode",
    { mode: "auto", default_mode: "normal", persisted: false, changed: true },
  ],
]);

const makeSession = (answer: (method: string) => unknown = (method) => answers.get(method)) =>
  Effect.gen(function* () {
    const events = yield* PubSub.unbounded<PiDesktopEvent>();
    const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
    const session: PiDesktopSession = {
      call: (method, params) => {
        calls.push({ method, params });
        const data = answer(method);
        return data === undefined
          ? Effect.fail(new GentleDesktopError({ code: "unavailable", message: "unsupported" }))
          : Effect.succeed(data);
      },
      events,
      handleUiRequest: () => Effect.succeed(false),
      close: Effect.void,
    };
    return { session, events, calls };
  });

it.layer(GentleDesktop.layer)("GentleDesktop", (it) => {
  it.effect("reports a thread without a live Gentle session as unavailable", () =>
    Effect.gen(function* () {
      const gentleDesktop = yield* GentleDesktop.GentleDesktop;

      const error = yield* Effect.flip(
        gentleDesktop.call(ThreadId.make("thread-without-session"), { method: "list_jobs" }),
      );

      assert.strictEqual(error.code, "unavailable");
    }),
  );

  it.effect("runs a call on the thread's session and decodes its answer", () =>
    Effect.gen(function* () {
      const gentleDesktop = yield* GentleDesktop.GentleDesktop;
      const registry = yield* PiDesktopSessionRegistry;
      const threadId = ThreadId.make("thread-call");
      const { session, calls } = yield* makeSession();
      yield* registry.register(threadId, session);

      const result = yield* gentleDesktop.call(threadId, {
        method: "set_permission_mode",
        params: { mode: "auto", persist: false },
      });

      assert.deepStrictEqual(calls, [
        { method: "set_permission_mode", params: { mode: "auto", persist: false } },
      ]);
      assert.deepStrictEqual(result, {
        method: "set_permission_mode",
        data: { mode: "auto", default_mode: "normal", persisted: false, changed: true },
      });
    }).pipe(Effect.scoped),
  );

  it.effect("keeps one thread's calls on its own session", () =>
    Effect.gen(function* () {
      const gentleDesktop = yield* GentleDesktop.GentleDesktop;
      const registry = yield* PiDesktopSessionRegistry;
      const first = ThreadId.make("thread-first");
      const second = ThreadId.make("thread-second");
      const firstPi = yield* makeSession();
      const secondPi = yield* makeSession();
      yield* registry.register(first, firstPi.session);
      yield* registry.register(second, secondPi.session);

      yield* gentleDesktop.call(first, {
        method: "set_permission_mode",
        params: { mode: "auto", persist: false },
      });
      yield* gentleDesktop.call(second, { method: "list_jobs" });

      assert.deepStrictEqual(
        firstPi.calls.map((call) => call.method),
        ["set_permission_mode"],
      );
      assert.deepStrictEqual(
        secondPi.calls.map((call) => call.method),
        ["list_jobs"],
      );
    }).pipe(Effect.scoped),
  );

  it.effect("fails an answer that is not the documented shape", () =>
    Effect.gen(function* () {
      const gentleDesktop = yield* GentleDesktop.GentleDesktop;
      const registry = yield* PiDesktopSessionRegistry;
      const threadId = ThreadId.make("thread-invalid");
      const { session } = yield* makeSession(() => ({ mode: "root" }));
      yield* registry.register(threadId, session);

      const error = yield* Effect.flip(gentleDesktop.call(threadId, { method: "get_review_mode" }));

      assert.strictEqual(error.code, "invalid_response");
    }).pipe(Effect.scoped),
  );

  it.effect("seeds a thread's state, follows pushed events, and resets when the session ends", () =>
    Effect.gen(function* () {
      const gentleDesktop = yield* GentleDesktop.GentleDesktop;
      const registry = yield* PiDesktopSessionRegistry;
      const threadId = ThreadId.make("thread-state");
      const { session, events } = yield* makeSession();
      const sessionScope = yield* Scope.make();
      yield* registry.register(threadId, session).pipe(Scope.provide(sessionScope));
      const states = gentleDesktop.subscribe(threadId);

      const seeded = yield* states.pipe(
        Stream.filter((state) => state.reviewMode !== undefined && state.jobs !== undefined),
        Stream.runHead,
      );
      assert.deepStrictEqual(seeded._tag === "Some" ? seeded.value : undefined, {
        available: true,
        capabilities: {
          methods: ["capabilities", "get_review_mode", "list_jobs"],
          events: ["review_mode_changed", "jobs_update"],
        },
        reviewMode: REVIEW_ENABLED,
        jobs: [],
      });

      yield* PubSub.publish(events, {
        event: "review_mode_changed",
        seq: 1,
        data: { mode: { ...REVIEW_ENABLED, effective: "disabled" } },
      });
      const pushed = yield* states.pipe(
        Stream.filter((state) => state.reviewMode?.effective === "disabled"),
        Stream.runHead,
      );
      assert.isTrue(pushed._tag === "Some");

      yield* Scope.close(sessionScope, Exit.void);
      const ended = yield* states.pipe(
        Stream.filter((state) => !state.available),
        Stream.runHead,
      );
      assert.deepStrictEqual(ended._tag === "Some" ? ended.value : undefined, {
        available: false,
        capabilities: { methods: [], events: [] },
      });
    }),
  );
});
