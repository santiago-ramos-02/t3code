import type { NodeId, PlanId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2ExecutionNode,
  OrchestrationV2PendingBackgroundTask,
  OrchestrationV2PlanArtifact,
  OrchestrationV2PlanStep,
  OrchestrationV2ProviderRef,
  OrchestrationV2ProviderThread,
  OrchestrationV2Subagent,
  OrchestrationV2WorkflowAgent,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  GENTLE_ODD_PHASE_STATUS_KEY,
  type PiGentle,
  type PiGentleDeps,
  type PiGentleThreadState,
  type PiGentleTurn,
} from "@t3tools/provider-pi/server/gentleHooks";
import { backgroundWorkNotification } from "@t3tools/provider-core/server/notification";
import {
  makeSubagentChildThread,
  makeSubagentConversationArtifacts,
  subagentThreadTitle,
} from "@t3tools/provider-core/server/subagentProjection";
import {
  GENTLE_ACTIVITY_WIDGET_KEY,
  gentleTodoSteps,
  gentleWorkflowName,
  readGentleSnapshot,
  type GentleJob,
  type GentleTask,
  type GentleThreadItem,
} from "./PiGentleActivity.ts";

// Child thread items sort after the prompt, by their gentle-pi item number.
const CHILD_PROMPT_ORDINAL = 100;
const CHILD_FIRST_ITEM_ORDINAL = 101;
const CHILD_RESULT_ORDINAL = 1_000_000;
const WAKE_TEXT = "A background subagent finished.";
const JOB_WAKE_TEXT = "A background job finished.";

/** Entries this adapter wrote to the background roster: subagents, jobs, and workflows. */
const isGentleRosterTask = (taskId: string) =>
  taskId.startsWith("gentle:") || taskId.startsWith("gentle-workflow:");

function jobOutcome(job: GentleJob) {
  if (job.status === "stopped") return "cancelled" as const;
  if (job.status === "failed") return "failed" as const;
  if (job.exitCode == null) return "unknown" as const;
  return job.exitCode === 0 ? ("completed" as const) : ("failed" as const);
}

// gentle-pi's ODD phases in protocol order (gentle-shell lib/odd-phase.ts).
const ODD_PHASES = [
  "authorizing",
  "exploring",
  "researching",
  "deciding",
  "planning",
  "implementing",
  "checking",
  "closing",
] as const;
type OddPhase = (typeof ODD_PHASES)[number];

// The phase each Gentle AI agent works in, as gentle-shell infers it from a delegation
// (lib/odd-phase-inference.ts). Other agents take the orchestrator's last phase report.
const AGENT_PHASES = new Map<string, OddPhase>([
  ["gentle-ai-explore", "exploring"],
  ["gentle-ai-worker", "implementing"],
  ["gentle-ai-verify", "checking"],
]);

/** One stretch of the orchestrator's own work in a phase. */
interface PhaseSpan {
  readonly phase: OddPhase;
  readonly startedAt: DateTime.Utc;
  completedAt: DateTime.Utc | null;
}

const isOddPhase = (value: unknown): value is OddPhase =>
  ODD_PHASES.some((phase) => phase === value);

const fromEpochMillis = (millis: number) => DateTime.makeUnsafe(millis);
const toMillis = (value: DateTime.Utc | null) =>
  value === null ? null : DateTime.toEpochMillis(value);

const phaseTitle = (phase: OddPhase) => `${phase.charAt(0).toUpperCase()}${phase.slice(1)}`;

const workflowAgentState = (
  status: OrchestrationV2Subagent["status"],
): OrchestrationV2WorkflowAgent["state"] => {
  switch (status) {
    case "completed":
      return "completed";
    case "failed":
    case "interrupted":
    case "cancelled":
      return "failed";
    case "idle":
    case "pending":
      return "queued";
    case "running":
    case "waiting":
      return "running";
  }
};

const decodeToolArgs = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
/** One thread item as text, to tell whether it changed since it was last emitted. */
const fingerprint = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

/** Tool arguments arrive JSON-encoded and may be cut short, which leaves them as plain text. */
function toolInput(args: string | undefined): unknown {
  if (args === undefined || args.length === 0) return {};
  return Option.getOrElse(decodeToolArgs(args), () => ({ arguments: args }));
}

interface GentleTaskState<Turn extends PiGentleTurn> {
  /** The turn that first saw the subagent, whose workflow lists it. */
  readonly turn: Turn;
  readonly workflow: GentleWorkflowState<Turn>;
  startedAt: DateTime.Utc;
  readonly childThreadId: ThreadId;
  readonly childRootNodeId: NodeId;
  title: string;
  status: OrchestrationV2Subagent["status"] | null;
  completedAt: DateTime.Utc | null;
  version: number;
  progress: string;
  /** What was last emitted for each thread item, by item number. */
  readonly items: Map<number, string>;
  resultShown: boolean;
}

