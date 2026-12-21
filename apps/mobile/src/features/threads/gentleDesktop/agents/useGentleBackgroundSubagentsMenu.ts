import type { MenuAction } from "@react-native-menu/menu";
import {
  GENTLE_NO_THREAD,
  gentleDesktopSupports,
} from "@t3tools/client-runtime/state/gentle-desktop";
import {
  describeGentleBackgroundSubagents,
  gentleDesktopErrorMessage,
  readGentleBackgroundSubagentsChange,
  readGentleBackgroundSubagentsState,
  startGentlePoll,
  type GentleCallSettled,
} from "@t3tools/client-runtime/state/gentle-desktop-agents";
import {
  type EnvironmentId,
  type ThreadId,
  type GentleDesktopBackgroundSubagentsState,
} from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react-native";
import { useEffect, useState } from "react";
import { Alert } from "react-native";

import { useGentleDesktopState } from "../../../../state/gentleDesktop";
import { useGentleCall } from "./useGentleAgentReads";

const EVENT = "background-subagents";

/**
 * The Gentle menu's background subagents item for a thread with a live Gentle session: whether
 * Gentle may launch them, what decides it, and a toggle that shows Gentle's own confirmation in an
 * alert before it writes. Native menus cannot load after opening, so the setting is read up front.
 */
export function useGentleBackgroundSubagentsMenu(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | null;
  /** The thread is a Pi thread with Gentle AI on. */
  readonly enabled: boolean;
}) {
  const { environmentId, threadId } = input;
  const gt = useGT();
  const resolve = useMessages();
  const live = input.enabled && threadId !== null;
  const gentle = useGentleDesktopState({
    environmentId,
    threadId: threadId ?? GENTLE_NO_THREAD,
    enabled: live,
  });
  const call = useGentleCall(environmentId, threadId ?? GENTLE_NO_THREAD);
  const supported =
    live &&
    gentleDesktopSupports(gentle, "get_background_subagents") &&
    gentleDesktopSupports(gentle, "set_background_subagents");
  const [state, setState] = useState<GentleDesktopBackgroundSubagentsState | null>(null);
  const [changing, setChanging] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the setting from Gentle, which holds it, when the thread's Gentle session is live
  useEffect(
    () =>
      supported
        ? startGentlePoll({
            keepPolling: false,
            read: (signal) => call({ method: "get_background_subagents" }, signal),
            onAnswer: (result) => {
              const next = readGentleBackgroundSubagentsState(result);
              if (next !== null) setState(next);
            },
            // The item stays out of the menu until Gentle answers.
            onError: () => undefined,
          })
        : undefined,
    [call, supported],
  );

  const send = (policy: "on" | "off", confirmationToken: string | undefined) => {
    setChanging(true);
    void call({
      method: "set_background_subagents",
      params: confirmationToken === undefined ? { policy } : { policy, confirmationToken },
    }).then((settled: GentleCallSettled) => {
      setChanging(false);
      if (settled.kind === "failed") {
        Alert.alert(
          gt`Could not change background subagents`,
          gentleDesktopErrorMessage(settled.error, resolve),
        );
        return;
      }
      if (settled.kind !== "answered") return;
      const change = readGentleBackgroundSubagentsChange(settled.result);
      if (change === null) return;
      setState(change.state);
      if (change.status !== "confirmation_required") return;
      // Nothing is written until the user confirms Gentle's own text; a state that moved since
      // asks again with a new token.
      Alert.alert(change.confirmation.title, change.confirmation.message, [
        { text: gt`Cancel`, style: "cancel" },
        { text: gt`Confirm`, onPress: () => send(change.policy, change.confirmation.token) },
      ]);
    });
  };

  const description =
    supported && state !== null ? describeGentleBackgroundSubagents(state, resolve) : null;
  const actions: MenuAction[] =
    state === null || description === null
      ? []
      : [
          {
            id: EVENT,
            title: gt`Background subagents`,
            subtitle: description.problem ?? description.summary,
            image: "square.stack.3d.up",
            state: state.effective === "on" ? "on" : "off",
            ...(changing || state.capability === "absent"
              ? { attributes: { disabled: true } }
              : {}),
          },
        ];

  return {
    actions,
    /** Handles a menu event; returns false for events that are not this item's. */
    handle: (event: string) => {
      if (event !== EVENT) return false;
      if (description !== null && !changing) send(description.nextPolicy, undefined);
      return true;
    },
  };
}
