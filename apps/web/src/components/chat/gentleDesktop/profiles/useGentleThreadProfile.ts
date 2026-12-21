import {
  GENTLE_NO_THREAD,
  gentleDesktopSupports,
  gentleNotesSummary,
  gentlePermissionDrift,
} from "@t3tools/client-runtime/state/gentle-desktop";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  type EnvironmentId,
  type GentleDesktopCall,
  type GentleDesktopConfirmation,
  type ThreadId,
  type RuntimeMode,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useState } from "react";

import { gentleDesktopEnvironment, useGentleDesktopState } from "~/state/gentleDesktop";
import { useAtomCommand } from "~/state/use-atom-command";

import { toastManager } from "../../../ui/toast";

export interface GentleThreadTarget {
  readonly id: ThreadId;
  readonly runtimeMode: RuntimeMode;
}

/**
 * What a Pi Gentle thread shows and does about its own profile and permission mode: the binding
 * Gentle reports, a profile for this session only, and clearing it. Gentle asks before some
 * profiles apply, so `confirmation` holds its text until the user answers.
 */
export function useGentleThreadProfile(input: {
  readonly environmentId: EnvironmentId;
  /** Absent for a thread that has no session yet. */
  readonly thread: GentleThreadTarget | undefined;
  readonly enabled: boolean;
}) {
  const gt = useGT();
  const { environmentId, thread } = input;
  const call = useAtomCommand(gentleDesktopEnvironment.call, {
    reportFailure: false,
    reportDefect: false,
  });
  const state = useGentleDesktopState({
    environmentId,
    threadId: thread?.id ?? GENTLE_NO_THREAD,
    enabled: input.enabled && thread !== undefined,
  });
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<{
    readonly profile: string;
    readonly confirmation: GentleDesktopConfirmation;
  } | null>(null);

  // Runs one call; a failure becomes Gentle's own message in a toast, so the caller only reads answers.
  const run = async (request: GentleDesktopCall) => {
    if (thread === undefined) return null;
    const result = await call({ environmentId, input: { threadId: thread.id, call: request } });
    if (result._tag === "Success") return result.value;
    if (!isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Gentle could not do that`,
        description:
          failure instanceof Error && failure.message.length > 0
            ? failure.message
            : gt`Could not reach this thread's Gentle session.`,
      });
    }
    return null;
  };

  const apply = async (profile: string, token?: string) => {
    setBusy(profile);
    const result = await run({
      method: "apply_profile",
      params: {
        profile,
        mode: "session",
        ...(token === undefined ? {} : { confirmation: token }),
      },
    });
    setBusy(null);
    if (result?.method !== "apply_profile") return;
    const answer = result.data;
    if (answer.status === "confirmation_required") {
      setConfirmation({ profile: answer.profile, confirmation: answer.confirmation });
      return;
    }
    setConfirmation(null);
    const notes = gentleNotesSummary(answer.notes);
    toastManager.add({
      type:
        answer.status === "applied" ? (notes.level === "info" ? "success" : "warning") : "warning",
      title:
        answer.status === "applied"
          ? gt`Using ${{ profile: answer.profile }} in this thread`
          : gt`${{ profile: answer.profile }} was not applied`,
      ...(notes.text === "" ? {} : { description: notes.text }),
    });
  };

  const clear = async () => {
    setBusy("");
    const result = await run({ method: "clear_profile_binding" });
    setBusy(null);
    if (result?.method !== "clear_profile_binding") return;
    toastManager.add(
      result.data.status === "not_cleared"
        ? { type: "warning", title: gt`Gentle could not clear this thread's profile` }
        : {
            type: "success",
            title:
              result.data.status === "cleared"
                ? gt`This thread's profile was cleared`
                : gt`This thread has no profile of its own to clear`,
          },
    );
  };

  return {
    binding: gentleDesktopSupports(state, "get_profile_binding") ? state.profileBinding : undefined,
    drift: thread === undefined ? null : gentlePermissionDrift(state, thread.runtimeMode),
    canApply: gentleDesktopSupports(state, "apply_profile"),
    canClear: gentleDesktopSupports(state, "clear_profile_binding"),
    /** The profile being applied, or the empty string while clearing. */
    busy,
    confirmation,
    apply: (profile: string) => void apply(profile),
    confirm: () => {
      if (confirmation === null) return;
      void apply(confirmation.profile, confirmation.confirmation.token);
    },
    dismiss: () => setConfirmation(null),
    clear: () => void clear(),
  };
}

export type GentleThreadProfile = ReturnType<typeof useGentleThreadProfile>;
