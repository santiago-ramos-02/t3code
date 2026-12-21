/**
 * Keeps Gentle's permission mode for a Pi session in step with the thread's T3 access mode, so
 * the one control the user sets in T3 also governs Gentle's own permission guard.
 *
 * @module provider-pi/server/gentlePermission
 */
import {
  GentleDesktopPermissionModeState,
  gentlePermissionModeFor,
  type GentleDesktopError,
  type RuntimeMode,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import type { PiDesktopSession } from "./desktopRpc.ts";

const decodePermissionMode = Schema.decodeUnknownOption(GentleDesktopPermissionModeState);

/** Short, so a stuck Gentle never holds a turn for long. */
const SYNC_TIMEOUT_MS = 5_000;

/** Sets the mode for this Gentle session only, never as the saved default. */
const apply = Effect.fn("GentlePermission.apply")(function* (
  session: PiDesktopSession,
  runtimeMode: RuntimeMode,
) {
  const target = gentlePermissionModeFor(runtimeMode);
  const live = decodePermissionMode(
    yield* session.call("get_permission_mode", {}, SYNC_TIMEOUT_MS),
  );
  if (Option.isSome(live) && live.value.mode === target) return;
  yield* session.call("set_permission_mode", { mode: target, persist: false }, SYNC_TIMEOUT_MS);
});

export interface GentlePermissionSync {
  /** One attempt; fails with Gentle's error so a caller can try again. */
  readonly attempt: (runtimeMode: RuntimeMode) => Effect.Effect<void, GentleDesktopError>;
  /** One attempt that logs a failure and carries on: a turn never waits on Gentle's answer. */
  readonly sync: (runtimeMode: RuntimeMode) => Effect.Effect<void>;
}

export const makeGentlePermissionSync = (session: PiDesktopSession): GentlePermissionSync => {
  // The session start and the first turn can both sync; one at a time keeps them from racing.
  const permit = Semaphore.makeUnsafe(1);
  // Only a change of the thread's mode reaches Gentle, so a mode the user set in Gentle itself
  // (a chat command, the terminal) lasts until they next change the thread's access mode.
  let applied: RuntimeMode | undefined;
  const attempt = (runtimeMode: RuntimeMode) =>
    permit.withPermits(1)(
      runtimeMode === applied
        ? Effect.void
        : apply(session, runtimeMode).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                applied = runtimeMode;
              }),
            ),
          ),
    );
  return {
    attempt,
    sync: (runtimeMode) =>
      attempt(runtimeMode).pipe(
        Effect.catch((error) =>
          Effect.logWarning("Could not sync Gentle's permission mode.", {
            code: error.code,
            message: error.message,
          }),
        ),
      ),
  };
};
