import { useAtomValue } from "@effect/atom-react";
import {
  deriveGentleJobRow,
  gentleDesktopErrorMessage,
} from "@t3tools/client-runtime/state/gentle-desktop-agents";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { GentleDesktopJobOutput } from "@t3tools/contracts/gentleDesktop";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { gentleDesktopEnvironment, useGentleDesktopState } from "~/state/gentleDesktop";
import { InlineButton } from "../../../ui/button";
import { toastManager } from "../../../ui/toast";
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
      toastManager.add({
        type: "error",
        title: gt`Could not stop the job`,
        description: gentleDesktopErrorMessage(settled.error, resolve),
      });
    } else if (settled.kind === "answered" && expanded) {
      // Gentle's next jobs update ends the job; a read shows its last output.
      refresh();
    }
  };

  return (
    <GentleJobRowView
      row={row}
      expanded={expanded}
      output={output}
      error={error}
      onToggleOutput={() => setExpanded(!expanded)}
      onStop={() => void requestStop()}
    />
  );
}

/** The row's Output and Stop actions and, when open, the job's output. */
export function GentleJobRowView(props: {
  readonly row: NonNullable<ReturnType<typeof deriveGentleJobRow>>;
  readonly expanded: boolean;
  readonly output: GentleDesktopJobOutput | null;
  readonly error: string | null;
  readonly onToggleOutput: () => void;
  readonly onStop: () => void;
}) {
  const { row, expanded, output, error } = props;
  return (
    <>
      <div className="flex items-center gap-3">
        {row.canReadOutput ? (
          <InlineButton tone="muted" aria-expanded={expanded} onClick={props.onToggleOutput}>
            {expanded ? <T>Hide output</T> : <T>Output</T>}
          </InlineButton>
        ) : null}
        {row.stoppable ? (
          <InlineButton tone="destructive" disabled={row.stopping} onClick={props.onStop}>
            {row.stopping ? <T>Stopping…</T> : <T>Stop</T>}
          </InlineButton>
        ) : null}
      </div>
      {expanded && row.canReadOutput ? (
        <JobOutput
          output={output?.output ?? null}
          truncated={output?.truncated === true}
          error={error}
        />
      ) : null}
    </>
  );
}

/** A job's last output lines, or what is keeping them from showing. */
function JobOutput(props: {
  readonly output: string | null;
  readonly truncated: boolean;
  readonly error: string | null;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      {props.error !== null ? (
        <p role="alert" className="text-sm text-destructive-foreground">
          {props.error}
        </p>
      ) : null}
      {props.output === null ? (
        props.error === null ? (
          <p className="text-xs text-muted-foreground">
            <T>Loading…</T>
          </p>
        ) : null
      ) : (
        <>
          {props.truncated ? (
            <p className="text-xs text-muted-foreground">
              <T>Showing the last lines only.</T>
            </p>
          ) : null}
          <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words rounded-md border bg-muted/40 p-2 font-mono text-xs text-foreground">
            {props.output === "" ? <T>No output yet.</T> : props.output}
          </pre>
        </>
      )}
    </div>
  );
}