/**
 * One turn's subagents as an ODD workflow: a coordinator subagent whose thread opens with the
 * turn's request and whose `workflow` lists the members by phase, the shape Claude's workflows
 * take. The members keep their own subagent records and threads.
 */
interface GentleWorkflowState<Turn extends PiGentleTurn> {
  readonly turn: Turn;
  readonly nativeId: string;
  readonly id: NodeId;
  readonly childThreadId: ThreadId;
  readonly childRootNodeId: NodeId;
  /** The earliest start of its members. */
  startedAt: DateTime.Utc;
  /** The feature or request it carries out. */
  name: string;
  /** In the order they started, with the latest snapshot of each. */
  readonly members: Map<
    string,
    { task: GentleTask; readonly phase: OddPhase | null; readonly entry: GentleTaskState<Turn> }
  >;
  /** The workflow's own thread, which holds its members' records and threads. */
  thread: OrchestrationV2AppThread | null;
  status: OrchestrationV2Subagent["status"] | null;
  completedAt: DateTime.Utc | null;
  /** What was last emitted for the coordinator, to skip unchanged redraws. */
  emitted: string;
}

/**
 * gentle-pi's part of the Pi adapter: its `gentle-agents` widget subagents become native
 * subagents with read-only child threads. Background ones can finish after their turn, when
 * gentle-pi wakes the parent itself; the continuation run is named after that subagent.
 * Called from @t3tools/provider-pi (see its gentleHooks.ts) to keep the fork's change there small.
 */
