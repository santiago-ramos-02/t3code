import {
  GentleDesktopError,
  isProviderNativeSubagentThread,
  type GentleDesktopBackgroundSubagentsState,
  type GentleDesktopCall,
  type GentleDesktopJob,
  type GentleDesktopJobOutput,
  type GentleDesktopResult,
  type GentleDesktopSubagent,
  type GentleDesktopSessionState,
  type GentleDesktopSubagentThread,
  type OrchestrationV2AppThread,
  type OrchestrationV2AppThreadLineage,
  type OrchestrationV2ExecutionNode,
  type ThreadId,
  isOrchestrationV2WorkActive,
} from "@t3tools/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { mSource, msg, type M } from "gt-i18n";

import { errorDisplayMessage } from "../errors/translatable.ts";
import { gentleDesktopSupports } from "./gentleDesktop.ts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "./runtime.ts";

/** Gentle has no event for a subagent's transcript or a job's output, so an open view polls. */
export const GENTLE_POLL_INTERVAL_MS = 2_000;

const JOB_NATIVE_PREFIX = "gentle:job:";
const AGENT_NATIVE_PREFIX = "gentle:";
const WORKFLOW_NATIVE_PREFIX = "gentle-workflow:";

/** The Pi session a Gentle subagent thread belongs to, and the Gentle agent it shows. */
export interface GentleSubagentBarTarget {
  /** The thread whose live Gentle session runs the agent; the one every call is made on. */
  readonly rootThreadId: ThreadId;
  /** Gentle's own id for the subagent, or null on the thread that groups one turn's subagents. */
  readonly agentId: string | null;
  /** The thread shows the subagent as still working. */
  readonly projectedActive: boolean;
}

/** The part of a thread's projection that says which Gentle subagent it shows. */
export interface GentleSubagentProjection {
  readonly thread: Pick<OrchestrationV2AppThread, "creationSource"> & {
    readonly lineage: Pick<
      OrchestrationV2AppThreadLineage,
      "relationshipToParent" | "rootThreadId"
    >;
  };
  readonly nodes: ReadonlyArray<
    Pick<OrchestrationV2ExecutionNode, "kind" | "runId" | "nativeItemRef" | "status">
  >;
}

/**
 * The Gentle session and agent behind a subagent thread, read from the id T3 keeps for the
 * gentle-pi task when it projects it (`gentle:<task id>`), so the thread's controls act on
 * exactly that agent. Reviewers and other providers' subagents carry other ids and get none.
 */
export function deriveGentleSubagentBarTarget(
  projection: GentleSubagentProjection,
): GentleSubagentBarTarget | null {
  if (!isProviderNativeSubagentThread(projection.thread)) return null;
  const node = projection.nodes.findLast(
    (candidate) => candidate.kind === "root_turn" && candidate.runId === null,
  );
  const nativeId = node?.nativeItemRef?.nativeId;
  if (
    node === undefined ||
    node.nativeItemRef?.driver !== "pi" ||
    nativeId === null ||
    nativeId === undefined
  ) {
    return null;
  }
  const rootThreadId = projection.thread.lineage.rootThreadId;
  const projectedActive = isOrchestrationV2WorkActive(node.status);
  if (nativeId.startsWith(WORKFLOW_NATIVE_PREFIX)) {
    return { rootThreadId, agentId: null, projectedActive };
  }
  if (!nativeId.startsWith(AGENT_NATIVE_PREFIX) || nativeId.startsWith(JOB_NATIVE_PREFIX)) {
    return null;
  }
  const agentId = nativeId.slice(AGENT_NATIVE_PREFIX.length);
  return agentId === "" ? null : { rootThreadId, agentId, projectedActive };
}

export function findGentleAgent(
  agents: ReadonlyArray<GentleDesktopSubagent> | undefined,
  agentId: string | null,
): GentleDesktopSubagent | undefined {
  return agentId === null ? undefined : agents?.find((agent) => agent.id === agentId);
}

