import {
  GentleDesktopError,
  ProviderDriverKind,
  ThreadId,
  type GentleDesktopJob,
  type GentleDesktopResult,
  type GentleDesktopSubagent,
  type GentleDesktopSubagentThread,
} from "@t3tools/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  applyGentleSubagentThread,
  canStopGentleAgent,
  deriveGentleSubagentBarTarget,
  deriveGentleJobRow,
  deriveGentleSubagentControls,
  describeGentleBackgroundSubagents,
  gentleDesktopErrorMessage,
  gentleJobIdOfTask,
  startGentlePoll,
  type GentleCallSettled,
  type GentleSubagentProjection,
} from "./gentleDesktopAgents.ts";

const rootThreadId = ThreadId.make("root");

type Projection = GentleSubagentProjection;

const projection = (
  nativeId: string | null,
  overrides: { readonly driver?: string; readonly creationSource?: "provider" | "web" } = {},
): Projection => ({
  thread: {
    creationSource: overrides.creationSource ?? "provider",
    lineage: { relationshipToParent: "subagent", rootThreadId },
  },
  nodes: [
    {
      kind: "root_turn",
      runId: null,
      status: "running",
      nativeItemRef: {
        driver: ProviderDriverKind.make(overrides.driver ?? "pi"),
        nativeId,
        strength: "strong",
      },
    },
  ],
});

describe("deriveGentleSubagentBarTarget", () => {
  it("reads Gentle's agent id from a Pi subagent thread", () => {
    expect(deriveGentleSubagentBarTarget(projection("gentle:m3a1-worker"))).toEqual({
      rootThreadId,
      agentId: "m3a1-worker",
      projectedActive: true,
    });
  });

  it("has no agent on the thread that groups a turn's subagents", () => {
    expect(deriveGentleSubagentBarTarget(projection("gentle-workflow:turn-1"))).toEqual({
      rootThreadId,
      agentId: null,
      projectedActive: true,
    });
  });

  it("leaves reviewers, jobs, other providers and user threads alone", () => {
    expect(deriveGentleSubagentBarTarget(projection("gentle-review:r1"))).toBeNull();
    expect(deriveGentleSubagentBarTarget(projection("gentle:job:j1"))).toBeNull();
    expect(deriveGentleSubagentBarTarget(projection("gentle:"))).toBeNull();
    expect(deriveGentleSubagentBarTarget(projection("gentle:x", { driver: "codex" }))).toBeNull();
    expect(
      deriveGentleSubagentBarTarget(projection("gentle:x", { creationSource: "web" })),
    ).toBeNull();
    expect(deriveGentleSubagentBarTarget(projection(null))).toBeNull();
  });
});

const thread = (
  version: number,
  items: GentleDesktopSubagentThread["items"],
): GentleDesktopSubagentThread => ({ id: "a1", version, items, dropped: 0, truncated: false });

describe("applyGentleSubagentThread", () => {
  const held = thread(3, [{ kind: "text", text: "Mapping." }]);

  it("keeps the view when Gentle says nothing changed", () => {
    expect(applyGentleSubagentThread(held, thread(3, []))).toBe(held);
  });

  it("replaces the view with the whole window otherwise", () => {
    const next = thread(4, [{ kind: "text", text: "Mapping the repository." }]);
    expect(applyGentleSubagentThread(held, next)).toBe(next);
    expect(applyGentleSubagentThread(null, thread(0, []))).toEqual(thread(0, []));
  });
});

describe("canStopGentleAgent", () => {
  const agent = (status: GentleDesktopSubagent["status"]) => ({ status });
  it("stops queued and running agents only", () => {
    expect(canStopGentleAgent(agent("queued"))).toBe(true);
    expect(canStopGentleAgent(agent("running"))).toBe(true);
    expect(canStopGentleAgent(agent("waiting"))).toBe(false);
    expect(canStopGentleAgent(agent("cancelled"))).toBe(false);
  });
});

