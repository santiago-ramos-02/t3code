import { useAtomValue } from "@effect/atom-react";
import {
  deriveGentleJobRow,
  gentleDesktopErrorMessage,
} from "@t3tools/client-runtime/state/gentle-desktop-agents";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { msg } from "gt-i18n";
import { useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import monoFont from "../../../../assets/fonts/MesloLGS-NF-Regular.ttf";
import { useMessages } from "../../../../i18n/messages.ts";
import {
  gentleDesktopEnvironment,
  useGentleDesktopState,
} from "../../../../state/gentleDesktop.ts";
import { Button } from "../../../../ui/Button.tsx";
import { useTheme } from "../../../../ui/theme.ts";
import { useGentleCall, useGentleJobOutput } from "./useGentleAgentReads.ts";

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
  const theme = useTheme();
  const m = useMessages();
  const state = useGentleDesktopState({ environmentId, threadId, enabled: true });
  const permitted = useAtomValue(gentleDesktopEnvironment.call.permissionAtom(environmentId));
  const call = useGentleCall(environmentId, threadId);
  const [stop, setStop] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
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
    setNotice(null);
    const settled = await call({ method: "cancel_job", params: { id: row.jobId } });
    if (settled.kind === "failed") {
      setStop(false);
      setNotice(gentleDesktopErrorMessage(settled.error, m));
    } else if (settled.kind === "answered" && expanded) {
      // Gentle's next jobs update ends the job; a read shows its last output.
      refresh();
    }
  };

  return (
    <View layout={{ gap: 6 }}>
      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {row.canReadOutput ? (
          <Button
            label={expanded ? m(msg("Hide output")) : m(msg("Output"))}
            compact
            tone="secondary"
            onPress={() => setExpanded(!expanded)}
          />
        ) : null}
        {row.stoppable ? (
          <Button
            label={row.stopping ? m(msg("Stopping…")) : m(msg("Stop"))}
            compact
            tone="danger"
            disabled={row.stopping}
            onPress={() => void requestStop()}
          />
        ) : null}
      </View>
      {notice === null ? null : (
        <Text fontSize={14} color={theme.danger}>
          {notice}
        </Text>
      )}
      {expanded && row.canReadOutput ? (
        <>
          {error === null ? null : (
            <Text fontSize={14} color={theme.danger}>
              {error}
            </Text>
          )}
          {output === null ? (
            error === null ? (
              <Text fontSize={12} color={theme.secondary}>
                {m(msg("Loading…"))}
              </Text>
            ) : null
          ) : (
            <>
              {output.truncated ? (
                <Text fontSize={12} color={theme.secondary}>
                  {m(msg("Showing the last lines only."))}
                </Text>
              ) : null}
              <Text font={monoFont} fontSize={12} color={theme.foreground}>
                {output.output === "" ? m(msg("No output yet.")) : output.output}
              </Text>
            </>
          )}
        </>
      ) : null}
    </View>
  );
}
