import { assert, describe, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { GentleDesktopError } from "@t3tools/contracts/gentleDesktop";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import {
  PI_DESKTOP_WIDGET_KEY,
  PiDesktopSessionRegistry,
  makePiDesktopSession,
  type PiDesktopEvent,
} from "./desktopRpc.ts";
import { PiRpcTimeoutError, type PiRpcRecord } from "./rpc.ts";

const SCHEMA = "gentle-shell.desktop-rpc/v1";

const widget = (payload: unknown): PiRpcRecord => ({
  type: "extension_ui_request",
  method: "setWidget",
  widgetKey: PI_DESKTOP_WIDGET_KEY,
  widgetLines: [JSON.stringify({ schema: SCHEMA, ...(payload as object) })],
});

/** A Pi whose gentle:desktop command answers every method the way `answer` says. */
const makeFakePi = (answer: (method: string, params: unknown) => unknown) =>
  Effect.gen(function* () {
    const sent: Array<PiRpcRecord> = [];
    const pi: { handleUiRequest?: (event: PiRpcRecord) => Effect.Effect<boolean> } = {};
    const request = (record: PiRpcRecord) => {
      sent.push(record);
      if (record["type"] === "get_commands") {
        return Effect.succeed({ commands: [{ name: "gentle:desktop", source: "extension" }] });
      }
      const body = JSON.parse(String(record["message"]).slice("/gentle:desktop ".length)) as {
        requestId: string;
        method: string;
        params: unknown;
      };
      const reply = answer(body.method, body.params);
      return Effect.gen(function* () {
        if (reply !== undefined && pi.handleUiRequest !== undefined) {
          yield* pi.handleUiRequest(
            widget({ kind: "response", requestId: body.requestId, ...(reply as object) }),
          );
        }
        return { disposition: "handled" };
      });
    };
    const session = yield* makePiDesktopSession({ request });
    pi.handleUiRequest = session.handleUiRequest;
    return { session, sent };
  });

const failureOf = (call: Effect.Effect<unknown, GentleDesktopError>) =>
  Effect.flip(Effect.asVoid(call));

const capabilities = {
  ok: true,
  data: { methods: ["capabilities", "get_permission_mode", "list_jobs"], events: ["jobs_update"] },
};

const desktopCalls = (sent: ReadonlyArray<PiRpcRecord>) =>
  sent
    .filter((record) => record["type"] === "prompt")
    .map(
      (record) =>
        JSON.parse(String(record["message"]).slice("/gentle:desktop ".length)) as {
          schema: string;
          requestId: string;
          method: string;
          params: unknown;
        },
    );

describe("Pi desktop RPC session", () => {
  it.effect(
    "sends the method as a /gentle:desktop prompt and answers with the matching reply",
    () =>
      Effect.gen(function* () {
        const { session, sent } = yield* makeFakePi((method) =>
          method === "capabilities"
            ? capabilities
            : { ok: true, data: { mode: "auto", default_mode: "normal" } },
        );

        const data = yield* session.call("get_permission_mode", {});

        assert.deepStrictEqual(data, { mode: "auto", default_mode: "normal" });
        const [capabilitiesCall, call] = desktopCalls(sent);
        assert.strictEqual(capabilitiesCall?.method, "capabilities");
        assert.strictEqual(call?.method, "get_permission_mode");
        assert.strictEqual(call?.schema, SCHEMA);
        assert.deepStrictEqual(call?.params, {});
        assert.notStrictEqual(call?.requestId, capabilitiesCall?.requestId);
      }),
  );

  it.effect("fails with Gentle's own code and message when the reply is an error", () =>
    Effect.gen(function* () {
      const { session } = yield* makeFakePi((method) =>
        method === "capabilities"
          ? capabilities
          : { ok: false, error: { code: "jobs_unavailable", message: "No jobs owner" } },
      );

      const error = yield* failureOf(session.call("list_jobs", {}));

      assert.instanceOf(error, GentleDesktopError);
      assert.deepStrictEqual(
        { code: error.code, message: error.message },
        { code: "jobs_unavailable", message: "No jobs owner" },
      );
    }),
  );

  it.effect("refuses a method Gentle's capabilities do not list, without sending it", () =>
    Effect.gen(function* () {
      const { session, sent } = yield* makeFakePi(() => capabilities);

      const error = yield* failureOf(session.call("get_review_mode", {}));

      assert.strictEqual(error.code, "unavailable");
      assert.deepStrictEqual(
        desktopCalls(sent).map((call) => call.method),
        ["capabilities"],
      );
    }),
  );

  it.effect("does not send a message to the model when Pi has no gentle:desktop command", () =>
    Effect.gen(function* () {
      const sent: Array<PiRpcRecord> = [];
      const session = yield* makePiDesktopSession({
        request: (record) => {
          sent.push(record);
          return Effect.succeed({ commands: [{ name: "gentle:doctor" }] });
        },
      });

      const error = yield* failureOf(session.call("capabilities", {}));

      assert.strictEqual(error.code, "unavailable");
      assert.deepStrictEqual(
        sent.map((record) => record["type"]),
        ["get_commands"],
      );
    }),
  );

  it.effect("rejects a request over 64 KiB before sending", () =>
    Effect.gen(function* () {
      const { session, sent } = yield* makeFakePi(() => capabilities);

      const error = yield* failureOf(session.call("list_jobs", { filter: "x".repeat(70_000) }));

      assert.strictEqual(error.code, "invalid_request");
      assert.deepStrictEqual(
        desktopCalls(sent).map((call) => call.method),
        ["capabilities"],
      );
    }),
  );

  it.effect("answers concurrent calls by their own requestId", () =>
    Effect.gen(function* () {
      const { session, sent } = yield* makeFakePi((method) =>
        method === "capabilities"
          ? { ok: true, data: { methods: ["list_jobs", "list_subagents"], events: [] } }
          : undefined,
      );
      yield* session.call("capabilities", {});

      const jobs = yield* Effect.forkChild(session.call("list_jobs", {}));
      const agents = yield* Effect.forkChild(session.call("list_subagents", {}));
      yield* TestClock.adjust(Duration.millis(1));
      const requestIdOf = (method: string) =>
        desktopCalls(sent).find((call) => call.method === method)?.requestId ?? "";
      // The second call is answered first.
      yield* session.handleUiRequest(
        widget({
          kind: "response",
          requestId: requestIdOf("list_subagents"),
          ok: true,
          data: { agents: [] },
        }),
      );
      yield* session.handleUiRequest(
        widget({
          kind: "response",
          requestId: requestIdOf("list_jobs"),
          ok: true,
          data: { jobs: [] },
        }),
      );

      assert.deepStrictEqual(yield* Fiber.join(jobs), { jobs: [] });
      assert.deepStrictEqual(yield* Fiber.join(agents), { agents: [] });
    }),
  );

  it.effect("ignores a late reply after its call timed out", () =>
    Effect.gen(function* () {
      let jobsAsked = 0;
      const { session, sent } = yield* makeFakePi((method) => {
        if (method === "capabilities") return capabilities;
        // The first list_jobs is never answered; the next one is.
        return jobsAsked++ === 0 ? undefined : { ok: true, data: { jobs: [] } };
      });

      const timedOut = yield* Effect.forkChild(failureOf(session.call("list_jobs", {}, 5_000)));
      yield* TestClock.adjust(Duration.seconds(6));
      assert.strictEqual((yield* Fiber.join(timedOut)).code, "timeout");
      const lateRequestId =
        desktopCalls(sent).find((call) => call.method === "list_jobs")?.requestId ?? "";

      const handled = yield* session.handleUiRequest(
        widget({ kind: "response", requestId: lateRequestId, ok: true, data: { jobs: ["late"] } }),
      );

      assert.isTrue(handled);
      assert.deepStrictEqual(yield* session.call("list_jobs", {}), { jobs: [] });
    }),
  );

  it.effect("times out when no reply arrives", () =>
    Effect.gen(function* () {
      const { session } = yield* makeFakePi((method) =>
        method === "capabilities" ? capabilities : undefined,
      );

      const fiber = yield* Effect.forkChild(failureOf(session.call("list_jobs", {}, 5_000)));
      yield* TestClock.adjust(Duration.seconds(6));
      const error = yield* Fiber.join(fiber);

      assert.strictEqual(error.code, "timeout");
    }),
  );

  it.effect("reports a Pi request that timed out as a timeout", () =>
    Effect.gen(function* () {
      const session = yield* makePiDesktopSession({
        request: (record) =>
          record["type"] === "get_commands"
            ? Effect.succeed({ commands: [{ name: "gentle:desktop" }] })
            : Effect.fail(new PiRpcTimeoutError({ operation: "prompt", timeoutMs: 1 })),
      });

      const error = yield* failureOf(session.call("capabilities", {}));

      assert.strictEqual(error.code, "timeout");
    }),
  );

  it.effect("routes pushed events to subscribers and ignores other widgets and stale replies", () =>
    Effect.gen(function* () {
      const { session } = yield* makeFakePi(() => capabilities);
      const seen = yield* Deferred.make<PiDesktopEvent>();
      const subscription = yield* PubSub.subscribe(session.events);
      yield* Stream.fromSubscription(subscription).pipe(
        Stream.runForEach((event) => Deferred.succeed(seen, event)),
        Effect.forkScoped,
      );

      const other = yield* session.handleUiRequest({
        type: "extension_ui_request",
        method: "setWidget",
        widgetKey: "subagent-async",
        widgetLines: ["{}"],
      });
      const stale = yield* session.handleUiRequest(
        widget({ kind: "response", requestId: "nobody-asked", ok: true, data: {} }),
      );
      const event = yield* session.handleUiRequest(
        widget({ kind: "event", seq: 3, event: "jobs_update", data: { jobs: [] } }),
      );

      assert.isFalse(other);
      assert.isTrue(stale);
      assert.isTrue(event);
      assert.deepStrictEqual(yield* Deferred.await(seen), {
        event: "jobs_update",
        seq: 3,
        data: { jobs: [] },
      });
    }).pipe(Effect.scoped),
  );

  it.effect("fails calls in flight when the session closes", () =>
    Effect.gen(function* () {
      const { session, sent } = yield* makeFakePi((method) =>
        method === "capabilities" ? capabilities : undefined,
      );

      const fiber = yield* Effect.forkChild(failureOf(session.call("list_jobs", {})));
      yield* TestClock.adjust(Duration.millis(1));
      assert.deepStrictEqual(
        desktopCalls(sent).map((call) => call.method),
        ["capabilities", "list_jobs"],
      );
      yield* session.close;
      const error = yield* Fiber.join(fiber);

      assert.strictEqual(error.code, "unavailable");
    }),
  );
});

describe("Pi desktop session registry", () => {
  const threadId = ThreadId.make("thread-1");

  it.effect("serves a thread's live session until its scope closes", () =>
    Effect.gen(function* () {
      const registry = yield* PiDesktopSessionRegistry;
      const { session } = yield* makeFakePi(() => capabilities);
      assert.isTrue(Option.isNone(yield* registry.get(threadId)));

      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* registry.register(threadId, session);
          assert.strictEqual(Option.getOrUndefined(yield* registry.get(threadId)), session);
        }),
      );

      assert.isTrue(Option.isNone(yield* registry.get(threadId)));
    }),
  );

  it.effect("keeps a replacement session when the one it replaced closes late", () =>
    Effect.gen(function* () {
      const registry = yield* PiDesktopSessionRegistry;
      const first = (yield* makeFakePi(() => capabilities)).session;
      const second = (yield* makeFakePi(() => capabilities)).session;
      const firstScope = yield* Scope.make();
      const secondScope = yield* Scope.make();

      yield* registry.register(threadId, first).pipe(Scope.provide(firstScope));
      yield* registry.register(threadId, second).pipe(Scope.provide(secondScope));
      yield* Scope.close(firstScope, Exit.void);
      assert.strictEqual(Option.getOrUndefined(yield* registry.get(threadId)), second);

      yield* Scope.close(secondScope, Exit.void);
      assert.isTrue(Option.isNone(yield* registry.get(threadId)));
    }),
  );
});