describe("deriveGentleSubagentControls", () => {
  const target = { rootThreadId, agentId: "a1", projectedActive: true };
  const session = (
    methods: ReadonlyArray<string>,
    agents: ReadonlyArray<GentleDesktopSubagent>,
  ) => ({
    available: true,
    capabilities: { methods, events: [] },
    agents,
  });
  const agent = (status: GentleDesktopSubagent["status"]): GentleDesktopSubagent => ({
    id: "a1",
    agent: "worker",
    status,
    lastStep: status,
  });
  const all = ["get_subagent_thread", "cancel_subagent", "get_job_output", "cancel_job"];

  it("offers Stop for a running agent and shows it stopping until Gentle says it ended", () => {
    const state = session(all, [agent("running")]);
    expect(deriveGentleSubagentControls({ state, target, stop: "idle" })).toMatchObject({
      stoppable: true,
      stopping: false,
      canReadTranscript: true,
    });
    expect(deriveGentleSubagentControls({ state, target, stop: "stopping" })).toMatchObject({
      stoppable: true,
      stopping: true,
    });
    expect(
      deriveGentleSubagentControls({
        state: session(all, [agent("cancelled")]),
        target,
        stop: "stopping",
      }),
    ).toMatchObject({ live: false, stoppable: false, stopping: false });
  });

  it("hides what the session's Gentle cannot do and what the thread is not", () => {
    expect(
      deriveGentleSubagentControls({
        state: session([], [agent("running")]),
        target,
        stop: "idle",
      }),
    ).toMatchObject({ stoppable: false, canReadTranscript: false, canReadJobs: false });
    expect(
      deriveGentleSubagentControls({
        state: session(all, []),
        target: { ...target, agentId: null },
        stop: "idle",
      }),
    ).toMatchObject({ stoppable: false, canReadTranscript: false });
  });

  it("falls back to the thread's own status before Gentle lists the agent", () => {
    expect(
      deriveGentleSubagentControls({ state: session(all, []), target, stop: "idle" }).stoppable,
    ).toBe(true);
    expect(
      deriveGentleSubagentControls({
        state: session(all, []),
        target: { ...target, projectedActive: false },
        stop: "idle",
      }).stoppable,
    ).toBe(false);
  });
});

describe("gentleJobIdOfTask", () => {
  it("reads Gentle's job id from a background task of the parent thread", () => {
    expect(gentleJobIdOfTask("gentle:job:j1")).toBe("j1");
  });

  it("leaves subagents, workflows, other tasks and an empty id alone", () => {
    expect(gentleJobIdOfTask("gentle:m3a1-worker")).toBeNull();
    expect(gentleJobIdOfTask("gentle-workflow:turn-1")).toBeNull();
    expect(gentleJobIdOfTask("toolu_01")).toBeNull();
    expect(gentleJobIdOfTask("gentle:job:")).toBeNull();
  });
});

describe("deriveGentleJobRow", () => {
  const job = (status: GentleDesktopJob["status"]): GentleDesktopJob => ({
    id: "j1",
    label: "pnpm dev",
    status,
    startedAt: 1,
  });
  const session = (methods: ReadonlyArray<string>, jobs: ReadonlyArray<GentleDesktopJob>) => ({
    available: true,
    capabilities: { methods, events: [] },
    jobs,
  });
  const taskId = "gentle:job:j1";

  it("offers Output and Stop for a running job", () => {
    expect(
      deriveGentleJobRow({
        state: session(["get_job_output", "cancel_job"], [job("running")]),
        taskId,
        stop: false,
      }),
    ).toEqual({ jobId: "j1", canReadOutput: true, stoppable: true, stopping: false });
  });

  it("shows the job stopping until Gentle reports it ended", () => {
    const methods = ["get_job_output", "cancel_job"];
    expect(
      deriveGentleJobRow({ state: session(methods, [job("running")]), taskId, stop: true })
        ?.stopping,
    ).toBe(true);
    expect(
      deriveGentleJobRow({ state: session(methods, [job("stopped")]), taskId, stop: true }),
    ).toEqual({ jobId: "j1", canReadOutput: true, stoppable: false, stopping: false });
  });

  it("offers only what the session's Gentle Shell can do", () => {
    expect(
      deriveGentleJobRow({ state: session(["cancel_job"], [job("running")]), taskId, stop: false }),
    ).toEqual({ jobId: "j1", canReadOutput: false, stoppable: true, stopping: false });
    expect(
      deriveGentleJobRow({ state: session([], [job("running")]), taskId, stop: false }),
    ).toBeNull();
  });

  it("has nothing for other tasks or a job the session does not list", () => {
    const state = session(["get_job_output", "cancel_job"], [job("running")]);
    expect(deriveGentleJobRow({ state, taskId: "toolu_01", stop: false })).toBeNull();
    expect(deriveGentleJobRow({ state, taskId: "gentle:job:other", stop: false })).toBeNull();
  });
});