const ACTIVE_AGENT_STATUSES: ReadonlySet<GentleDesktopSubagent["status"]> = new Set([
  "queued",
  "running",
  "waiting",
]);

export const isGentleAgentActive = (agent: Pick<GentleDesktopSubagent, "status">) =>
  ACTIVE_AGENT_STATUSES.has(agent.status);

/** Gentle cancels a queued or running subagent; a waiting one is waiting on its parent. */
export const canStopGentleAgent = (agent: Pick<GentleDesktopSubagent, "status">) =>
  agent.status === "queued" || agent.status === "running";

export const canStopGentleJob = (job: Pick<GentleDesktopJob, "status">) => job.status === "running";

/**
 * The transcript after one read. Gentle answers a read at the version already held with no items,
 * which leaves the view as it is; any other answer is the whole bounded window, which replaces it.
 */
export function applyGentleSubagentThread(
  previous: GentleDesktopSubagentThread | null,
  next: GentleDesktopSubagentThread,
): GentleDesktopSubagentThread {
  return previous !== null &&
    previous.id === next.id &&
    previous.version === next.version &&
    next.items.length === 0
    ? previous
    : next;
}

/** Where a Stop of this subagent stands: asked for, with Gentle's update still to come, or done. */
export type GentleStopProgress = "idle" | "stopping" | "ended";

/** What a Gentle subagent's thread offers right now, from the session state and its own progress. */
export function deriveGentleSubagentControls(input: {
  readonly state: Pick<GentleDesktopSessionState, "available" | "capabilities" | "agents" | "jobs">;
  readonly target: GentleSubagentBarTarget;
  readonly stop: GentleStopProgress;
}) {
  const { state, target, stop } = input;
  const agent = findGentleAgent(state.agents, target.agentId);
  const live = stop !== "ended" && isGentleSubagentLive(agent, target.projectedActive);
  const jobs = state.jobs ?? [];
  return {
    live,
    canReadTranscript:
      target.agentId !== null && gentleDesktopSupports(state, "get_subagent_thread"),
    stoppable:
      target.agentId !== null &&
      live &&
      gentleDesktopSupports(state, "cancel_subagent") &&
      (agent === undefined || canStopGentleAgent(agent) || stop === "stopping"),
    stopping: stop === "stopping" && live,
    jobs,
    canReadJobs: jobs.length > 0 && gentleDesktopSupports(state, "get_job_output"),
    canStopJobs: gentleDesktopSupports(state, "cancel_job"),
  };
}

/** Gentle's job id when `taskId` is one of the parent thread's background tasks for a job. */
export function gentleJobIdOfTask(taskId: string): string | null {
  if (!taskId.startsWith(JOB_NATIVE_PREFIX)) return null;
  const jobId = taskId.slice(JOB_NATIVE_PREFIX.length);
  return jobId === "" ? null : jobId;
}

/**
 * What a background-work row for one of the session's jobs offers: its output and a Stop while it
 * runs. Null for any other row, a job the session does not list, or a session that can do neither.
 * `stop` is that row's own Stop request, which reads as stopping until the jobs update ends the job.
 */
export function deriveGentleJobRow(input: {
  readonly state: Pick<GentleDesktopSessionState, "available" | "capabilities" | "jobs">;
  readonly taskId: string;
  readonly stop: boolean;
}) {
  const { state } = input;
  const jobId = gentleJobIdOfTask(input.taskId);
  const job = jobId === null ? undefined : state.jobs?.find((candidate) => candidate.id === jobId);
  if (jobId === null || job === undefined) return null;
  const canReadOutput = gentleDesktopSupports(state, "get_job_output");
  const stoppable = canStopGentleJob(job) && gentleDesktopSupports(state, "cancel_job");
  if (!canReadOutput && !stoppable) return null;
  return { jobId, canReadOutput, stoppable, stopping: stoppable && input.stop };
}

/** Progress after Gentle answers a cancel: a queued agent ends at once, a running one winds down. */
export const gentleStopProgressAfterCancel = (
  cancelled: GentleDesktopSubagent | null,
): GentleStopProgress =>
  cancelled !== null && !isGentleAgentActive(cancelled) ? "ended" : "stopping";