export function makePiGentle<Turn extends PiGentleTurn, State extends PiGentleThreadState<Turn>>(
  deps: PiGentleDeps<Turn, State>,
): PiGentle<Turn> {
  const { driver, idAllocator, emit } = deps;
  const ref = (nativeId: string): OrchestrationV2ProviderRef => ({
    driver,
    nativeId,
    strength: "strong",
  });

  const tasks = new Map<string, GentleTaskState<Turn>>();
  /** Each turn's workflow, by provider turn id. */
  const workflows = new Map<string, GentleWorkflowState<Turn>>();
  /** The phases the orchestrator went through in each turn, oldest first, by provider turn id. */
  const phaseSpans = new Map<string, Array<PhaseSpan>>();
  const currentPhase = (turn: Turn) => {
    const last = phaseSpans.get(turn.providerTurn.id)?.at(-1);
    return last === undefined || last.completedAt !== null ? null : last.phase;
  };
  /** Unfinished subagents in the latest snapshot with their titles, and the background ones. */
  let live = new Map<string, string>();
  let liveBackground = new Set<string>();
  let lastTurn: Turn | null = null;
  /** A background subagent that finished with no turn running, so gentle-pi is about to wake Pi. */
  let finishedBackground: string | null = null;
  /** gentle-pi's running `bash_background` jobs, and one that finished with no turn running. */
  let liveJobs: ReadonlyArray<GentleJob> = [];
  let finishedJob: GentleJob | null = null;
  const planIds = new Map<string, PlanId>();
  let latestPlan: OrchestrationV2PlanArtifact | null = null;

  const itemFields = (
    turn: Turn,
    nativeItemId: string,
    startedAt: DateTime.Utc,
    updatedAt: DateTime.Utc,
  ) => ({
    id: idAllocator.derive.turnItemFromProviderItem({ driver, nativeItemId }),
    threadId: turn.turnInput.threadId,
    runId: turn.turnInput.runId,
    nodeId: idAllocator.derive.nodeFromProviderItem({ driver, nativeItemId }),
    providerThreadId: turn.turnInput.providerThread.id,
    providerTurnId: turn.providerTurn.id,
    nativeItemRef: ref(nativeItemId),
    parentItemId: null,
    ordinal: deps.itemOrdinal(turn, nativeItemId),
    startedAt,
    updatedAt,
  });

  const emitNode = (node: OrchestrationV2ExecutionNode) =>
    emit({ type: "node.updated", driver, node });

  // ── subagents ──────────────────────────────────────────

  const emitChildItem = Effect.fnUntraced(function* (
    entry: GentleTaskState<Turn>,
    nativeTaskId: string,
    number: number,
    item: GentleThreadItem,
    now: DateTime.Utc,
  ) {
    const nativeItemId = `${nativeTaskId}:item:${number}`;
    const turnItemId = idAllocator.derive.turnItemFromProviderItem({ driver, nativeItemId });
    const ordinal = CHILD_FIRST_ITEM_ORDINAL + number;
    if (item.kind === "text") {
      const artifacts = makeSubagentConversationArtifacts({
        messageId: idAllocator.derive.messageFromProviderItem({ driver, nativeItemId }),
        turnItemId,
        threadId: entry.childThreadId,
        rootNodeId: entry.childRootNodeId,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: ref(nativeItemId),
        role: "assistant",
        text: item.text,
        ordinal,
        now,
      });
      yield* emit({ type: "message.updated", driver, message: artifacts.message });
      yield* emit({ type: "turn_item.updated", driver, turnItem: artifacts.turnItem });
      return;
    }
    const base = {
      id: turnItemId,
      threadId: entry.childThreadId,
      runId: null,
      nodeId: entry.childRootNodeId,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: ref(nativeItemId),
      parentItemId: null,
      ordinal,
      startedAt: now,
      updatedAt: now,
    };
    if (item.kind === "tool") {
      const running = item.running === true;
      yield* emit({
        type: "turn_item.updated",
        driver,
        turnItem: {
          ...base,
          status: running ? "running" : item.isError === true ? "failed" : "completed",
          title: item.name,
          completedAt: running ? null : now,
          type: "dynamic_tool",
          toolName: item.name.trim().length > 0 ? item.name : null,
          input: toolInput(item.args),
          ...(item.output.length > 0 ? { output: item.output } : {}),
        },
      });
      return;
    }
    const finished = { ...base, status: "completed" as const, title: null, completedAt: now };
    yield* emit({
      type: "turn_item.updated",
      driver,
      turnItem:
        item.kind === "thinking"
          ? { ...finished, type: "reasoning", text: item.text, streaming: false }
          : { ...finished, type: "system_notice", message: item.text },
    });
  });

  const workflowFor = (turn: Turn, now: DateTime.Utc): GentleWorkflowState<Turn> => {
    const existing = workflows.get(turn.providerTurn.id);
    if (existing !== undefined) return existing;
    const nativeId = `gentle-workflow:${turn.providerTurn.id}`;
    const workflow: GentleWorkflowState<Turn> = {
      turn,
      nativeId,
      id: idAllocator.derive.nodeFromProviderItem({ driver, nativeItemId: nativeId }),
      childThreadId: idAllocator.derive.threadFromProviderThread({
        driver,
        nativeThreadId: `${turn.turnInput.providerThread.id}:${nativeId}`,
      }),
      childRootNodeId: idAllocator.derive.nodeFromProviderItem({
        driver,
        nativeItemId: `${nativeId}:thread-root`,
      }),
      startedAt: now,
      name: gentleWorkflowName([]),
      members: new Map(),
      thread: null,
      status: null,
      completedAt: null,
      emitted: "",
    };
    workflows.set(turn.providerTurn.id, workflow);
    return workflow;
  };

  const emitWorkflow = Effect.fnUntraced(function* (
    workflow: GentleWorkflowState<Turn>,
    now: DateTime.Utc,
  ) {
    const members = [...workflow.members.values()];
    const spans = phaseSpans.get(workflow.turn.providerTurn.id) ?? [];
    const statuses = members.map(({ task }) => task.status);
    const status: OrchestrationV2Subagent["status"] =
      members.some(({ task }) => !task.terminal) || spans.some((span) => span.completedAt === null)
        ? "running"
        : statuses.includes("failed")
          ? "failed"
          : statuses.some((value) => value === "interrupted" || value === "cancelled")
            ? "interrupted"
            : "completed";
    const phaseOf = (phase: OddPhase) => ({
      phaseIndex: ODD_PHASES.indexOf(phase),
      phaseTitle: phaseTitle(phase),
    });
    const phases = ODD_PHASES.flatMap((phase, index) => {
      const own = spans.filter((span) => span.phase === phase);
      if (own.length === 0 && !members.some((member) => member.phase === phase)) return [];
      return [
        {
          index,
          title: phaseTitle(phase),
          ...(own.length === 0
            ? {}
            : {
                spans: own.map((span) => ({
                  startedAt: DateTime.toEpochMillis(span.startedAt),
                  ...(span.completedAt === null
                    ? {}
                    : { completedAt: DateTime.toEpochMillis(span.completedAt) }),
                })),
              }),
        },
      ];
    });
    const agents = members.map(({ task, phase, entry }, index) => ({
      index,
      label: task.title.trim() || "Pi subagent",
      childThreadId: entry.childThreadId,
      state: workflowAgentState(task.status),
      ...(phase === null ? {} : phaseOf(phase)),
      ...(task.model === null ? {} : { model: task.model }),
      startedAt: DateTime.toEpochMillis(entry.startedAt),
      ...(entry.completedAt === null
        ? {}
        : { completedAt: DateTime.toEpochMillis(entry.completedAt) }),
      prompt: task.prompt,
      ...(task.result === null ? {} : { result: task.result }),
    }));
    const parent = workflow.turn.turnInput;
    const name = gentleWorkflowName(members.map(({ task }) => task.prompt));
    const encoded = fingerprint({ name, status, phases, agents });
    const spanMillis = spans.flatMap((span) => [
      DateTime.toEpochMillis(span.startedAt),
      ...(span.completedAt === null ? [] : [DateTime.toEpochMillis(span.completedAt)]),
    ]);
    if (encoded === workflow.emitted) return;
    workflow.emitted = encoded;

    // The members carry the times, which gentle-pi keeps across a restart of T3.
    const startedAt = fromEpochMillis(
      Math.min(
        ...members.map(({ entry }) => DateTime.toEpochMillis(entry.startedAt)),
        ...spanMillis,
      ),
    );
    const completedAt =
      status === "running"
        ? null
        : fromEpochMillis(
            Math.max(
              ...members.map(({ entry }) =>
                DateTime.toEpochMillis(entry.completedAt ?? workflow.completedAt ?? now),
              ),
              ...spanMillis,
            ),
          );
    const { turn, nativeId, id, childThreadId, childRootNodeId } = workflow;
    const request = parent.message.text.trim() || name;
    const isNew = workflow.status === null;
    const timesChanged =
      toMillis(workflow.startedAt) !== toMillis(startedAt) ||
      toMillis(workflow.completedAt) !== toMillis(completedAt);
    const lifecycleChanged = workflow.status !== status || timesChanged;
    const renamed = workflow.name !== name;
    workflow.status = status;
    workflow.name = name;
    workflow.startedAt = startedAt;
    workflow.completedAt = completedAt;

    if (isNew) {
      workflow.thread = makeSubagentChildThread({
        parentThread: parent.appThread,
        childThreadId,
        parentNodeId: id,
        activeProviderThreadId: null,
        providerInstanceId: deps.instanceId,
        modelSelection: parent.modelSelection,
        title: subagentThreadTitle({
          parentTitle: parent.appThread.title,
          prompt: request,
          title: name,
          ordinal: workflows.size,
        }),
        now,
        createdBy: "agent",
        creationSource: "provider",
      });
      yield* emit({ type: "app_thread.created", driver, appThread: workflow.thread });
    } else if (renamed && workflow.thread !== null) {
      // A later member can be the first to name the feature; the thread title follows.
      workflow.thread = { ...workflow.thread, title: name };
      yield* emit({ type: "app_thread.created", driver, appThread: workflow.thread });
    }
    if (isNew) {
      // The request opens the workflow's thread, where Claude's workflows show their script.
      const openingItemId = `${nativeId}:request`;
      const opening = makeSubagentConversationArtifacts({
        senderThreadId: parent.threadId,
        messageId: idAllocator.derive.messageFromProviderItem({
          driver,
          nativeItemId: openingItemId,
        }),
        turnItemId: idAllocator.derive.turnItemFromProviderItem({
          driver,
          nativeItemId: openingItemId,
        }),
        threadId: childThreadId,
        rootNodeId: childRootNodeId,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: ref(openingItemId),
        role: "user",
        text: request,
        workflowScript: true,
        ordinal: CHILD_PROMPT_ORDINAL,
        now,
      });
      yield* emit({ type: "message.updated", driver, message: opening.message });
      yield* emit({ type: "turn_item.updated", driver, turnItem: opening.turnItem });
    }

    if (lifecycleChanged) {
      const nodeFields = {
        status,
        countsForRun: false,
        runtimeRequestId: null,
        checkpointScopeId: null,
        startedAt,
        completedAt,
      };
      yield* emitNode({
        ...nodeFields,
        id,
        threadId: parent.threadId,
        runId: parent.runId,
        parentNodeId: parent.rootNodeId,
        rootNodeId: parent.rootNodeId,
        kind: "subagent",
        providerThreadId: parent.providerThread.id,
        providerTurnId: turn.providerTurn.id,
        nativeItemRef: ref(nativeId),
      });
      yield* emitNode({
        ...nodeFields,
        id: childRootNodeId,
        threadId: childThreadId,
        runId: null,
        parentNodeId: null,
        rootNodeId: childRootNodeId,
        kind: "root_turn",
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: ref(nativeId),
      });
    }

    const progress =
      status === "running"
        ? {
            progress: `${members.filter(({ task }) => task.terminal).length}/${members.length} agents done`,
          }
        : {};
    yield* emit({
      type: "subagent.updated",
      driver,
      subagent: {
        id,
        threadId: parent.threadId,
        runId: parent.runId,
        parentNodeId: parent.rootNodeId,
        origin: "provider_native",
        createdBy: "agent",
        driver,
        providerInstanceId: deps.instanceId,
        providerThreadId: parent.providerThread.id,
        childThreadId,
        nativeTaskRef: ref(nativeId),
        prompt: request,
        title: name,
        model: null,
        status,
        ...progress,
        result: null,
        workflow: { name, phases, agents },
        startedAt,
        completedAt,
        updatedAt: now,
      },
    });
    yield* emit({
      type: "turn_item.updated",
      driver,
      turnItem: {
        ...itemFields(turn, nativeId, startedAt, now),
        status,
        title: name,
        completedAt,
        type: "subagent",
        subagentId: id,
        origin: "provider_native",
        driver,
        providerInstanceId: deps.instanceId,
        childThreadId,
        prompt: request,
        ...progress,
        result: null,
      },
    });
  });

  /** Moves the turn's orchestrator into `phase`, or out of every phase when null. */
  const enterPhase = Effect.fnUntraced(function* (turn: Turn, phase: OddPhase | null) {
    if (currentPhase(turn) === phase) return;
    const now = yield* DateTime.now;
    const spans = phaseSpans.get(turn.providerTurn.id) ?? [];
    const open = spans.at(-1);
    if (open !== undefined && open.completedAt === null) open.completedAt = now;
    if (phase !== null) spans.push({ phase, startedAt: now, completedAt: null });
    phaseSpans.set(turn.providerTurn.id, spans);
    const workflow = workflows.get(turn.providerTurn.id);
    if (workflow !== undefined) yield* emitWorkflow(workflow, now);
  });

  // gentle-pi's own times win, since T3 may only see a task after it ran; without them the
  // first sighting stands in.
  const updateTimes = (entry: GentleTaskState<Turn>, task: GentleTask, now: DateTime.Utc) => {
    if (task.startedAt !== null) entry.startedAt = fromEpochMillis(task.startedAt);
    entry.completedAt = !task.terminal
      ? null
      : task.endedAt === null
        ? (entry.completedAt ?? now)
        : fromEpochMillis(task.endedAt);
  };

  const emitTask = Effect.fnUntraced(function* (task: GentleTask, now: DateTime.Utc) {
    const state = deps.threadState();
    if (state === null) return;
    const nativeTaskId = `gentle:${task.id}`;
    const subagentId = idAllocator.derive.nodeFromProviderItem({
      driver,
      nativeItemId: nativeTaskId,
    });
    let entry = tasks.get(task.id);
    const isNew = entry === undefined;
    if (entry === undefined) {
      const turn = state.activeTurn ?? lastTurn;
      if (turn === null) return;
      // After a T3 restart gentle-pi still lists earlier turns' subagents, which those turns recorded.
      const turnStartedAt = turn.providerTurn.startedAt;
      if (
        task.terminal &&
        task.endedAt !== null &&
        turnStartedAt !== null &&
        task.endedAt < DateTime.toEpochMillis(turnStartedAt)
      ) {
        return;
      }
      const workflow = workflowFor(turn, now);
      entry = {
        workflow,
        turn,
        startedAt: now,
        childThreadId: idAllocator.derive.threadFromProviderThread({
          driver,
          nativeThreadId: `${turn.turnInput.providerThread.id}:${nativeTaskId}`,
        }),
        childRootNodeId: idAllocator.derive.nodeFromProviderItem({
          driver,
          nativeItemId: `${nativeTaskId}:thread-root`,
        }),
        title: task.title,
        status: null,
        completedAt: null,
        version: -1,
        progress: "",
        items: new Map(),
        resultShown: false,
      };
      // The workflow reads the member's times, so they are set before it is first drawn.
      updateTimes(entry, task, now);
      tasks.set(task.id, entry);
      workflow.members.set(task.id, {
        task,
        phase: AGENT_PHASES.get(task.agent ?? "") ?? currentPhase(turn),
        entry,
      });
      // The workflow's thread comes first: the member's record and thread belong to it.
      yield* emitWorkflow(workflow, now);
    } else if (
      entry.status === task.status &&
      entry.version === task.version &&
      entry.progress === task.progress
    ) {
      return;
    }
    const { turn, workflow } = entry;
    const workflowThread = workflow.thread;
    if (workflowThread === null) return;
    const lifecycleChanged = entry.status !== task.status;
    entry.title = task.title;
    entry.status = task.status;
    entry.version = task.version;
    entry.progress = task.progress;
    updateTimes(entry, task, now);
    const { startedAt, completedAt, childThreadId, childRootNodeId } = entry;

    if (isNew) {
      const parent = turn.turnInput;
      yield* emit({
        type: "app_thread.created",
        driver,
        appThread: makeSubagentChildThread({
          parentThread: workflowThread,
          childThreadId,
          parentNodeId: subagentId,
          activeProviderThreadId: null,
          providerInstanceId: deps.instanceId,
          modelSelection:
            task.model === null
              ? parent.modelSelection
              : { instanceId: deps.instanceId, model: task.model },
          title: subagentThreadTitle({
            parentTitle: parent.appThread.title,
            prompt: task.prompt,
            title: task.title,
            ordinal: tasks.size,
          }),
          ...(task.agent === null ? {} : { agentName: task.agent }),
          now,
          createdBy: "agent",
          creationSource: "provider",
        }),
      });
      const promptItemId = `${nativeTaskId}:prompt`;
      const prompt = makeSubagentConversationArtifacts({
        senderThreadId: parent.threadId,
        messageId: idAllocator.derive.messageFromProviderItem({
          driver,
          nativeItemId: promptItemId,
        }),
        turnItemId: idAllocator.derive.turnItemFromProviderItem({
          driver,
          nativeItemId: promptItemId,
        }),
        threadId: childThreadId,
        rootNodeId: childRootNodeId,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: ref(promptItemId),
        role: "user",
        text: task.prompt,
        ordinal: CHILD_PROMPT_ORDINAL,
        now,
      });
      yield* emit({ type: "message.updated", driver, message: prompt.message });
      yield* emit({ type: "turn_item.updated", driver, turnItem: prompt.turnItem });
    }

    if (lifecycleChanged) {
      const nodeFields = {
        status: task.status,
        countsForRun: false,
        runtimeRequestId: null,
        checkpointScopeId: null,
        startedAt,
        completedAt,
      };
      yield* emitNode({
        ...nodeFields,
        id: subagentId,
        threadId: workflow.childThreadId,
        runId: null,
        parentNodeId: workflow.childRootNodeId,
        rootNodeId: workflow.childRootNodeId,
        kind: "subagent",
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: ref(nativeTaskId),
      });
      yield* emitNode({
        ...nodeFields,
        id: childRootNodeId,
        threadId: childThreadId,
        runId: null,
        parentNodeId: null,
        rootNodeId: childRootNodeId,
        kind: "root_turn",
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: ref(nativeTaskId),
      });
    }

    const progress = task.terminal ? {} : { progress: task.progress };
    yield* emit({
      type: "subagent.updated",
      driver,
      subagent: {
        id: subagentId,
        threadId: workflow.childThreadId,
        runId: null,
        parentNodeId: workflow.childRootNodeId,
        origin: "provider_native",
        createdBy: "agent",
        driver,
        providerInstanceId: deps.instanceId,
        providerThreadId: null,
        childThreadId,
        nativeTaskRef: ref(nativeTaskId),
        prompt: task.prompt,
        title: task.title,
        ...(task.agent === null ? {} : { agentName: task.agent }),
        model: task.model,
        status: task.status,
        ...progress,
        result: task.result,
        startedAt,
        completedAt,
        updatedAt: now,
      },
    });
    const member = workflow.members.get(task.id);
    if (member !== undefined) member.task = task;

    for (const { number, item } of task.items) {
      const encoded = fingerprint(item);
      if (entry.items.get(number) === encoded) continue;
      entry.items.set(number, encoded);
      yield* emitChildItem(entry, nativeTaskId, number, item, now);
    }
    // A finished subagent's answer is its last reply, already in its thread. A failure's
    // reason, or a result from a gentle-pi that sends no thread items, is added once.
    const resultMissing = task.status !== "completed" || task.items.length === 0;
    if (task.terminal && task.result !== null && resultMissing && !entry.resultShown) {
      entry.resultShown = true;
      const resultItemId = `${nativeTaskId}:result`;
      const result = makeSubagentConversationArtifacts({
        messageId: idAllocator.derive.messageFromProviderItem({
          driver,
          nativeItemId: resultItemId,
        }),
        turnItemId: idAllocator.derive.turnItemFromProviderItem({
          driver,
          nativeItemId: resultItemId,
        }),
        threadId: childThreadId,
        rootNodeId: childRootNodeId,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: ref(resultItemId),
        role: "assistant",
        text: task.result,
        ordinal: CHILD_RESULT_ORDINAL,
        now,
      });
      yield* emit({ type: "message.updated", driver, message: result.message });
      yield* emit({ type: "turn_item.updated", driver, turnItem: result.turnItem });
    }
  });

  /**
   * The provider thread with its gentle-pi entries replaced by the subagents and jobs still running.
   * Unfinished subagents keep the thread working through this background roster, which also
   * covers redraws after the turn settles.
   */
  const withRoster = (providerThread: OrchestrationV2ProviderThread) => {
    const workflowAgents = new Map<string, number>();
    for (const id of live.keys()) {
      const workflow = tasks.get(id)?.workflow;
      if (workflow !== undefined) {
        workflowAgents.set(workflow.nativeId, (workflowAgents.get(workflow.nativeId) ?? 0) + 1);
      }
    }
    return {
      ...providerThread,
      pendingBackgroundTasks: [
        ...(providerThread.pendingBackgroundTasks ?? []).filter(
          (task) => !isGentleRosterTask(task.taskId),
        ),
        // A subagent's workflow is what the thread waits on, like Claude's: listed once under its
        // turn item's id, so the workflow item is not counted again beside its members, which
        // `agents` counts instead.
        ...new Map(
          [...live].map(([id, title]) => {
            const workflow = tasks.get(id)?.workflow;
            const entry =
              workflow === undefined
                ? { taskId: `gentle:${id}`, kind: "subagent" as const, description: title }
                : {
                    taskId: workflow.nativeId,
                    kind: "subagent" as const,
                    description: workflow.name,
                    childThreadId: workflow.childThreadId,
                    agents: workflowAgents.get(workflow.nativeId) ?? 1,
                  };
            return [entry.taskId, entry] as const;
          }),
        ).values(),
        ...liveJobs.map((job) => ({
          taskId: `gentle:job:${job.id}`,
          kind: job.kind,
          description: job.label,
        })),
      ],
    };
  };

  const agentsOf = (task: OrchestrationV2PendingBackgroundTask | undefined) =>
    task?.kind === "subagent" ? task.agents : undefined;

  const onActivity = Effect.fnUntraced(function* (widgetLines: ReadonlyArray<string> | undefined) {
    const state = deps.threadState();
    const activity = readGentleSnapshot(widgetLines);
    if (state === null || activity === null) return;
    const snapshot = activity.tasks;
    const now = yield* DateTime.now;
    const wasRunning = new Set(liveJobs.map((job) => job.id));
    liveJobs = activity.jobs.filter((job) => job.status === "running");
    if (state.activeTurn === null) {
      finishedJob =
        activity.jobs.find((job) => job.status !== "running" && wasRunning.has(job.id)) ??
        finishedJob;
    }
    const wasLive = liveBackground;
    const unfinished = snapshot.filter((task) => !task.terminal);
    live = new Map(unfinished.map((task) => [task.id, task.title]));
    liveBackground = new Set(unfinished.filter((task) => task.background).map((task) => task.id));
    for (const task of snapshot) {
      if (task.terminal && wasLive.has(task.id) && state.activeTurn === null) {
        finishedBackground = task.id;
      }
      yield* emitTask(task, now);
    }
    const touched = new Set(
      snapshot.flatMap((task) => {
        const workflow = tasks.get(task.id)?.workflow;
        return workflow === undefined ? [] : [workflow];
      }),
    );
    for (const workflow of touched) {
      yield* emitWorkflow(workflow, now);
    }
    const current = state.providerThread.pendingBackgroundTasks ?? [];
    const roster = withRoster(state.providerThread).pendingBackgroundTasks ?? [];
    if (
      roster.length !== current.length ||
      roster.some(
        (task, index) =>
          task.taskId !== current[index]?.taskId ||
          // A workflow takes its feature's name once a member reads the feature document.
          task.description !== current[index]?.description ||
          agentsOf(task) !== agentsOf(current[index]),
      )
    ) {
      yield* deps.updateProviderThread(state, { pendingBackgroundTasks: roster });
    }
  });

  // ── todo list ──────────────────────────────────────────

  // gentle-pi's todo tool returns the whole list each time; it is the turn's task list.
  const emitTodo = Effect.fnUntraced(function* (
    turn: Turn,
    steps: ReadonlyArray<OrchestrationV2PlanStep>,
  ) {
    const updatedAt = yield* DateTime.now;
    const nativeItemId = `gentle-todo:${turn.providerTurn.id}`;
    const planId =
      planIds.get(nativeItemId) ??
      (yield* idAllocator.allocate.plan({
        threadId: turn.turnInput.threadId,
        runId: turn.turnInput.runId,
        driver,
      }));
    planIds.set(nativeItemId, planId);
    const nodeId = idAllocator.derive.nodeFromProviderItem({ driver, nativeItemId });
    const plan: OrchestrationV2PlanArtifact = {
      id: planId,
      threadId: turn.turnInput.threadId,
      runId: turn.turnInput.runId,
      nodeId,
      kind: "todo_list",
      status: steps.every((step) => step.status === "completed") ? "completed" : "active",
      steps: [...steps],
    };
    const previous = latestPlan;
    if (previous !== null && previous.id !== plan.id && previous.status !== "completed") {
      yield* emit({ type: "plan.updated", driver, plan: { ...previous, status: "superseded" } });
    }
    latestPlan = plan;
    yield* emitNode({
      id: nodeId,
      threadId: turn.turnInput.threadId,
      runId: turn.turnInput.runId,
      parentNodeId: turn.turnInput.rootNodeId,
      rootNodeId: turn.turnInput.rootNodeId,
      kind: "todo_list",
      status: "completed",
      countsForRun: false,
      providerThreadId: turn.turnInput.providerThread.id,
      providerTurnId: turn.providerTurn.id,
      nativeItemRef: ref(nativeItemId),
      runtimeRequestId: null,
      checkpointScopeId: null,
      startedAt: updatedAt,
      completedAt: updatedAt,
    });
    yield* emit({ type: "plan.updated", driver, plan });
    yield* emit({
      type: "turn_item.updated",
      driver,
      turnItem: {
        ...itemFields(turn, nativeItemId, updatedAt, updatedAt),
        status: "completed",
        title: null,
        completedAt: updatedAt,
        type: "todo_list",
        planId,
        steps: [...steps],
      },
    });
  });

  return {
    /** Handles gentle-pi's activity widget and ODD phase; false for every other UI request. */
    onExtensionUiRequest: Effect.fnUntraced(function* (event: Record<string, unknown>) {
      if (event["method"] === "setStatus" && event["statusKey"] === GENTLE_ODD_PHASE_STATUS_KEY) {
        const turn = deps.threadState()?.activeTurn ?? null;
        const phase = event["statusText"];
        if (turn !== null) yield* enterPhase(turn, isOddPhase(phase) ? phase : null);
        return true;
      }
      if (event["method"] !== "setWidget" || event["widgetKey"] !== GENTLE_ACTIVITY_WIDGET_KEY) {
        return false;
      }
      const lines = event["widgetLines"];
      yield* onActivity(
        Array.isArray(lines)
          ? lines.filter((line): line is string => typeof line === "string")
          : undefined,
      );
      return true;
    }),

    onToolResult: (turn: Turn, toolName: string, details: unknown, completed: boolean) => {
      if (completed && toolName === "gentle_odd_phase") {
        // "clear" answers with no phase, which leaves the turn without one.
        const phase =
          typeof details === "object" && details !== null && "phase" in details
            ? details.phase
            : undefined;
        return enterPhase(turn, isOddPhase(phase) ? phase : null);
      }
      const steps = completed ? gentleTodoSteps(toolName, details) : undefined;
      return steps === undefined ? Effect.void : emitTodo(turn, steps);
    },

    /** Subagents that change after their turn settles stay on the last turn, whose phase ends. */
    onTurnFinalized: (turn: Turn) => {
      lastTurn = turn;
      return enterPhase(turn, null).pipe(
        Effect.map(() => {
          if (!workflows.has(turn.providerTurn.id)) phaseSpans.delete(turn.providerTurn.id);
        }),
      );
    },

    /** Pi's native session changed, so nothing seen so far belongs to it. */
    reset: () => {
      tasks.clear();
      workflows.clear();
      phaseSpans.clear();
      live = new Map();
      liveBackground = new Set();
      liveJobs = [];
      finishedJob = null;
      lastTurn = null;
      finishedBackground = null;
      planIds.clear();
      latestPlan = null;
    },

    /** Names the background subagent or job whose finish woke Pi, for the continuation run. */
    describeWake: () => {
      if (finishedBackground === null && finishedJob !== null) {
        const job = finishedJob;
        finishedJob = null;
        return {
          detail: JOB_WAKE_TEXT,
          notification: backgroundWorkNotification([
            {
              kind: job.kind,
              label: job.label,
              outcome: jobOutcome(job),
              ...(job.kind === "command" && job.exitCode != null ? { exitCode: job.exitCode } : {}),
            },
          ]),
        };
      }
      if (lastTurn === null) return null;
      // gentle-pi's activity can arrive just after the wake-up it caused, so a background
      // subagent still listed as running counts too.
      const backgroundId = finishedBackground ?? liveBackground.values().next().value;
      const background = backgroundId === undefined ? undefined : tasks.get(backgroundId);
      if (background === undefined) return null;
      finishedBackground = null;
      return {
        detail: WAKE_TEXT,
        notification: backgroundWorkNotification([
          {
            kind: "subagent",
            label: background.title,
            outcome:
              background.status === "failed"
                ? "failed"
                : background.status === "cancelled" || background.status === "interrupted"
                  ? "cancelled"
                  : background.status === "completed"
                    ? "completed"
                    : "unknown",
            childThreadId: background.childThreadId,
          },
        ]),
      };
    },

    /**
     * A turn starts from the provider thread as last saved, which can still list subagents that
     * finished while no run was listening.
     */
    withRoster,

    hasPendingBackgroundWork: Effect.sync(() => live.size > 0 || liveJobs.length > 0),

    hasPendingBackgroundWorkForThread: (providerThread: OrchestrationV2ProviderThread) =>
      Effect.sync(() =>
        (providerThread.pendingBackgroundTasks ?? []).some((task) =>
          isGentleRosterTask(task.taskId),
        ),
      ),
  };
}