describe("gentleDesktopErrorMessage", () => {
  it("explains Gentle's busy and unavailable codes in plain words", () => {
    expect(
      gentleDesktopErrorMessage(
        new GentleDesktopError({ code: "background_subagents_busy", message: "busy" }),
      ),
    ).toBe("Another change to background subagents is in progress. Try again in a moment.");
    expect(
      gentleDesktopErrorMessage(
        new GentleDesktopError({ code: "background_subagents_unavailable", message: "x" }),
      ),
    ).toBe("Gentle cannot read or change the background subagents setting in this session.");
  });

  it("falls back to Gentle's own message for other codes", () => {
    expect(
      gentleDesktopErrorMessage(
        new GentleDesktopError({ code: "weird", message: "Gentle says no" }),
      ),
    ).toBe("Gentle says no");
    expect(gentleDesktopErrorMessage("boom")).toBe("Something went wrong. Try again.");
  });
});

describe("describeGentleBackgroundSubagents", () => {
  const state = {
    effective: "off",
    source: "project",
    malformed: false,
    projectFile: "present",
    globalFile: "absent",
    capability: "ready",
  } as const;

  it("names the setting and the policy a switch asks for", () => {
    expect(describeGentleBackgroundSubagents(state)).toEqual({
      status: "Off",
      source: "this project's setting",
      summary: "Off, from this project's setting",
      nextPolicy: "on",
      problem: null,
    });
    expect(
      describeGentleBackgroundSubagents({ ...state, effective: "on", source: "default" }),
    ).toMatchObject({ status: "On", source: "Gentle's default", nextPolicy: "off" });
  });

  it("says why it cannot work", () => {
    expect(describeGentleBackgroundSubagents({ ...state, malformed: true }).problem).toMatch(
      /not valid/,
    );
    expect(describeGentleBackgroundSubagents({ ...state, capability: "absent" }).problem).toMatch(
      /cannot launch/,
    );
  });
});

describe("startGentlePoll", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const result: GentleDesktopResult = { method: "list_jobs", data: { jobs: [] } };
  const answered: GentleCallSettled = { kind: "answered", result };

  it("reads again every interval while it should keep polling, until stopped", async () => {
    const read = vi.fn(async () => answered);
    const onAnswer = vi.fn();
    const stop = startGentlePoll({ keepPolling: true, read, onAnswer, onError: vi.fn() });
    await vi.advanceTimersByTimeAsync(0);
    expect(read).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(read).toHaveBeenCalledTimes(3);
    stop();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(read).toHaveBeenCalledTimes(3);
    expect(onAnswer).toHaveBeenCalledTimes(3);
  });

  it("reads once when there is nothing left to wait for", async () => {
    const read = vi.fn(async () => answered);
    startGentlePoll({ keepPolling: false, read, onAnswer: vi.fn(), onError: vi.fn() });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("reports a failed read and tries again", async () => {
    const read = vi
      .fn<() => Promise<GentleCallSettled>>()
      .mockResolvedValueOnce({ kind: "failed", error: "down" })
      .mockResolvedValue(answered);
    const onError = vi.fn();
    const onAnswer = vi.fn();
    const stop = startGentlePoll({ keepPolling: true, read, onAnswer, onError });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(onError).toHaveBeenCalledWith("down");
    expect(onAnswer).toHaveBeenCalledTimes(1);
    stop();
  });
});
