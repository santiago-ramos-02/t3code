import {
  settleGentleCall,
  startGentleJobOutputRead,
  type GentleCaller,
} from "@t3tools/client-runtime/state/gentle-desktop-agents";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { GentleDesktopJobOutput } from "@t3tools/contracts/gentleDesktop";
import { useEffect, useMemo, useState } from "react";

import { useMessages } from "../../../../i18n/messages.ts";
import { gentleDesktopEnvironment } from "../../../../state/gentleDesktop.ts";
import { appAtomRegistry } from "../../../../state/registry.ts";

/** Runs one Gentle desktop method on the Pi thread's live session and settles its outcome. */
export function useGentleCall(environmentId: EnvironmentId, threadId: ThreadId): GentleCaller {
  return useMemo(
    () => (call, signal) =>
      runAtomCommand(
        appAtomRegistry,
        gentleDesktopEnvironment.call,
        { environmentId, input: { threadId, call } },
        { reportFailure: false, reportDefect: false, signal },
      ).then(settleGentleCall),
    [environmentId, threadId],
  );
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
