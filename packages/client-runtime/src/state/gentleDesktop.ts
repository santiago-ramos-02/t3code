import {
  WS_METHODS,
  type GentleDesktopMethod,
  type GentleDesktopSessionState,
} from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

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
