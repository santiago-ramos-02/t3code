import {
  settleGentleCall,
  startGentleJobOutputRead,
  startGentleTranscriptRead,
} from "@t3tools/client-runtime/state/gentle-desktop-agents";
import type {
  EnvironmentId,
  GentleDesktopCall,
  GentleDesktopJobOutput,
  GentleDesktopSubagentThread,
  ThreadId,
} from "@t3tools/contracts";
import { useMessages } from "gt-react-native";
import { useEffect, useState } from "react";

import { gentleDesktopEnvironment } from "../../../../state/gentleDesktop";
import { useAtomCommand } from "../../../../state/use-atom-command";

/** Runs one Gentle desktop method on the Pi thread's live session and settles its outcome. */
export function useGentleCall(environmentId: EnvironmentId, threadId: ThreadId) {
  const run = useAtomCommand(gentleDesktopEnvironment.call, {
    reportFailure: false,
    reportDefect: false,
  });
  return (call: GentleDesktopCall, signal?: AbortSignal) =>
    run({ environmentId, input: { threadId, call } }, { signal }).then(settleGentleCall);
}

/**
 * A subagent's transcript for as long as the view that uses it is mounted. Gentle has no event
 * for it, so it is read now and, while the agent runs, every two seconds, asking only for what
 * changed. `refresh` reads the whole window again.
 */
export function useGentleSubagentTranscript(input: {
  readonly environmentId: EnvironmentId;
  readonly rootThreadId: ThreadId;
  readonly agentId: string;
  readonly running: boolean;
}) {
  const { environmentId, rootThreadId, agentId, running } = input;
  const call = useGentleCall(environmentId, rootThreadId);
  const resolve = useMessages();
  const [thread, setThread] = useState<GentleDesktopSubagentThread | null>(null);
  const [error, setError] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls Gentle, which has no event for a subagent's transcript, only while the sheet is open and the agent runs
  useEffect(
    () =>
      startGentleTranscriptRead({
        call,
        resolve,
        agentId,
        keepPolling: running,
        onThread: setThread,
        onError: setError,
      }),
    [agentId, call, resolve, running],
  );

  return {
    thread: thread?.id === agentId ? thread : null,
    error,
    refresh: () => {
      void startGentleTranscriptRead({
        call,
        resolve,
        agentId,
        keepPolling: false,
        onThread: setThread,
        onError: setError,
      });
    },
  };
}

/** A job's last output lines while its row is open, read now and every two seconds while it runs. */
export function useGentleJobOutput(input: {
  readonly environmentId: EnvironmentId;
  readonly rootThreadId: ThreadId;
  readonly jobId: string | null;
  readonly running: boolean;
}) {
  const { environmentId, rootThreadId, jobId, running } = input;
  const call = useGentleCall(environmentId, rootThreadId);
  const resolve = useMessages();
  const [output, setOutput] = useState<GentleDesktopJobOutput | null>(null);
  const [error, setError] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls Gentle, which has no event for a job's output, only while its row is open and the job runs
  useEffect(
    () =>
      jobId === null
        ? undefined
        : startGentleJobOutputRead({
            call,
            resolve,
            jobId,
            keepPolling: running,
            onOutput: setOutput,
            onError: setError,
          }),
    [call, jobId, resolve, running],
  );

  return {
    output: output?.job.id === jobId ? output : null,
    error,
    refresh: () => {
      if (jobId === null) return;
      void startGentleJobOutputRead({
        call,
        resolve,
        jobId,
        keepPolling: false,
        onOutput: setOutput,
        onError: setError,
      });
    },
  };
}