export type GentleCallSettled =
  | { readonly kind: "answered"; readonly result: GentleDesktopResult }
  | { readonly kind: "failed"; readonly error: unknown }
  | { readonly kind: "interrupted" };

/** One Gentle call as a client command settled it. */
export function settleGentleCall(
  result: AtomCommandResult<GentleDesktopResult, unknown>,
): GentleCallSettled {
  if (result._tag === "Success") return { kind: "answered", result: result.value };
  return isAtomCommandInterrupted(result)
    ? { kind: "interrupted" }
    : { kind: "failed", error: squashAtomCommandFailure(result) };
}

const ERROR_MESSAGES = {
  not_found: msg("This item is no longer in the Gentle session."),
  agents_unavailable: msg("Gentle is not running subagents in this session."),
  jobs_unavailable: msg("Gentle is not running background jobs in this session."),
  background_subagents_busy: msg(
    "Another change to background subagents is in progress. Try again in a moment.",
  ),
  background_subagents_unavailable: msg(
    "Gentle cannot read or change the background subagents setting in this session.",
  ),
  unavailable: msg("This thread has no live Gentle session."),
  timeout: msg("Gentle did not answer in time. Try again."),
} as const;

const isGentleDesktopError = Schema.is(GentleDesktopError);
const isKnownErrorCode = (code: string): code is keyof typeof ERROR_MESSAGES =>
  Object.hasOwn(ERROR_MESSAGES, code);

/** What to tell the user about a failed call: plain text for the codes users can run into. */
export function gentleDesktopErrorMessage(error: unknown, resolve: M = mSource): string {
  if (isGentleDesktopError(error) && isKnownErrorCode(error.code)) {
    return resolve(ERROR_MESSAGES[error.code]);
  }
  return errorDisplayMessage(error, resolve) ?? resolve(msg("Something went wrong. Try again."));
}

export const readGentleSubagentThread = (result: GentleDesktopResult) =>
  result.method === "get_subagent_thread" ? result.data : null;

export const readGentleJobOutput = (result: GentleDesktopResult): GentleDesktopJobOutput | null =>
  result.method === "get_job_output" ? result.data : null;

export const readGentleBackgroundSubagentsState = (result: GentleDesktopResult) =>
  result.method === "get_background_subagents" ? result.data : null;

export const readGentleBackgroundSubagentsChange = (result: GentleDesktopResult) =>
  result.method === "set_background_subagents" ? result.data : null;

export const readGentleCancelledAgent = (result: GentleDesktopResult) =>
  result.method === "cancel_subagent" ? result.data.agent : null;

export interface GentlePollInput {
  readonly intervalMs?: number;
  /** Reads once. A failed read is reported and polling goes on, since the next may succeed. */
  readonly read: (signal: AbortSignal) => Promise<GentleCallSettled>;
  readonly onAnswer: (result: GentleDesktopResult) => void;
  readonly onError: (error: unknown) => void;
  /**
   * False reads once and stops: a view of something that is done shows its final state, then
   * leaves Gentle alone.
   */
  readonly keepPolling: boolean;
}

/** Reads now and, while `keepPolling`, every interval, until the returned stop is called. */
export function startGentlePoll(input: GentlePollInput): () => void {
  const controller = new AbortController();
  const read = Effect.promise((signal) => input.read(signal)).pipe(
    Effect.map((settled) => {
      if (settled.kind === "answered") input.onAnswer(settled.result);
      else if (settled.kind === "failed") input.onError(settled.error);
    }),
  );
  const program = input.keepPolling
    ? read.pipe(
        Effect.repeat(
          Schedule.spaced(Duration.millis(input.intervalMs ?? GENTLE_POLL_INTERVAL_MS)),
        ),
      )
    : read;
  void Effect.runPromiseExit(program, { signal: controller.signal });
  return () => controller.abort();
}

