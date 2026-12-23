import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, describe, it } from "@effect/vitest";
import {
  MessageId,
  NodeId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2ProviderThread,
  OrchestrationV2Subagent,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import type { PiGentleTurn } from "@t3tools/provider-pi/server/gentleHooks";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import { makePiGentle } from "./PiGentle.ts";

const DRIVER = ProviderDriverKind.make("pi");
const INSTANCE_ID = ProviderInstanceId.make("pi");
const THREAD_ID = ThreadId.make("thread-gentle-test");
const RUN_ID = RunId.make("run:thread-gentle-test:1");
const PROVIDER_THREAD_ID = ProviderThreadId.make("provider-thread-gentle-test");

/** A restart of T3 long after the subagents ran, in epoch milliseconds. */
const NOW = 10_000_000;
const MINUTE = 60_000;

const widget = (...tasks: ReadonlyArray<Record<string, unknown>>) => ({
  type: "extension_ui_request",
  id: "widget",
  method: "setWidget",
  widgetKey: "gentle-agents",
  widgetLines: [
    JSON.stringify({
      schema: "gentle-agents.activity/v1",
      tasks: tasks.map((summary) => ({
        summary: {
          mode: "task",
          prompt: `Do: ${String(summary["label"])}`,
          lastStep: "Working",
          error: null,
          ...summary,
        },
        thread: { version: 0, total: 0, items: [] },
      })),
    }),
  ],
});

const harness = Effect.fnUntraced(function* (request: string) {
  yield* TestClock.setTime(NOW);
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const now = yield* DateTime.now;
  const events: Array<ProviderAdapter.ProviderAdapterEvent> = [];
  const appThread = {
    createdBy: "user",
    creationSource: "web",
    id: THREAD_ID,
    projectId: "project:fixture:pi" as OrchestrationV2AppThread["projectId"],
    title: "Pi test thread",
    providerInstanceId: INSTANCE_ID,
    modelSelection: { instanceId: INSTANCE_ID, model: "default" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: THREAD_ID },
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  } satisfies OrchestrationV2AppThread;
  const providerThread = {
    id: PROVIDER_THREAD_ID,
    driver: DRIVER,
    providerInstanceId: INSTANCE_ID,
    providerSessionId: ProviderSessionId.make("provider-session-gentle-test"),
    appThreadId: THREAD_ID,
    ownerNodeId: null,
    nativeThreadRef: null,
    nativeConversationHeadRef: null,
    status: "active",
    firstRunOrdinal: 1,
    lastRunOrdinal: 1,
    handoffIds: [],
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
  } satisfies OrchestrationV2ProviderThread;
  const turn = {
    turnInput: {
      appThread,
      threadId: THREAD_ID,
      runId: RUN_ID,
      runOrdinal: 1,
      providerTurnOrdinal: 1,
      attemptId: RunAttemptId.make("run-attempt:1"),
      rootNodeId: NodeId.make("node:root"),
      providerThread,
      message: {
        messageId: MessageId.make("message:1"),
        text: request,
        attachments: [],
        createdBy: "user",
        creationSource: "web",
      },
      modelSelection: appThread.modelSelection,
      runtimePolicy: { runtimeMode: "full-access", interactionMode: "default", cwd: null },
    },
    providerTurn: {
      id: ProviderTurnId.make("turn-1"),
      providerThreadId: PROVIDER_THREAD_ID,
      nodeId: NodeId.make("node:turn-1"),
      runAttemptId: null,
      nativeTurnRef: null,
      ordinal: 1,
      status: "running",
      startedAt: now,
      completedAt: null,
    },
  } satisfies PiGentleTurn;
  const gentle = makePiGentle({
    driver: DRIVER,
    instanceId: INSTANCE_ID,
    idAllocator,
    emit: (event) => Effect.sync(() => void events.push(event)),
    threadState: () => ({ providerThread, activeTurn: turn }),
    updateProviderThread: () => Effect.void,
    itemOrdinal: () => 1,
  });
  const show = (...tasks: ReadonlyArray<Record<string, unknown>>) =>
    gentle.onExtensionUiRequest(widget(...tasks));
  const subagents = () =>
    events.flatMap((event) => (event.type === "subagent.updated" ? [event.subagent] : []));
  const workflow = () => {
    const latest = subagents().findLast((subagent) => subagent.workflow !== undefined);
    if (latest === undefined) return assert.fail("no workflow was emitted");
    return latest;
  };
  const member = (title: string): OrchestrationV2Subagent => {
    const latest = subagents().findLast((subagent) => subagent.title === title);
    if (latest === undefined) return assert.fail(`no subagent titled ${title}`);
    return latest;
  };
  const phase = (statusText: string | undefined) =>
    gentle.onExtensionUiRequest({
      type: "extension_ui_request",
      id: "status",
      method: "setStatus",
      statusKey: "gentle-odd-phase",
      statusText,
    });
  const finalize = () => gentle.onTurnFinalized(turn);
  return { events, show, workflow, member, phase, finalize };
});

const millis = (value: DateTime.Utc | null | undefined) =>
  value == null ? null : DateTime.toEpochMillis(value);

describe("makePiGentle", () => {
  it.effect(
    "keeps gentle-pi's times and leaves out subagents that finished before the turn started",
    () =>
      Effect.gen(function* () {
        const { show, workflow, member, events } = yield* harness("Add dark mode");
        // gentle-pi's snapshot still lists an earlier turn's subagent after T3 restarts.
        const earlier = {
          id: "a",
          agent: "gentle-ai-explore",
          label: "Map themes",
          status: "completed",
          startedAt: NOW - 90 * MINUTE,
          endedAt: NOW - 80 * MINUTE,
        };
        const writer = {
          id: "b",
          agent: "gentle-ai-worker",
          label: "Write theme",
          startedAt: NOW - 70 * MINUTE,
        };
        yield* show(earlier, { ...writer, status: "running", endedAt: null });
        yield* TestClock.adjust(5 * MINUTE);
        yield* show(earlier, { ...writer, status: "completed", endedAt: NOW + 5 * MINUTE });
        assert.isFalse(
          events.some(
            (event) => event.type === "subagent.updated" && event.subagent.title === "Map themes",
          ),
        );
        assert.deepStrictEqual(
          [millis(member("Write theme").startedAt), millis(member("Write theme").completedAt)],
          [NOW - 70 * MINUTE, NOW + 5 * MINUTE],
        );
        const coordinator = workflow();
        assert.equal(coordinator.status, "completed");
        assert.deepStrictEqual(
          [millis(coordinator.startedAt), millis(coordinator.completedAt)],
          [NOW - 70 * MINUTE, NOW + 5 * MINUTE],
        );
        assert.deepStrictEqual(
          coordinator.workflow?.agents.map((agent) => [agent.startedAt, agent.completedAt]),
          [[NOW - 70 * MINUTE, NOW + 5 * MINUTE]],
        );
      }).pipe(Effect.provide(IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom)))),
  );

  it.effect("times a subagent from when T3 saw it when gentle-pi sends no times", () =>
    Effect.gen(function* () {
      const { show, workflow, member } = yield* harness("Add dark mode");
      yield* show({ id: "a", agent: "explorer", label: "Map themes", status: "completed" });
      assert.deepStrictEqual(
        [millis(member("Map themes").startedAt), millis(member("Map themes").completedAt)],
        [NOW, NOW],
      );
      assert.deepStrictEqual(
        [millis(workflow().startedAt), millis(workflow().completedAt)],
        [NOW, NOW],
      );
    }).pipe(Effect.provide(IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom)))),
  );

  it.effect("names the workflow after the feature its members' prompts reference", () =>
    Effect.gen(function* () {
      // A request opens with whatever the user typed first, so it never names the workflow.
      const { events, show, workflow } = yield* harness("Read `C:\\plans\\themes.md`\nthen build");
      yield* show({ id: "a", agent: "explorer", label: "Map themes", status: "running" });
      assert.equal(workflow().workflow?.name, "ODD workflow");
      yield* show(
        { id: "a", agent: "explorer", label: "Map themes", status: "running" },
        {
          id: "b",
          agent: "gentle-ai-worker",
          label: "Write theme",
          status: "running",
          prompt: "Spec: odd/tasks/boat-fork-runtime.md, T2, S3-S4",
        },
      );
      const coordinator = workflow();
      assert.equal(coordinator.workflow?.name, "Boat fork runtime");
      assert.equal(coordinator.title, "Boat fork runtime");
      assert.isTrue(
        events.some(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.type === "subagent" &&
            event.turnItem.subagentId === coordinator.id &&
            event.turnItem.title === "Boat fork runtime",
        ),
      );
      // The workflow's thread is retitled too, not only its record.
      const titles = events.flatMap((event) =>
        event.type === "app_thread.created" && event.appThread.id === coordinator.childThreadId
          ? [event.appThread.title]
          : [],
      );
      assert.deepStrictEqual(titles, ["ODD workflow", "Boat fork runtime"]);
    }).pipe(Effect.provide(IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom)))),
  );

  it.effect(
    "shows the orchestrator's own phases, including those it works in without members",
    () =>
      Effect.gen(function* () {
        const { show, workflow, phase, finalize } = yield* harness("Add dark mode");
        yield* phase("exploring");
        yield* show({
          id: "a",
          agent: "gentle-ai-explore",
          label: "Map themes",
          status: "running",
        });
        yield* TestClock.adjust(MINUTE);
        yield* phase("planning");
        // An agent with no phase of its own joins the orchestrator's current one.
        yield* show(
          { id: "a", agent: "gentle-ai-explore", label: "Map themes", status: "completed" },
          { id: "b", agent: "review-risk", label: "Review plan", status: "running" },
        );
        yield* TestClock.adjust(MINUTE);
        yield* phase("checking");
        yield* show(
          { id: "a", agent: "gentle-ai-explore", label: "Map themes", status: "completed" },
          { id: "b", agent: "review-risk", label: "Review plan", status: "completed" },
        );
        // A failed check sends the orchestrator back to implementing, then to checking again.
        yield* TestClock.adjust(MINUTE);
        yield* phase("implementing");
        yield* TestClock.adjust(MINUTE);
        yield* phase("checking");
        const checking = workflow();
        const span = (from: number, to?: number) => ({
          startedAt: NOW + from * MINUTE,
          ...(to === undefined ? {} : { completedAt: NOW + to * MINUTE }),
        });
        assert.deepStrictEqual(checking.workflow?.phases, [
          { index: 1, title: "Exploring", spans: [span(0, 1)] },
          { index: 4, title: "Planning", spans: [span(1, 2)] },
          { index: 5, title: "Implementing", spans: [span(3, 4)] },
          { index: 6, title: "Checking", spans: [span(2, 3), span(4)] },
        ]);
        assert.deepStrictEqual(
          checking.workflow?.agents.map((agent) => [agent.label, agent.phaseTitle]),
          [
            ["Map themes", "Exploring"],
            ["Review plan", "Planning"],
          ],
        );
        // Every member finished, but the orchestrator is still checking.
        assert.equal(checking.status, "running");

        yield* TestClock.adjust(MINUTE);
        yield* finalize();
        const finished = workflow();
        assert.equal(finished.status, "completed");
        assert.deepStrictEqual(finished.workflow?.phases.at(-1), {
          index: 6,
          title: "Checking",
          spans: [span(2, 3), span(4, 5)],
        });
        assert.deepStrictEqual(
          [millis(finished.startedAt), millis(finished.completedAt)],
          [NOW, NOW + 5 * MINUTE],
        );
      }).pipe(Effect.provide(IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom)))),
  );

  it.effect("still groups members by their agent's phase", () =>
    Effect.gen(function* () {
      const { show, workflow } = yield* harness("Add dark mode");
      yield* show(
        { id: "a", agent: "gentle-ai-explore", label: "Map themes", status: "running" },
        { id: "b", agent: "gentle-ai-worker", label: "Write theme", status: "running" },
        { id: "c", agent: "gentle-ai-verify", label: "Check theme", status: "queued" },
      );
      const coordinator = workflow();
      assert.deepStrictEqual(coordinator.workflow?.phases, [
        { index: 1, title: "Exploring" },
        { index: 5, title: "Implementing" },
        { index: 6, title: "Checking" },
      ]);
      assert.deepStrictEqual(
        coordinator.workflow?.agents.map((agent) => [agent.label, agent.state, agent.phaseTitle]),
        [
          ["Map themes", "running", "Exploring"],
          ["Write theme", "running", "Implementing"],
          ["Check theme", "queued", "Checking"],
        ],
      );
      assert.equal(coordinator.status, "running");
      assert.equal(coordinator.progress, "0/3 agents done");
    }).pipe(Effect.provide(IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom)))),
  );
});
