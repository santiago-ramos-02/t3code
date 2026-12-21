import { gentleDesktopSupports } from "@t3tools/client-runtime/state/gentle-desktop";
import {
  describeGentleBackgroundSubagents,
  gentleDesktopErrorMessage,
  readGentleBackgroundSubagentsChange,
  readGentleBackgroundSubagentsState,
  startGentlePoll,
  type GentleCallSettled,
} from "@t3tools/client-runtime/state/gentle-desktop-agents";
import type {
  EnvironmentId,
  GentleDesktopBackgroundSubagentsState,
  GentleDesktopConfirmation,
  ThreadId,
} from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { useEffect, useState } from "react";

import { useGentleDesktopState } from "~/state/gentleDesktop";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Button } from "~/components/ui/button";
import { MenuCheckboxItem, MenuGroup, MenuGroupLabel, MenuItem } from "~/components/ui/menu";
import { Spinner } from "~/components/ui/spinner";
import { toastManager } from "~/components/ui/toast";
import { useComposerMenuProps } from "../../composerEventScope";
import { useGentleCall } from "./useGentleAgentReads";

type Policy = "on" | "off";

interface PendingChange {
  readonly policy: Policy;
  readonly confirmation: GentleDesktopConfirmation;
}

/**
 * The thread's background subagents setting: whether Gentle may launch them and what decides it,
 * and the change itself, which Gentle asks to confirm before it writes. The thread's menu mounts
 * the controller's `group`, and the confirmation dialog outside the menu, which closes on a click.
 */
export function useGentleBackgroundSubagents(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  /** The thread is a Pi thread with Gentle AI on. */
  readonly enabled: boolean;
}) {
  const { environmentId, threadId, enabled } = input;
  const gt = useGT();
  const resolve = useMessages();
  const gentle = useGentleDesktopState({ environmentId, threadId, enabled });
  const call = useGentleCall(environmentId, threadId);
  const supported =
    enabled &&
    gentleDesktopSupports(gentle, "get_background_subagents") &&
    gentleDesktopSupports(gentle, "set_background_subagents");
  const [state, setState] = useState<GentleDesktopBackgroundSubagentsState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [changing, setChanging] = useState(false);
  const [pending, setPending] = useState<PendingChange | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the setting from Gentle, which holds it, when the thread's Gentle session is live
  useEffect(
    () =>
      supported
        ? startGentlePoll({
            keepPolling: false,
            read: (signal) => call({ method: "get_background_subagents" }, signal),
            onAnswer: (result) => {
              const next = readGentleBackgroundSubagentsState(result);
              if (next === null) return;
              setState(next);
              setError(null);
            },
            onError: (failure) => setError(gentleDesktopErrorMessage(failure, resolve)),
          })
        : undefined,
    [call, resolve, supported],
  );

  const settle = (settled: GentleCallSettled) => {
    setChanging(false);
    if (settled.kind === "failed") {
      setPending(null);
      toastManager.add({
        type: "error",
        title: gt`Could not change background subagents`,
        description: gentleDesktopErrorMessage(settled.error, resolve),
      });
      return;
    }
    if (settled.kind !== "answered") return;
    const change = readGentleBackgroundSubagentsChange(settled.result);
    if (change === null) return;
    setState(change.state);
    setError(null);
    // The first call writes nothing: it returns Gentle's own words to confirm. A state that moved
    // since asks again with a new token.
    setPending(
      change.status === "confirmation_required"
        ? { policy: change.policy, confirmation: change.confirmation }
        : null,
    );
  };

  const send = (policy: Policy, confirmationToken: string | undefined) => {
    setChanging(true);
    void call({
      method: "set_background_subagents",
      params: confirmationToken === undefined ? { policy } : { policy, confirmationToken },
    }).then(settle);
  };

  return {
    supported,
    state,
    error,
    changing,
    pending,
    /** Asks Gentle for the policy; it answers with the text to confirm. */
    request: (policy: Policy) => send(policy, undefined),
    confirm: () => {
      if (pending !== null) send(pending.policy, pending.confirmation.token);
    },
    dismiss: () => setPending(null),
  };
}

export type GentleBackgroundSubagentsController = ReturnType<typeof useGentleBackgroundSubagents>;

/** The section for the Gentle thread menu. Nothing renders when the session cannot do it. */
export function GentleBackgroundSubagentsMenuGroup(props: {
  readonly controller: GentleBackgroundSubagentsController;
}) {
  const { controller } = props;
  const resolve = useMessages();
  if (!controller.supported) return null;
  const { state } = controller;
  const description = state === null ? null : describeGentleBackgroundSubagents(state, resolve);
  return (
    <MenuGroup>
      <MenuGroupLabel>
        <T>Background subagents</T>
      </MenuGroupLabel>
      {state === null || description === null ? (
        <MenuItem disabled>
          {controller.error === null ? (
            <>
              <Spinner size="xs" />
              <T>Loading…</T>
            </>
          ) : (
            <span className="whitespace-normal">{controller.error}</span>
          )}
        </MenuItem>
      ) : (
        <MenuCheckboxItem
          variant="switch"
          closeOnClick
          checked={state.effective === "on"}
          disabled={controller.changing || state.capability === "absent"}
          onCheckedChange={() => controller.request(description.nextPolicy)}
        >
          <span className="flex min-w-0 flex-col">
            <span>
              <T>Run subagents in the background</T>
            </span>
            <span className="text-xs whitespace-normal text-secondary-label">
              {description.problem ?? description.summary}
            </span>
          </span>
        </MenuCheckboxItem>
      )}
    </MenuGroup>
  );
}

/** Gentle's confirmation for the change, in its own words. Mount it outside the menu. */
export function GentleBackgroundSubagentsConfirmation(props: {
  readonly controller: GentleBackgroundSubagentsController;
}) {
  const { controller } = props;
  const floatingLayer = useComposerMenuProps();
  const confirmation = controller.pending?.confirmation ?? null;
  return (
    <AlertDialog
      open={confirmation !== null}
      onOpenChange={(open) => {
        if (!open) controller.dismiss();
      }}
    >
      <AlertDialogPopup {...floatingLayer}>
        <AlertDialogHeader>
          <AlertDialogTitle>{confirmation?.title}</AlertDialogTitle>
          <AlertDialogDescription className="whitespace-pre-wrap">
            {confirmation?.message}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" />}>
            <T>Cancel</T>
          </AlertDialogClose>
          <Button disabled={controller.changing} onClick={controller.confirm}>
            <T>Confirm</T>
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
