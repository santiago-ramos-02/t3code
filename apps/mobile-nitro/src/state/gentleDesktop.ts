import { useAtomValue } from "@effect/atom-react";
import { createGentleDesktopAtoms } from "@t3tools/client-runtime/state/gentle-desktop";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  GENTLE_DESKTOP_UNAVAILABLE_STATE,
  type GentleDesktopSessionState,
} from "@t3tools/contracts/gentleDesktop";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../connection/runtime.ts";

export const gentleDesktopEnvironment = createGentleDesktopAtoms(connectionAtomRuntime);

const noGentleDesktopStateAtom = Atom.make(
  AsyncResult.success<GentleDesktopSessionState>(GENTLE_DESKTOP_UNAVAILABLE_STATE),
).pipe(Atom.withLabel("gentle-desktop-state:none"));

/** The thread's live Gentle desktop state; unavailable until its Pi Gentle session reports. */
export function useGentleDesktopState(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly enabled: boolean;
}): GentleDesktopSessionState {
  return useAtomValue(
    input.enabled
      ? gentleDesktopEnvironment.state({
          environmentId: input.environmentId,
          input: { threadId: input.threadId },
        })
      : noGentleDesktopStateAtom,
    (result) => AsyncResult.getOrElse(result, () => GENTLE_DESKTOP_UNAVAILABLE_STATE),
  );
}
