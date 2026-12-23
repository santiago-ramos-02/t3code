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
} from "@t3tools/contracts/gentleDesktop";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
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

/** The longest a turn waits on Gentle before it starts anyway. */
const TURN_BUDGET = "5 seconds";

export interface GentlePermissionSync {
  /** Records the thread's access mode as the one Gentle should follow. */
  readonly want: (runtimeMode: RuntimeMode) => Effect.Effect<void>;
  /** Applies the latest wanted mode; fails with Gentle's error so a caller can try again. */
  readonly attempt: Effect.Effect<void, GentleDesktopError>;
  /** Wants the turn's mode and applies it, logging a failure: a turn never waits past its budget. */
  readonly sync: (runtimeMode: RuntimeMode) => Effect.Effect<void>;
}

export const makeGentlePermissionSync = (session: PiDesktopSession): GentlePermissionSync => {
  // The session start and the first turn can both sync; one at a time keeps them from racing.
  const permit = Semaphore.makeUnsafe(1);
  // Each attempt applies the latest wanted mode, so a late session-start retry never undoes a
  // newer turn's mode. Only a change of the thread's mode reaches Gentle, so a mode the user set
  // in Gentle itself (a chat command, the terminal) lasts until the thread's access mode changes.
  let wanted: RuntimeMode | undefined;
  let applied: RuntimeMode | undefined;
  const want = (runtimeMode: RuntimeMode) =>
    Effect.sync(() => {
      wanted = runtimeMode;
    });
  const attempt = permit.withPermits(1)(
    Effect.suspend(() => {
      const target = wanted;
      if (target === undefined || target === applied) return Effect.void;
      return apply(session, target).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            applied = target;
          }),
        ),
      );
    }),
  );
  return {
    want,
    attempt,
    sync: (runtimeMode) =>
      want(runtimeMode).pipe(
        Effect.andThen(attempt),
        Effect.timeoutOrElse({
          duration: TURN_BUDGET,
          orElse: () => Effect.logWarning("Gentle's permission mode did not answer in time."),
        }),
        Effect.catch((error) =>
          Effect.logWarning("Could not sync Gentle's permission mode.", {
            code: error.code,
            message: error.message,
          }),
        ),
      ),
  };
};
