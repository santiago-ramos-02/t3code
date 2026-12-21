import { assert, describe, it } from "@effect/vitest";
import { GentleDesktopError, gentlePermissionModeFor, type RuntimeMode } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";

import type { PiDesktopEvent, PiDesktopSession } from "./desktopRpc.ts";
import { makeGentlePermissionSync } from "./gentlePermission.ts";

const makeSession = (live: string, fail?: GentleDesktopError) =>
  Effect.gen(function* () {
    const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
    const session: PiDesktopSession = {
      call: (method, params) => {
        calls.push({ method, params });
        if (fail !== undefined) return Effect.fail(fail);
        return Effect.succeed({ mode: live, default_mode: "normal" });
      },
      events: yield* PubSub.unbounded<PiDesktopEvent>(),
      handleUiRequest: () => Effect.succeed(false),
      close: Effect.void,
    };
    return { session, calls };
  });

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
      const { session, calls } = yield* makeSession("normal");
      const permission = makeGentlePermissionSync(session);

      yield* permission.sync("full-access");
      yield* permission.sync("full-access");
      yield* permission.sync("approval-required");

      assert.deepStrictEqual(
        calls.map((call) => call.params["mode"] ?? call.method),
        ["get_permission_mode", "yolo", "get_permission_mode"],
      );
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
