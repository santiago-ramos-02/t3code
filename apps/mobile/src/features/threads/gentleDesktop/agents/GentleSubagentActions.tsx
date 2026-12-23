import {
  deriveGentleSubagentBarTarget,
  deriveGentleSubagentControls,
  gentleDesktopErrorMessage,
  gentleStopProgressAfterCancel,
  readGentleCancelledAgent,
  type GentleStopProgress,
  type GentleSubagentBarTarget,
  type GentleSubagentProjection,
} from "@t3tools/client-runtime/state/gentle-desktop-agents";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Alert } from "react-native";

import { IconButton } from "../../../../components/ui/IconButton";
import { useGentleDesktopState } from "../../../../state/gentleDesktop";
import { useGentleCall } from "./useGentleAgentReads";

/**
 * What a Gentle subagent's thread offers beside "Open parent": a Stop while it is queued or
 * running. Nothing renders for any other thread, or for a session whose Gentle Shell lacks the
 * method.
 */
export function GentleSubagentActions(props: {
  readonly environmentId: EnvironmentId;
  readonly projection: GentleSubagentProjection | null;
}) {
  const target = props.projection === null ? null : deriveGentleSubagentBarTarget(props.projection);
  return target === null ? null : (
    <GentleSubagentControls environmentId={props.environmentId} target={target} />
  );
}

function GentleSubagentControls(props: {
  readonly environmentId: EnvironmentId;
  readonly target: GentleSubagentBarTarget;
}) {
  const { environmentId, target } = props;
  const gt = useGT();
  const m = useMessages();
  const state = useGentleDesktopState({
    environmentId,
    threadId: target.rootThreadId,
    enabled: true,
  });
  const call = useGentleCall(environmentId, target.rootThreadId);
  const [stop, setStop] = useState<GentleStopProgress>("idle");
  const { stoppable, stopping } = deriveGentleSubagentControls({ state, target, stop });

  const requestStop = async () => {
    if (target.agentId === null) return;
    setStop("stopping");
    const settled = await call({ method: "cancel_subagent", params: { id: target.agentId } });
    if (settled.kind === "answered") {
      setStop(gentleStopProgressAfterCancel(readGentleCancelledAgent(settled.result)));
    } else if (settled.kind === "failed") {
      setStop("idle");
      Alert.alert(gt`Could not stop the subagent`, gentleDesktopErrorMessage(settled.error, m));
    }
  };

  if (!stoppable) return null;
  return (
    // An icon, so the bar's whole agent name still fits beside "Open parent" on a phone.
    <IconButton
      accessibilityLabel={stopping ? gt`Stopping…` : gt`Stop subagent`}
      icon="stop.fill"
      variant="tonal"
      disabled={stopping}
      onPress={() => void requestStop()}
    />
  );
}
