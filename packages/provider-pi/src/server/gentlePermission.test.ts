import { assert, describe, it } from "@effect/vitest";
import { GentleDesktopError, gentlePermissionModeFor } from "@t3tools/contracts/gentleDesktop";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as PubSub from "effect/PubSub";
import * as TestClock from "effect/testing/TestClock";

import type { PiDesktopEvent, PiDesktopSession } from "./desktopRpc.ts";
import { makeGentlePermissionSync } from "./gentlePermission.ts";

const makeSession = (initial: string, fail?: GentleDesktopError, failures = Infinity) =>
  Effect.gen(function* () {
    const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
    let live = initial;
    let failed = 0;
    const session: PiDesktopSession = {
      call: (method, params) => {
        calls.push({ method, params });
        if (fail !== undefined && failed < failures) {
          failed += 1;
          return Effect.fail(fail);
        }
        if (method === "set_permission_mode") live = String(params["mode"]);
        return Effect.succeed({ mode: live, default_mode: "normal" });
      },
      events: yield* PubSub.unbounded<PiDesktopEvent>(),
      handleUiRequest: () => Effect.succeed(false),
      close: Effect.void,
    };
    const setLive = (mode: string) => {
      live = mode;
    };
    return { session, calls, live: () => live, setLive };
  });

const notLoaded = new GentleDesktopError({ code: "unavailable", message: "not loaded yet" });

describe("Gentle permission mode for a T3 runtime mode", () => {
  it("maps supervised to normal, auto-accept edits to auto and full access to yolo", () => {
    const modes: Record<RuntimeMode, string> = {
      "approval-required": gentlePermissionModeFor("approval-required"),
      "auto-accept-edits": gentlePermissionModeFor("auto-accept-edits"),
      auto: gentlePermissionModeFor("auto"),
      "full-access": gentlePermissionModeFor("full-access"),
    };
    // Pi has no classifier mode, so T3's `auto` stays as guarded as supervised (see mcpInjection).
    assert.deepStrictEqual(modes, {
      "approval-required": "normal",
      "auto-accept-edits": "auto",
      auto: "normal",
      "full-access": "yolo",
    });
  });
});

describe("Gentle permission sync", () => {
  it.effect("sets Gentle's mode for this session only when it differs", () =>
    Effect.gen(function* () {
      const { session, calls } = yield* makeSession("normal");

      yield* makeGentlePermissionSync(session).sync("full-access");

      assert.deepStrictEqual(calls, [
        { method: "get_permission_mode", params: {} },
        { method: "set_permission_mode", params: { mode: "yolo", persist: false } },
      ]);
    }),
  );

  it.effect("leaves Gentle alone when it already runs the mapped mode", () =>
    Effect.gen(function* () {
      const { session, calls } = yield* makeSession("auto");

      yield* makeGentlePermissionSync(session).sync("auto-accept-edits");

      assert.deepStrictEqual(
        calls.map((call) => call.method),
        ["get_permission_mode"],
      );
    }),
  );

  it.effect("keeps a mode changed in Gentle until the thread's access mode changes", () =>
    Effect.gen(function* () {
      const { session, live, setLive } = yield* makeSession("normal");
      const permission = makeGentlePermissionSync(session);

      yield* permission.sync("full-access");
      setLive("auto");
      yield* permission.sync("full-access");
      assert.strictEqual(live(), "auto");

      yield* permission.sync("approval-required");
      assert.strictEqual(live(), "normal");
    }),
  );

  it.effect("sets normal again when the thread goes back to supervised", () =>
    Effect.gen(function* () {
      const { session, live } = yield* makeSession("normal");
      const permission = makeGentlePermissionSync(session);

      yield* permission.sync("full-access");
      yield* permission.sync("approval-required");

      assert.strictEqual(live(), "normal");
    }),
  );

  it.effect("a session-start retry never undoes a newer turn's mode", () =>
    Effect.gen(function* () {
      const { session, live } = yield* makeSession("normal", notLoaded, 1);
      const permission = makeGentlePermissionSync(session);

      yield* permission.want("full-access");
      yield* Effect.flip(permission.attempt);
      yield* permission.sync("approval-required");
      yield* permission.attempt;

      assert.strictEqual(live(), "normal");
    }),
  );

  it.effect("never holds a turn past its budget when Gentle stalls", () =>
    Effect.gen(function* () {
      const session: PiDesktopSession = {
        call: () => Effect.never,
        events: yield* PubSub.unbounded<PiDesktopEvent>(),
        handleUiRequest: () => Effect.succeed(false),
        close: Effect.void,
      };
      const turn = yield* makeGentlePermissionSync(session)
        .sync("full-access")
        .pipe(Effect.forkChild);

      yield* TestClock.adjust(Duration.seconds(5));

      assert.isTrue(Exit.isSuccess(yield* Fiber.await(turn)));
    }),
  );

  it.effect("never lets a failure reach the turn", () =>
    Effect.gen(function* () {
      const { session, calls } = yield* makeSession(
        "normal",
        new GentleDesktopError({ code: "permission_unavailable", message: "no owner" }),
      );

      yield* makeGentlePermissionSync(session).sync("full-access");

      assert.strictEqual(calls.length, 1);
    }),
  );
});
