import { GENTLE_NO_THREAD } from "@t3tools/client-runtime/state/gentle-desktop";
import {
  deriveGentleSubagentBarTarget,
  deriveGentleSubagentControls,
  gentleDesktopErrorMessage,
  gentleStopProgressAfterCancel,
  readGentleCancelledAgent,
  type GentleStopProgress,
} from "@t3tools/client-runtime/state/gentle-desktop-agents";
import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg } from "gt-i18n";
import { useState, type ReactNode } from "react";
import { Text } from "nitro-ui-renderer";

import { useMessages } from "../../../../i18n/messages.ts";
import { environmentThreadDetails } from "../../../../state/threads.ts";
import { useGentleDesktopState } from "../../../../state/gentleDesktop.ts";
import { Button } from "../../../../ui/Button.tsx";
import { useTheme } from "../../../../ui/theme.ts";
import { useGentleCall } from "./useGentleAgentReads.ts";

/**
 * What a Gentle subagent's thread offers beside "Open parent": a Stop button for the bar, while
 * the subagent is queued or running, and the notice above the bar when Stop fails. Both are null
 * for any other thread, or for a session whose Gentle Shell lacks the method.
 */
export function useGentleSubagentBar(threadRef: ScopedThreadRef): {
  readonly action: ReactNode;
  readonly panel: ReactNode;
} {
  const { environmentId } = threadRef;
  const target = useAtomValue(
    environmentThreadDetails.structureValueAtom(threadRef, deriveGentleSubagentBarTarget),
  );
  const m = useMessages();
  const theme = useTheme();
  // Hooks run for every thread; a target of null makes the state hook ignore the placeholder.
  const rootThreadId = target?.rootThreadId ?? GENTLE_NO_THREAD;
  const state = useGentleDesktopState({
    environmentId,
    threadId: rootThreadId,
    enabled: target !== null,
  });
  const call = useGentleCall(environmentId, rootThreadId);
  const [stop, setStop] = useState<GentleStopProgress>("idle");
  const [notice, setNotice] = useState<string | null>(null);

  if (target === null) return { action: null, panel: null };
  const controls = deriveGentleSubagentControls({ state, target, stop });
  if (!controls.stoppable) return { action: null, panel: null };

  const requestStop = async () => {
    if (target.agentId === null) return;
    setStop("stopping");
    setNotice(null);
    const settled = await call({ method: "cancel_subagent", params: { id: target.agentId } });
    if (settled.kind === "answered") {
      setStop(gentleStopProgressAfterCancel(readGentleCancelledAgent(settled.result)));
    } else if (settled.kind === "failed") {
      setStop("idle");
      setNotice(gentleDesktopErrorMessage(settled.error, m));
    }
  };

  return {
    action: (
      <Button
        label={controls.stopping ? m(msg("Stopping…")) : m(msg("Stop subagent"))}
        compact
        tone="danger"
        disabled={controls.stopping}
        onPress={() => void requestStop()}
      />
    ),
    panel:
      notice === null ? null : (
        <Text fontSize={14} color={theme.danger}>
          {notice}
        </Text>
      ),
  };
}
