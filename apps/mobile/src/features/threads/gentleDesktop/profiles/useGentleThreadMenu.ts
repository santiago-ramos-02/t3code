import type { MenuAction } from "@react-native-menu/menu";
import type { GentleProfileOption } from "@t3tools/client-runtime/piGentleComposer";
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
  gentlePermissionModeFor,
  type EnvironmentId,
  type GentleDesktopCall,
  type RuntimeMode,
  type ThreadId,
} from "@t3tools/contracts";
import { select, useGT } from "gt-react-native";
import { useState } from "react";
import { Alert } from "react-native";

import { gentleDesktopEnvironment, useGentleDesktopState } from "../../../../state/gentleDesktop";
import { useAtomCommand } from "../../../../state/use-atom-command";

const APPLY_EVENT = "thread-profile:";
const CLEAR_EVENT = "thread-profile-clear";

/**
 * The Gentle menu's section for this thread alone: the profile it runs and why, a profile for
 * this session only, clearing it, and Gentle's permission mode when it is not what the thread's
 * access mode sets. The Profile submenu keeps the project's and the global default.
 */
export function useGentleThreadMenu(input: {
  readonly environmentId: EnvironmentId;
  readonly thread: { readonly id: ThreadId; readonly runtimeMode: RuntimeMode } | undefined;
  readonly enabled: boolean;
  readonly profiles: ReadonlyArray<GentleProfileOption>;
}) {
  const gt = useGT();
  const { environmentId, thread, profiles } = input;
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
  const binding = gentleDesktopSupports(state, "get_profile_binding")
    ? state.profileBinding
    : undefined;
  const drift = thread === undefined ? null : gentlePermissionDrift(state, thread.runtimeMode);
  const explicitProfile = binding?.kind === "explicit" ? binding.profile : null;
  const canApply = gentleDesktopSupports(state, "apply_profile") && profiles.length > 0;
  const canClear =
    gentleDesktopSupports(state, "clear_profile_binding") && explicitProfile !== null;

  // Runs one call; a failure becomes Gentle's own message in an alert, so the caller only reads answers.
  const run = async (request: GentleDesktopCall) => {
    if (thread === undefined) return null;
    const result = await call({ environmentId, input: { threadId: thread.id, call: request } });
    if (result._tag === "Success") return result.value;
    if (!isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      Alert.alert(
        gt`Gentle could not do that`,
        failure instanceof Error && failure.message.length > 0
          ? failure.message
          : gt`Could not reach this thread's Gentle session.`,
      );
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
      // Gentle's own question; a second answer applies the exact text the user read.
      Alert.alert(answer.confirmation.title, answer.confirmation.message, [
        { text: gt`Cancel`, style: "cancel" },
        {
          text: gt`Use in this thread`,
          onPress: () => void apply(answer.profile, answer.confirmation.token),
        },
      ]);
      return;
    }
    const notes = gentleNotesSummary(answer.notes);
    const outcome =
      answer.status === "applied"
        ? gt`Using ${{ profile: answer.profile }} in this thread`
        : gt`${{ profile: answer.profile }} was not applied`;
    // Android draws an empty body for a title-only alert, so the outcome is always the message.
    Alert.alert(
      gt`This thread's profile`,
      notes.text === "" ? outcome : `${outcome}\n\n${notes.text}`,
    );
  };

  const clear = async () => {
    setBusy("");
    const result = await run({ method: "clear_profile_binding" });
    setBusy(null);
    if (result?.method !== "clear_profile_binding") return;
    Alert.alert(
      gt`This thread's profile`,
      result.data.status === "not_cleared"
        ? gt`Gentle could not clear this thread's profile`
        : result.data.status === "cleared"
          ? gt`This thread's profile was cleared`
          : gt`This thread has no profile of its own to clear`,
    );
  };

  const disabled = busy === null ? {} : { attributes: { disabled: true } };
  const actions: MenuAction[] = [
    ...(binding === undefined
      ? []
      : [
          {
            id: "thread-profile",
            title: gt`This thread's profile`,
            subtitle: binding.profile ?? gt`No profile, the default routing`,
            image: "person.crop.circle",
            subactions: [
              {
                // Names the profile in use and why, as web's "This thread" group does.
                id: "thread-profile-why",
                title: binding.profile ?? gt`No profile, the default routing`,
                subtitle: [
                  gt`${select(
                    { kind: binding.kind },
                    {
                      explicit: "Chosen for this thread",
                      inherited: "The profile this thread started with",
                      follow: "Follows the shared profile",
                      other: "Read live from the shared profile",
                    },
                  )}`,
                  ...(binding.origin === null || binding.kind === "explicit"
                    ? []
                    : [
                        gt`From ${select(
                          { origin: binding.origin },
                          {
                            local: "this clone's pin",
                            repo: "the repository",
                            global: "the global default",
                            other: "this thread",
                          },
                        )}`,
                      ]),
                ].join(" · "),
                attributes: { disabled: true },
              },
              ...(canApply
                ? profiles.map((profile) => ({
                    id: `${APPLY_EVENT}${profile.name}`,
                    title: profile.name,
                    subtitle: busy === profile.name ? gt`Applying…` : gt`Use in this thread`,
                    state: profile.name === explicitProfile ? ("on" as const) : ("off" as const),
                    ...disabled,
                  }))
                : []),
              ...(canClear
                ? [
                    {
                      id: CLEAR_EVENT,
                      title: gt`Clear this thread's profile`,
                      image: "person.fill.xmark",
                      ...disabled,
                    },
                  ]
                : []),
            ],
          },
        ]),
    ...(drift === null || thread === undefined
      ? []
      : [
          {
            id: "thread-permission",
            title: gt`Gentle permission: ${{ mode: drift }}`,
            subtitle: gt`This thread's access mode sets ${{ mode: gentlePermissionModeFor(thread.runtimeMode) }}`,
            image: "lock",
            attributes: { disabled: true },
          },
        ]),
  ];

  /** Handles a menu event; returns false for events that are not this section's. */
  const handle = (event: string) => {
    if (event === CLEAR_EVENT) {
      if (busy === null) void clear();
      return true;
    }
    if (!event.startsWith(APPLY_EVENT)) return false;
    const profile = profiles.find((entry) => `${APPLY_EVENT}${entry.name}` === event);
    if (profile !== undefined && busy === null) void apply(profile.name);
    return true;
  };

  return { actions, handle };
}
