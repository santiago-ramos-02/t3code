import {
  ThreadId,
  WS_METHODS,
  gentlePermissionModeFor,
  type GentleDesktopApplyProfileResult,
  type GentleDesktopMethod,
  type GentleDesktopPermissionMode,
  type GentleDesktopSessionState,
  type RuntimeMode,
} from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

/** Stands in for a thread that does not exist yet; the state hooks ignore it while disabled. */
export const GENTLE_NO_THREAD = ThreadId.make("gentle-desktop-no-thread");

/**
 * A Pi thread's Gentle desktop controls: `state` follows what the thread's live Gentle session
 * reports (input `{ threadId }`), and `call` runs one method on it (input `{ threadId, call }`).
 */
export function createGentleDesktopAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    state: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:gentle-desktop:state",
      tag: WS_METHODS.gentleDesktopSubscribe,
      idleTtlMs: 30_000,
    }),
    call: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:gentle-desktop:call",
      tag: WS_METHODS.gentleDesktopCall,
    }),
  };
}

/** Whether the thread's Gentle session is live and its Gentle Shell has this method. */
export function gentleDesktopSupports(
  state: Pick<GentleDesktopSessionState, "available" | "capabilities"> | undefined,
  method: GentleDesktopMethod,
): boolean {
  return state?.available === true && state.capabilities.methods.includes(method);
}

/** Gentle's live permission mode when it is not the one this thread's access mode sets. */
export function gentlePermissionDrift(
  state: Pick<GentleDesktopSessionState, "permissionMode">,
  runtimeMode: RuntimeMode,
): GentleDesktopPermissionMode | null {
  const live = state.permissionMode?.mode;
  return live === undefined || live === gentlePermissionModeFor(runtimeMode) ? null : live;
}

type GentleNotes = Extract<GentleDesktopApplyProfileResult, { readonly notes: unknown }>["notes"];

const NOTE_LEVEL_RANK = { info: 0, warning: 1, error: 2 } as const;

/** Gentle's notes from an apply as one text, at the most serious level among them. */
export function gentleNotesSummary(notes: GentleNotes) {
  return {
    level: notes.reduce<keyof typeof NOTE_LEVEL_RANK>(
      (worst, note) => (NOTE_LEVEL_RANK[note.level] > NOTE_LEVEL_RANK[worst] ? note.level : worst),
      "info",
    ),
    text: notes.map((note) => note.text).join("\n"),
  };
}