/** The transcript's items with the keys they render under: their place in the window Gentle sent. */
export function keyGentleThreadItems(items: GentleDesktopSubagentThread["items"]) {
  return items.map((item, position) => ({ key: position, item }));
}

/** Runs one Gentle method on a thread's live session and settles the outcome. */
export type GentleCaller = (
  call: GentleDesktopCall,
  signal?: AbortSignal,
) => Promise<GentleCallSettled>;

/**
 * Reads a subagent's transcript now and, while `keepPolling`, every interval, asking Gentle only
 * for what changed since the last read. Each answer reaches `onThread` as the view to show.
 */
export function startGentleTranscriptRead(input: {
  readonly call: GentleCaller;
  readonly resolve: M;
  readonly agentId: string;
  readonly keepPolling: boolean;
  readonly onThread: (thread: GentleDesktopSubagentThread) => void;
  /** A failure's plain message, or null once a read succeeds again. */
  readonly onError: (message: string | null) => void;
}): () => void {
  let held: GentleDesktopSubagentThread | null = null;
  return startGentlePoll({
    keepPolling: input.keepPolling,
    read: (signal) => input.call(gentleSubagentThreadCall(input.agentId, held?.version), signal),
    onAnswer: (result) => {
      const next = readGentleSubagentThread(result);
      if (next === null) return;
      held = applyGentleSubagentThread(held, next);
      input.onThread(held);
      input.onError(null);
    },
    onError: (failure) => input.onError(gentleDesktopErrorMessage(failure, input.resolve)),
  });
}

/** Reads a job's output now and, while `keepPolling`, every interval. */
export function startGentleJobOutputRead(input: {
  readonly call: GentleCaller;
  readonly resolve: M;
  readonly jobId: string;
  readonly keepPolling: boolean;
  readonly onOutput: (output: GentleDesktopJobOutput) => void;
  readonly onError: (message: string | null) => void;
}): () => void {
  return startGentlePoll({
    keepPolling: input.keepPolling,
    read: (signal) => input.call({ method: "get_job_output", params: { id: input.jobId } }, signal),
    onAnswer: (result) => {
      const output = readGentleJobOutput(result);
      if (output === null) return;
      input.onOutput(output);
      input.onError(null);
    },
    onError: (failure) => input.onError(gentleDesktopErrorMessage(failure, input.resolve)),
  });
}

export const gentleSubagentThreadCall = (
  id: string,
  sinceVersion: number | undefined,
): GentleDesktopCall => ({
  method: "get_subagent_thread",
  params: sinceVersion === undefined ? { id } : { id, sinceVersion },
});

/**
 * Whether a Gentle subagent can still gain transcript items: Gentle's own word when it lists the
 * agent, otherwise what the thread shows.
 */
export const isGentleSubagentLive = (
  agent: GentleDesktopSubagent | undefined,
  projectedActive: boolean,
) => (agent === undefined ? projectedActive : isGentleAgentActive(agent));

const POLICY_LABELS = { on: msg("On"), off: msg("Off") } as const;

const SOURCE_LABELS = {
  project: msg("this project's setting"),
  global: msg("the machine-wide setting"),
  environment: msg("the environment variable"),
  default: msg("Gentle's default"),
} as const;

/** What the background subagents section shows for Gentle's answer. */
export function describeGentleBackgroundSubagents(
  state: GentleDesktopBackgroundSubagentsState,
  resolve: M = mSource,
) {
  const status = resolve(POLICY_LABELS[state.effective]);
  const source = resolve(SOURCE_LABELS[state.source]);
  return {
    status,
    source,
    /** For example "Off, from this project's setting". */
    summary: resolve(msg`${{ status }}, from ${{ source }}`),
    /** The policy a switch would ask for. */
    nextPolicy: state.effective === "on" ? ("off" as const) : ("on" as const),
    problem: state.malformed
      ? resolve(msg("The setting file is not valid, so background subagents stay off."))
      : state.capability === "absent"
        ? resolve(msg("This session cannot launch background subagents."))
        : null,
  };
}
