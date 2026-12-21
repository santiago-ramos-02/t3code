import {
  canStopGentleJob,
  deriveGentleSubagentBarTarget,
  deriveGentleSubagentControls,
  gentleDesktopErrorMessage,
  gentleStopProgressAfterCancel,
  keyGentleThreadItems,
  readGentleCancelledAgent,
  type GentleStopProgress,
  type GentleSubagentBarTarget,
  type GentleSubagentProjection,
} from "@t3tools/client-runtime/state/gentle-desktop-agents";
import {
  type EnvironmentId,
  type GentleDesktopJob,
  type GentleDesktopSubagentThreadItem,
} from "@t3tools/contracts";
import { T, useGT, useMessages, Var } from "gt-react";
import { ListChecksIcon, ScrollTextIcon, SquareIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useGentleDesktopState } from "~/state/gentleDesktop";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Spinner } from "~/components/ui/spinner";
import { toastManager } from "~/components/ui/toast";
import {
  useGentleCall,
  useGentleJobOutput,
  useGentleSubagentTranscript,
} from "./useGentleAgentReads";

/**
 * What a Gentle subagent's thread offers beside "Open parent": its live transcript, a Stop while it
 * is queued or running, and the session's background jobs with their output. Nothing renders for
 * any other thread, or for a session whose Gentle Shell lacks the methods.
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
  const { rootThreadId, agentId } = target;
  const gt = useGT();
  const m = useMessages();
  const state = useGentleDesktopState({ environmentId, threadId: rootThreadId, enabled: true });
  const call = useGentleCall(environmentId, rootThreadId);
  const [transcriptOpen, setTranscriptOpen] = useState(false);
  const [jobsOpen, setJobsOpen] = useState(false);
  const [stop, setStop] = useState<GentleStopProgress>("idle");
  const { live, canReadTranscript, stoppable, stopping, jobs, canReadJobs, canStopJobs } =
    deriveGentleSubagentControls({ state, target, stop });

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

  if (!canReadTranscript && !stoppable && !canReadJobs) return null;
  return (
    <>
      {canReadTranscript ? (
        <Button size="sm" variant="ghost" onClick={() => setTranscriptOpen(true)}>
          <ScrollTextIcon />
          <span className="@max-[640px]/composer-surface:sr-only">
            <T>Transcript</T>
          </span>
        </Button>
      ) : null}
      {stoppable ? (
        <Button size="sm" variant="ghost" disabled={stopping} onClick={() => void requestStop()}>
          {stopping ? <Spinner aria-hidden role="presentation" /> : <SquareIcon />}
          <span className="@max-[640px]/composer-surface:sr-only">
            {stopping ? <T>Stopping…</T> : <T>Stop</T>}
          </span>
        </Button>
      ) : null}
      {canReadJobs ? (
        <Button size="sm" variant="ghost" onClick={() => setJobsOpen(true)}>
          <ListChecksIcon />
          <span className="@max-[640px]/composer-surface:sr-only">
            <T>Jobs</T>
          </span>
        </Button>
      ) : null}
      {canReadTranscript && agentId !== null ? (
        <Dialog open={transcriptOpen} onOpenChange={setTranscriptOpen}>
          <DialogPopup className="max-w-2xl">
            <DialogHeader>
              <DialogTitle>
                <T>Subagent transcript</T>
              </DialogTitle>
              <DialogDescription>
                {live ? <T>Updates while the subagent runs.</T> : <T>The subagent has finished.</T>}
              </DialogDescription>
            </DialogHeader>
            {transcriptOpen ? (
              <TranscriptBody
                environmentId={environmentId}
                target={target}
                agentId={agentId}
                running={live}
              />
            ) : null}
          </DialogPopup>
        </Dialog>
      ) : null}
      {canReadJobs ? (
        <Dialog open={jobsOpen} onOpenChange={setJobsOpen}>
          <DialogPopup className="max-w-2xl">
            <DialogHeader>
              <DialogTitle>
                <T>Background jobs</T>
              </DialogTitle>
              <DialogDescription>
                <T>Commands and monitors this Gentle session runs in the background.</T>
              </DialogDescription>
            </DialogHeader>
            {jobsOpen ? (
              <JobsBody
                environmentId={environmentId}
                target={target}
                jobs={jobs}
                canStop={canStopJobs}
              />
            ) : null}
          </DialogPopup>
        </Dialog>
      ) : null}
    </>
  );
}

function TranscriptBody(props: {
  readonly environmentId: EnvironmentId;
  readonly target: GentleSubagentBarTarget;
  readonly agentId: string;
  readonly running: boolean;
}) {
  const { thread, error, refresh } = useGentleSubagentTranscript({
    environmentId: props.environmentId,
    rootThreadId: props.target.rootThreadId,
    agentId: props.agentId,
    running: props.running,
  });
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps a live transcript scrolled to its newest item until the reader scrolls up
  useEffect(() => {
    const element = scroller.current;
    if (element !== null && pinned.current) element.scrollTop = element.scrollHeight;
  });

  return (
    <>
      <DialogPanel>
        <div
          ref={scroller}
          className="flex max-h-[60vh] min-w-0 flex-col gap-3 overflow-y-auto"
          onScroll={(event) => {
            const element = event.currentTarget;
            pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 24;
          }}
        >
          {error !== null ? (
            <p role="alert" className="text-sm text-destructive-foreground">
              {error}
            </p>
          ) : null}
          {thread === null ? (
            error === null ? (
              <p className="text-sm text-muted-foreground">
                <T>Loading…</T>
              </p>
            ) : null
          ) : (
            <>
              {thread.truncated || thread.dropped > 0 ? (
                <p className="text-xs text-muted-foreground">
                  <T>Earlier steps are not shown.</T>
                </p>
              ) : null}
              {thread.items.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  <T>No transcript yet.</T>
                </p>
              ) : (
                keyGentleThreadItems(thread.items).map(({ key, item }) => (
                  <TranscriptItem key={key} item={item} />
                ))
              )}
            </>
          )}
        </div>
      </DialogPanel>
      <DialogFooter variant="bare">
        <Button size="sm" variant="outline" onClick={refresh}>
          <T>Refresh</T>
        </Button>
      </DialogFooter>
    </>
  );
}

function TranscriptItem(props: { readonly item: GentleDesktopSubagentThreadItem }) {
  const { item } = props;
  const gt = useGT();
  if (item.kind === "tool") {
    return (
      <section
        aria-label={gt`Tool ${{ name: item.name }}`}
        className="flex min-w-0 flex-col gap-1 border-s ps-3"
      >
        <span className="flex items-center gap-2 text-xs font-medium text-foreground">
          <code className="font-mono">{item.name}</code>
          {item.running ? (
            <span className="inline-flex items-center gap-1 text-muted-foreground">
              <Spinner size="xs" aria-hidden role="presentation" />
              <T>Running</T>
            </span>
          ) : item.isError ? (
            <span className="text-destructive-foreground">
              <T>Failed</T>
            </span>
          ) : null}
        </span>
        {item.args === undefined || item.args === "" ? null : (
          <code className="whitespace-pre-wrap break-all font-mono text-xs text-muted-foreground">
            {item.args}
          </code>
        )}
        {item.output === undefined || item.output === "" ? null : (
          <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words font-mono text-xs text-foreground">
            {item.output}
          </pre>
        )}
      </section>
    );
  }
  if (item.kind === "thinking") {
    return (
      <p className="whitespace-pre-wrap break-words text-sm italic text-muted-foreground">
        {item.text}
      </p>
    );
  }
  if (item.kind === "note") {
    return (
      <p className="whitespace-pre-wrap break-words border-s ps-3 text-xs text-muted-foreground">
        {item.text}
      </p>
    );
  }
  return <p className="whitespace-pre-wrap break-words text-sm text-foreground">{item.text}</p>;
}

function JobsBody(props: {
  readonly environmentId: EnvironmentId;
  readonly target: GentleSubagentBarTarget;
  readonly jobs: ReadonlyArray<GentleDesktopJob>;
  readonly canStop: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, target, jobs } = props;
  const call = useGentleCall(environmentId, target.rootThreadId);
  const [openId, setOpenId] = useState<string | null>(null);
  const [stopping, setStopping] = useState<ReadonlySet<string>>(new Set());
  const openJob = jobs.find((job) => job.id === openId);
  const { output, error, refresh } = useGentleJobOutput({
    environmentId,
    rootThreadId: target.rootThreadId,
    jobId: openJob?.id ?? null,
    running: openJob !== undefined && canStopGentleJob(openJob),
  });

  const stopJob = async (job: GentleDesktopJob) => {
    setStopping((ids) => new Set(ids).add(job.id));
    const settled = await call({ method: "cancel_job", params: { id: job.id } });
    if (settled.kind === "failed") {
      setStopping((ids) => {
        const next = new Set(ids);
        next.delete(job.id);
        return next;
      });
      toastManager.add({
        type: "error",
        title: gt`Could not stop the job`,
        description: gentleDesktopErrorMessage(settled.error, m),
      });
    } else if (settled.kind === "answered") {
      // Gentle's next jobs update drops the job from running; a read shows its last output.
      refresh();
    }
  };

  return (
    <DialogPanel>
      <ul className="m-0 flex list-none flex-col gap-3 p-0">
        {jobs.map((job) => {
          const running = canStopGentleJob(job) && !stopping.has(job.id);
          const expanded = job.id === openId;
          return (
            <li key={job.id} className="flex min-w-0 flex-col gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                  {job.label}
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  <JobStatus job={job} stopping={canStopGentleJob(job) && stopping.has(job.id)} />
                </span>
                <Button
                  size="compact"
                  variant="outline"
                  aria-expanded={expanded}
                  onClick={() => setOpenId(expanded ? null : job.id)}
                >
                  {expanded ? <T>Hide output</T> : <T>Output</T>}
                </Button>
                {props.canStop && canStopGentleJob(job) ? (
                  <Button
                    size="compact"
                    variant="outline"
                    disabled={!running}
                    onClick={() => void stopJob(job)}
                  >
                    {running ? <T>Stop</T> : <T>Stopping…</T>}
                  </Button>
                ) : null}
              </div>
              {expanded ? (
                <JobOutput
                  output={output?.output ?? null}
                  truncated={output?.truncated === true}
                  error={error}
                />
              ) : null}
            </li>
          );
        })}
      </ul>
    </DialogPanel>
  );
}

function JobStatus(props: { readonly job: GentleDesktopJob; readonly stopping: boolean }) {
  const { job } = props;
  if (props.stopping) return <T>Stopping…</T>;
  switch (job.status) {
    case "running":
      return <T>Running</T>;
    case "stopped":
      return <T>Stopped</T>;
    case "failed":
      return <T>Failed</T>;
    case "exited":
      return job.exitCode === undefined || job.exitCode === null ? (
        <T>Finished</T>
      ) : (
        <T>
          Finished with code <Var>{job.exitCode}</Var>
        </T>
      );
  }
}

/** A job's last output lines, or what is keeping them from showing. */
export function JobOutput(props: {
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
