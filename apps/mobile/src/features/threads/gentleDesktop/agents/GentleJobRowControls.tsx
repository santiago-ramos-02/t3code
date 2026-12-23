import { useAtomValue } from "@effect/atom-react";
import {
  deriveGentleJobRow,
  gentleDesktopErrorMessage,
} from "@t3tools/client-runtime/state/gentle-desktop-agents";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Alert, View } from "react-native";

import { AppText as Text } from "../../../../components/ui/AppText";
import { Button } from "../../../../components/ui/Button";
import { gentleDesktopEnvironment, useGentleDesktopState } from "../../../../state/gentleDesktop";
import { useGentleCall, useGentleJobOutput } from "./useGentleAgentReads";

/**
 * What a background-work row for one of the Gentle session's jobs adds under its title: the job's
 * recent output, and Stop while it runs. The row's own thread holds the session, so the thread id
 * is the parent's. Nothing renders for a job the session does not list or cannot act on.
 */
export function GentleJobRowControls(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly taskId: string;
}) {
  const { environmentId, threadId, taskId } = props;
  const gt = useGT();
  const resolve = useMessages();
  const state = useGentleDesktopState({ environmentId, threadId, enabled: true });
  const permitted = useAtomValue(gentleDesktopEnvironment.call.permissionAtom(environmentId));
  const call = useGentleCall(environmentId, threadId);
  const [stop, setStop] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const row = deriveGentleJobRow({ state, taskId, stop });
  const { output, error, refresh } = useGentleJobOutput({
    environmentId,
    rootThreadId: threadId,
    jobId: expanded && row !== null ? row.jobId : null,
    running: row?.stoppable === true,
  });
  if (row === null || !permitted) return null;

  const requestStop = async () => {
    setStop(true);
    const settled = await call({ method: "cancel_job", params: { id: row.jobId } });
    if (settled.kind === "failed") {
      setStop(false);
      Alert.alert(gt`Could not stop the job`, gentleDesktopErrorMessage(settled.error, resolve));
    } else if (settled.kind === "answered" && expanded) {
      // Gentle's next jobs update ends the job; a read shows its last output.
      refresh();
    }
  };

  return (
    <View className="gap-2">
      <View className="flex-row gap-2">
        {row.canReadOutput ? (
          <Button
            label={expanded ? gt`Hide output` : gt`Output`}
            size="compact"
            tone="secondary"
            onPress={() => setExpanded(!expanded)}
          />
        ) : null}
        {row.stoppable ? (
          <Button
            label={row.stopping ? gt`Stopping…` : gt`Stop`}
            size="compact"
            tone="danger"
            disabled={row.stopping}
            onPress={() => void requestStop()}
          />
        ) : null}
      </View>
      {expanded && row.canReadOutput ? (
        <JobOutput
          output={output?.output ?? null}
          truncated={output?.truncated === true}
          error={error}
        />
      ) : null}
    </View>
  );
}

/** A job's last output lines, or what is keeping them from showing. */
function JobOutput(props: {
  readonly output: string | null;
  readonly truncated: boolean;
  readonly error: string | null;
}) {
  return (
    <View className="gap-1">
      {props.error !== null ? (
        <Text
          selectable
          accessibilityRole="alert"
          className="font-sans text-sm text-danger-foreground"
        >
          {props.error}
        </Text>
      ) : null}
      {props.output === null ? (
        props.error === null ? (
          <Text className="font-sans text-xs text-foreground-secondary">
            <T>Loading…</T>
          </Text>
        ) : null
      ) : (
        <>
          {props.truncated ? (
            <Text className="font-sans text-xs text-foreground-secondary">
              <T>Showing the last lines only.</T>
            </Text>
          ) : null}
          <Text selectable className="font-mono text-xs text-foreground">
            {props.output === "" ? <T>No output yet.</T> : props.output}
          </Text>
        </>
      )}
    </View>
  );
}
