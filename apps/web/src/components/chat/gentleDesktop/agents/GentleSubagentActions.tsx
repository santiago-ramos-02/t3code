import {
  deriveGentleSubagentBarTarget,
  deriveGentleSubagentControls,
  gentleDesktopErrorMessage,
  gentleStopProgressAfterCancel,
  readGentleCancelledAgent,
  type GentleStopProgress,
  type GentleSubagentBarTarget,
} from "@t3tools/client-runtime/state/gentle-desktop-agents";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT, useMessages } from "gt-react";
import { SquareIcon } from "lucide-react";
import { useState } from "react";

import { useThreadStructureValue } from "~/state/entities";
import { useGentleDesktopState } from "~/state/gentleDesktop";
import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { toastManager } from "~/components/ui/toast";
import { useGentleCall } from "./useGentleAgentReads";

/**
 * What a Gentle subagent's thread offers beside "Open parent": a Stop while it is queued or
 * running. Nothing renders for any other thread, or for a session whose Gentle Shell lacks the
 * method.
 */
export function GentleSubagentActions({
  threadRef,
}: {
  readonly threadRef: ScopedThreadRef | null;
}) {
  const target = useThreadStructureValue(threadRef, deriveGentleSubagentBarTarget);
  return target === null || threadRef === null ? null : (
    <GentleSubagentControls environmentId={threadRef.environmentId} target={target} />
  );
}

function GentleSubagentControls(props: {
  readonly environmentId: EnvironmentId;
  readonly target: GentleSubagentBarTarget;
}) {
  const { environmentId, target } = props;
  const { rootThreadId, agentId } = target;
  const gt = useGT();
  const m = useMessages();
  const state = useGentleDesktopState({ environmentId, threadId: rootThreadId, enabled: true });
  const call = useGentleCall(environmentId, rootThreadId);
  const [stop, setStop] = useState<GentleStopProgress>("idle");
  const { stoppable, stopping } = deriveGentleSubagentControls({ state, target, stop });

  const requestStop = async () => {
    if (agentId === null) return;
    setStop("stopping");
    const settled = await call({ method: "cancel_subagent", params: { id: agentId } });
    if (settled.kind === "answered") {
      setStop(gentleStopProgressAfterCancel(readGentleCancelledAgent(settled.result)));
    } else if (settled.kind === "failed") {
      setStop("idle");
      toastManager.add({
        type: "error",
        title: gt`Could not stop the subagent`,
        description: gentleDesktopErrorMessage(settled.error, m),
      });
    }
  };

  if (!stoppable) return null;
  return (
    <Button size="sm" variant="ghost" disabled={stopping} onClick={() => void requestStop()}>
      {stopping ? <Spinner aria-hidden role="presentation" /> : <SquareIcon />}
      <span className="@max-[640px]/composer-surface:sr-only">
        {stopping ? <T>Stopping…</T> : <T>Stop</T>}
      </span>
    </Button>
  );
}
