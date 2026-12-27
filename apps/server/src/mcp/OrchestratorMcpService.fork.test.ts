import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { EnvironmentId, NodeId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { BoatError } from "@t3tools/contracts/boat";
import type { GentleAiStatus } from "@t3tools/contracts/gentleAi";
import type {
  OrchestrationV2ServerCommand,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

import * as BoatLinks from "../boat/BoatLinks.ts";
import * as BoatMachines from "../boat/BoatMachines.ts";
import * as ServerConfig from "../config.ts";
import * as GentleAi from "../gentleAi/GentleAi.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as RemoteDelegation from "../peer/RemoteDelegation.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import type { McpInvocationScope } from "./McpInvocationContext.ts";
import * as OrchestratorMcpService from "./OrchestratorMcpService.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

// Fork-only coverage: delegation that Gentle AI owns, and delegation to Boat machines.
// The upstream OrchestratorMcpService tests run on real layers; these script fork services.

const layerConfig = ServerConfig.layerTest(process.cwd(), { prefix: "t3-mcp-fork-" }).pipe(
  Layer.provide(NodeServices.layer),
);

const layerOrchestratorServiceWithoutGentleAi = OrchestratorMcpService.layer.pipe(
  Layer.provide(layerConfig),
  Layer.provide(Layer.mock(ThreadLaunchService.ThreadLaunchService)({})),
  Layer.provide(Layer.mock(GitVcsDriver.GitVcsDriver)({})),
  Layer.provide(Layer.mock(BoatMachines.BoatMachines)({})),
  Layer.provide(Layer.mock(BoatLinks.BoatLinks)({})),
  Layer.provide(SqlitePersistence.layerMemory),
);

// Gentle AI is not installed unless a test sets it up.
const layerOrchestratorService = layerOrchestratorServiceWithoutGentleAi.pipe(
  Layer.provide(Layer.mock(GentleAi.GentleAi)({ current: Effect.succeed(GentleAi.NOT_INSTALLED) })),
);

describe("OrchestratorMcpService Gentle AI delegation", () => {
  const parentThreadId = ThreadId.make("thread:mcp-providers-parent");
  const parentRunId = RunId.make("run:mcp-providers-parent");
  const parentNodeId = NodeId.make("node:mcp-providers-root");
  const projectId = ProjectId.make("project:mcp-providers");
  const codexInstanceId = ProviderInstanceId.make("codex");

  const scope: McpInvocationScope = {
    environmentId: EnvironmentId.make("environment:mcp-providers"),
    requestNamespace: "provider-session:mcp-providers",
    thread: {
      threadId: parentThreadId,
      providerSessionId: "provider-session:mcp-providers",
      providerInstanceId: codexInstanceId,
    },
    client: undefined,
    capabilities: new Set(["orchestration"]),
    issuedAt: 1,
  };

  const providerSnapshot = (input: {
    readonly instanceId: ProviderInstanceId;
    readonly driver: ProviderDriverKind;
    readonly model?: string;
    readonly enabled?: boolean;
  }): ServerProvider => ({
    instanceId: input.instanceId,
    driver: input.driver,
    enabled: input.enabled ?? true,
    installed: input.enabled !== false,
    version: input.enabled === false ? null : "test",
    status: input.enabled === false ? "disabled" : "ready",
    auth: { status: input.enabled === false ? "unknown" : "authenticated" },
    ...(input.enabled === false ? { message: "Provider is disabled in T3 Code settings." } : {}),
    checkedAt: "2026-09-13T00:00:00.000Z",
    models:
      input.model === undefined
        ? []
        : [{ slug: input.model, name: input.model, isCustom: false, capabilities: null }],
    slashCommands: [],
    skills: [],
  });

  const adapterRegistryLayer = (instanceIds: ReadonlyArray<ProviderInstanceId>) =>
    Layer.succeed(
      ProviderAdapterRegistry.ProviderAdapterRegistryV2,
      ProviderAdapterRegistry.ProviderAdapterRegistryV2.of({
        list: () => Effect.succeed(instanceIds),
        get: (instanceId) =>
          instanceIds.includes(instanceId)
            ? Effect.succeed({
                instanceId,
              } as unknown as ProviderAdapter.ProviderAdapter["Service"])
            : Effect.fail(
                new ProviderAdapterRegistry.ProviderAdapterRegistryLookupError({ instanceId }),
              ),
      }),
    );

  const parentProjection = (
    subagents: ReadonlyArray<unknown>,
    modelSelection: {
      readonly instanceId: ProviderInstanceId;
      readonly model: string;
      readonly options?: ReadonlyArray<{ readonly id: string; readonly value: unknown }>;
    } = { instanceId: codexInstanceId, model: "gpt-5.4" },
  ): OrchestrationV2ThreadProjection =>
    ({
      thread: {
        id: parentThreadId,
        projectId,
        title: "MCP parent",
        createdBy: "user",
        creationSource: "web",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
      },
      runs: [
        {
          id: parentRunId,
          ordinal: 1,
          status: "running",
          rootNodeId: parentNodeId,
          providerInstanceId: codexInstanceId,
          modelSelection,
        },
      ],
      contextTransfers: [],
      subagents,
    }) as unknown as OrchestrationV2ThreadProjection;

  it.effect("leaves a Pi thread's own provider to Gentle AI, unless turned off", () =>
    Effect.gen(function* () {
      const piInstanceId = ProviderInstanceId.make("pi");
      const piSelection = (gentleAi: boolean | undefined) => ({
        instanceId: piInstanceId,
        model: "claude-bridge/claude-opus-5-5",
        ...(gentleAi === undefined ? {} : { options: [{ id: "gentleAi", value: gentleAi }] }),
      });
      const run = (gentleAi: boolean | undefined) => {
        const layerDependencies = Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          // An unconfigured instance is disabled unless it is a built-in default.
          ServerSettings.layerTest({
            providerInstances: {
              [piInstanceId]: { driver: ProviderDriverKind.make("pi"), enabled: true },
            },
          }),
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            getThreadRecords: () => Effect.succeed(parentProjection([], piSelection(gentleAi))),
            hasReceipt: () => Effect.succeed(false),
          }),
          Layer.mock(ProviderRegistry.ProviderRegistry)({
            getProviders: Effect.succeed([
              {
                ...providerSnapshot({
                  instanceId: piInstanceId,
                  driver: ProviderDriverKind.make("pi"),
                  model: "claude-bridge/claude-opus-5-5",
                }),
                gentleAi: true,
              },
              providerSnapshot({
                instanceId: codexInstanceId,
                driver: ProviderDriverKind.make("codex"),
                model: "gpt-6-luna",
              }),
            ]),
          }),
          adapterRegistryLayer([piInstanceId, codexInstanceId]),
          Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
          Layer.mock(ProjectService.ProjectService)({ getById: () => Effect.succeedNone }),
          Layer.mock(SecretRequests.SecretRequests)({}),
          Layer.mock(RemoteDelegation.RemoteDelegation)({}),
        );
        return Effect.gen(function* () {
          const service = yield* OrchestratorMcpService.OrchestratorMcpService;
          const capabilities = yield* service.capabilities(scope);
          // Only a refused delegation is checked: one that goes ahead starts a real child task.
          const delegated =
            gentleAi === false
              ? null
              : yield* service
                  .delegateTask(scope, {
                    task: "Wait for the e2e log.",
                    mode: "async",
                    clientRequestId: `delegate-gentle-${String(gentleAi)}`,
                  })
                  .pipe(Effect.flip);
          return { capabilities, delegated };
        }).pipe(Effect.provide(layerOrchestratorService.pipe(Layer.provide(layerDependencies))));
      };

      // Gentle AI is on unless the thread turns it off, so its subagents own delegated work.
      for (const gentleAi of [undefined, true]) {
        const { capabilities, delegated } = yield* run(gentleAi);
        assert.equal(delegated?.code, "delegation_owned_by_gentle_ai");
        // Gentle AI's subagents cannot run on another provider, so that stays T3 Code's.
        assert.deepEqual(
          capabilities.providers.map((provider) => [
            provider.providerInstanceId,
            provider.canRunChildTask,
          ]),
          [
            [piInstanceId, false],
            [codexInstanceId, true],
          ],
        );
      }

      // With Gentle AI off, T3 Code delegates as usual.
      const { capabilities } = yield* run(false);
      assert.isTrue(capabilities.providers.every((provider) => provider.canRunChildTask));
    }),
  );

  it.effect("leaves the thread's own provider to Gentle AI on any harness it set up", () =>
    Effect.gen(function* () {
      const claudeInstanceId = ProviderInstanceId.make("claudeAgent");
      const claudeDriver = ProviderDriverKind.make("claudeAgent");
      const layerDependencies = Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        ServerSettings.layerTest(),
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getThreadRecords: () =>
            Effect.succeed(
              parentProjection([], { instanceId: claudeInstanceId, model: "claude-opus-5-5" }),
            ),
          hasReceipt: () => Effect.succeed(false),
        }),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed([
            providerSnapshot({
              instanceId: claudeInstanceId,
              driver: claudeDriver,
              model: "claude-opus-5-5",
            }),
            providerSnapshot({
              instanceId: codexInstanceId,
              driver: ProviderDriverKind.make("codex"),
              model: "gpt-6-luna",
            }),
          ]),
        }),
        adapterRegistryLayer([claudeInstanceId, codexInstanceId]),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
        Layer.mock(ProjectService.ProjectService)({ getById: () => Effect.succeedNone }),
        Layer.mock(SecretRequests.SecretRequests)({}),
        Layer.mock(RemoteDelegation.RemoteDelegation)({}),
        // Gentle AI set up Claude Code, which reports no flag of its own.
        Layer.mock(GentleAi.GentleAi)({
          current: Effect.succeed({
            ...GentleAi.NOT_INSTALLED,
            installed: true,
            drivers: [claudeDriver],
          }),
        }),
      );

      yield* Effect.gen(function* () {
        const service = yield* OrchestratorMcpService.OrchestratorMcpService;
        const delegated = yield* service
          .delegateTask(scope, {
            task: "Review the diff.",
            target: { providerInstanceId: claudeInstanceId, model: "claude-opus-5-5" },
            mode: "async",
            clientRequestId: "delegate-gentle-claude",
          })
          .pipe(Effect.flip);
        assert.equal(delegated.code, "delegation_owned_by_gentle_ai");
      }).pipe(
        Effect.provide(
          layerOrchestratorServiceWithoutGentleAi.pipe(Layer.provide(layerDependencies)),
        ),
      );
    }),
  );
});

describe("OrchestratorMcpService Boat machine delegation", () => {
  const parentThreadId = ThreadId.make("thread:mcp-boat-parent");
  const childThreadId = ThreadId.make("thread:mcp-boat-child");
  const parentRunId = RunId.make("run:mcp-boat-parent");
  const parentNodeId = NodeId.make("node:mcp-boat-root");
  const taskId = NodeId.make("node:mcp-boat-task");
  const projectId = ProjectId.make("project:mcp-boat");
  const codexInstanceId = ProviderInstanceId.make("codex");
  const sandboxId = "bx_test0001";
  const remoteUrl = "git@github.com:acme/app.git";
  const branch = "feat/x";
  const machineEnvironmentId = EnvironmentId.make("environment:boat-machine");
  const machineProjectId = ProjectId.make("project:on-machine");

  interface MachineCall {
    readonly call: "ensureProject" | "link" | "delegate";
    readonly input: unknown;
    readonly workspaceStrategy?: unknown;
  }

  const scope: McpInvocationScope = {
    environmentId: EnvironmentId.make("environment:mcp-boat"),
    requestNamespace: "provider-session:mcp-boat",
    thread: {
      threadId: parentThreadId,
      providerSessionId: "provider-session:mcp-boat",
      providerInstanceId: codexInstanceId,
    },
    client: undefined,
    capabilities: new Set(["orchestration"]),
    issuedAt: 1,
  };

  const task = {
    id: taskId,
    threadId: parentThreadId,
    runId: parentRunId,
    parentNodeId,
    origin: "app_owned",
    createdBy: "agent",
    driver: ProviderDriverKind.make("boat"),
    providerInstanceId: codexInstanceId,
    providerThreadId: null,
    childThreadId,
    nativeTaskRef: null,
    prompt: "Run the suite.",
    title: null,
    model: "gpt-5.4",
    status: "running",
    result: null,
    startedAt: null,
    completedAt: null,
  };

  const parentProjection = (subagents: ReadonlyArray<unknown>) =>
    ({
      thread: {
        id: parentThreadId,
        projectId,
        title: "MCP parent",
        createdBy: "user",
        creationSource: "web",
        modelSelection: { instanceId: codexInstanceId, model: "gpt-5.4" },
        runtimeMode: "full-access",
        interactionMode: "default",
      },
      runs: [
        {
          id: parentRunId,
          ordinal: 1,
          status: "running",
          rootNodeId: parentNodeId,
          providerInstanceId: codexInstanceId,
          modelSelection: { instanceId: codexInstanceId, model: "gpt-5.4" },
        },
      ],
      contextTransfers: [],
      subagents,
    }) as unknown as OrchestrationV2ThreadProjection;

  const childProjection = {
    thread: { id: childThreadId, title: "Child" },
    runs: [],
    contextTransfers: [],
    messages: [],
    subagents: [],
    providerThreads: [],
    runtimeRequests: [],
    turnItems: [],
  } as unknown as OrchestrationV2ThreadProjection;

  const codexProvider: ServerProvider = {
    instanceId: codexInstanceId,
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    installed: true,
    version: "test",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-10-27T00:00:00.000Z",
    models: [{ slug: "gpt-5.4", name: "gpt-5.4", isCustom: false, capabilities: null }],
    slashCommands: [],
    skills: [],
  };

  const claudeInstanceId = ProviderInstanceId.make("claudeAgent");
  const claudeProvider: ServerProvider = {
    ...codexProvider,
    instanceId: claudeInstanceId,
    driver: ProviderDriverKind.make("claudeAgent"),
    models: [
      { slug: "claude-opus-5-5", name: "claude-opus-5-5", isCustom: false, capabilities: null },
    ],
  };

  // Only the calls a machine delegation makes are implemented: any other call to a mock defects.
  const run = <A, E>(
    input: {
      readonly machines: ReadonlyArray<{ readonly sandboxId: string; readonly state: string }>;
      readonly origin?: string | null;
      readonly currentBranch?: string | null;
      readonly branchOnOrigin?: boolean;
      /** What `git ls-remote --exit-code` answers; absent means the test never expects the call. */
      readonly lsRemoteExitCode?: number;
      readonly gentleAi?: GentleAiStatus;
      /** Why linking the machine fails; absent means it links. */
      readonly linkFailure?: string;
    },
    body: (
      service: OrchestratorMcpService.OrchestratorMcpService["Service"],
      dispatched: Ref.Ref<ReadonlyArray<OrchestrationV2ServerCommand>>,
      calls: Ref.Ref<ReadonlyArray<MachineCall>>,
    ) => Effect.Effect<A, E, never>,
  ) =>
    Effect.gen(function* () {
      const dispatched = yield* Ref.make<ReadonlyArray<OrchestrationV2ServerCommand>>([]);
      const calls = yield* Ref.make<ReadonlyArray<MachineCall>>([]);
      const record = (call: MachineCall) => Ref.update(calls, (all) => [...all, call]);
      const layerDependencies = Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          hasReceipt: () => Effect.succeed(false),
          getThreadRecords: (threadId) =>
            Effect.all([Ref.get(dispatched), Ref.get(calls)]).pipe(
              Effect.map(([commands, made]) =>
                threadId === parentThreadId
                  ? parentProjection(
                      commands.length > 0 || made.some((call) => call.call === "delegate")
                        ? [task]
                        : [],
                    )
                  : childProjection,
              ),
            ),
          isProviderInstanceEnabledForProject: () => Effect.succeed(true),
          dispatch: (command) =>
            Ref.update(dispatched, (commands) => [...commands, command]).pipe(
              Effect.as({
                sequence: 1,
                storedEvents: [
                  {
                    sequence: 1,
                    commandId: null,
                    event: { type: "subagent.updated", payload: task },
                  },
                ],
              } as never),
            ),
        }),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed([codexProvider, claudeProvider]),
          refreshInstance: () => Effect.succeed([codexProvider, claudeProvider]),
          refreshWorkspaceSnapshot: () => Effect.succeed([codexProvider, claudeProvider]),
        }),
        Layer.succeed(
          ProviderAdapterRegistry.ProviderAdapterRegistryV2,
          ProviderAdapterRegistry.ProviderAdapterRegistryV2.of({
            list: () => Effect.succeed([codexInstanceId, claudeInstanceId]),
            get: (instanceId) =>
              Effect.succeed({
                instanceId,
              } as unknown as ProviderAdapter.ProviderAdapter["Service"]),
          }),
        ),
        Layer.mock(ProjectService.ProjectService)({
          getById: () => Effect.succeedSome({ id: projectId, workspaceRoot: "/repo" } as never),
          workspaceScanDirectory: (cwd) => Effect.succeed(cwd),
        }),
        Layer.mock(SecretRequests.SecretRequests)({}),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
        Layer.mock(BoatMachines.BoatMachines)({
          current: Effect.succeed({ machines: input.machines } as never),
          ensureProject: (project) =>
            record({ call: "ensureProject", input: project }).pipe(
              Effect.as({ projectId: machineProjectId, workspaceRoot: "/home/user/app" }),
            ),
        }),
        Layer.mock(BoatLinks.BoatLinks)({
          link: (machine) =>
            record({ call: "link", input: machine }).pipe(
              Effect.andThen(
                input.linkFailure === undefined
                  ? Effect.succeed(machineEnvironmentId)
                  : Effect.fail(new BoatError({ detail: input.linkFailure })),
              ),
            ),
        }),
        Layer.mock(RemoteDelegation.RemoteDelegation)({
          delegate: (_scope, delegated, workspaceStrategy) =>
            record({ call: "delegate", input: delegated, workspaceStrategy }).pipe(
              Effect.as({ taskId }),
            ),
        }),
        Layer.mock(GitVcsDriver.GitVcsDriver)({
          readConfigValue: (_cwd, key) =>
            Effect.succeed(key === "remote.origin.url" ? (input.origin ?? null) : null),
          statusDetailsLocal: () =>
            Effect.succeed({ branch: input.currentBranch ?? null } as never),
          remoteBranchExists: () => Effect.succeed(input.branchOnOrigin ?? true),
          ...(input.lsRemoteExitCode === undefined
            ? {}
            : { execute: () => Effect.succeed({ exitCode: input.lsRemoteExitCode } as never) }),
        }),
        ServerSettings.layerTest(),
      );
      return yield* Effect.gen(function* () {
        const service = yield* OrchestratorMcpService.OrchestratorMcpService;
        return yield* body(service, dispatched, calls);
      }).pipe(
        Effect.provide(
          OrchestratorMcpService.layer.pipe(
            Layer.provide(SqlitePersistence.layerMemory),
            Layer.provide(layerConfig),
            Layer.provide(Layer.mock(ThreadLaunchService.ThreadLaunchService)({})),
            Layer.provide(
              Layer.mock(GentleAi.GentleAi)({
                current: Effect.succeed(input.gentleAi ?? GentleAi.NOT_INSTALLED),
              }),
            ),
            Layer.provide(layerDependencies),
          ),
        ),
      );
    });

  const delegate = (service: OrchestratorMcpService.OrchestratorMcpService["Service"]) =>
    service.delegateTask(scope, {
      task: "Run the suite.",
      machine: sandboxId,
      mode: "async",
      clientRequestId: "delegate-boat-1",
    });

  type DelegatedRequest = Extract<OrchestrationV2ServerCommand, { type: "delegated_task.request" }>;
  const delegated = (made: ReadonlyArray<MachineCall>) =>
    made.find((call) => call.call === "delegate");

  it.effect("runs the task as a thread in the machine's environment, from the origin branch", () =>
    run(
      {
        machines: [{ sandboxId, state: "stopped" }],
        origin: remoteUrl,
        currentBranch: branch,
      },
      (service, dispatched, calls) =>
        Effect.gen(function* () {
          const result = yield* delegate(service);
          assert.equal(result.status, "running");
          const made = yield* Ref.get(calls);
          assert.deepEqual(
            made.map((call) => call.call),
            ["ensureProject", "link", "delegate"],
          );
          assert.deepEqual(made[0]?.input, { sandboxId, remoteUrl, branch });
          assert.equal(made[1]?.input, sandboxId);
          const remote = delegated(made);
          assert.deepEqual(remote?.input, {
            task: "Run the suite.",
            mode: "async",
            clientRequestId: "delegate-boat-1",
            target: { environmentId: machineEnvironmentId, projectId: machineProjectId },
          });
          assert.deepEqual(remote?.workspaceStrategy, {
            type: "worktree",
            baseRef: branch,
            startFromOrigin: true,
          });
          // Nothing runs here: the host keeps only the task.
          assert.deepEqual(yield* Ref.get(dispatched), []);
        }),
    ),
  );

  it.effect("runs a machine task on a thread whose local delegation Gentle AI owns", () =>
    run(
      {
        machines: [{ sandboxId, state: "running" }],
        origin: remoteUrl,
        currentBranch: branch,
        gentleAi: { ...GentleAi.NOT_INSTALLED, installed: true, drivers: [codexProvider.driver] },
      },
      (service, _dispatched, calls) =>
        Effect.gen(function* () {
          const local = yield* service
            .delegateTask(scope, {
              task: "Run the suite.",
              mode: "async",
              clientRequestId: "delegate-gentle-local",
            })
            .pipe(Effect.flip);
          assert.equal(local.code, "delegation_owned_by_gentle_ai");
          const result = yield* delegate(service);
          assert.equal(result.status, "running");
          assert.isDefined(delegated(yield* Ref.get(calls)));
        }),
    ),
  );

  it.effect("runs a task on another provider while Gentle AI owns the thread's own", () =>
    run(
      {
        machines: [],
        gentleAi: { ...GentleAi.NOT_INSTALLED, installed: true, drivers: [codexProvider.driver] },
      },
      (service, dispatched) =>
        Effect.gen(function* () {
          yield* service.delegateTask(scope, {
            task: "Review the diff.",
            target: { providerInstanceId: claudeInstanceId },
            mode: "async",
            clientRequestId: "delegate-gentle-other-provider",
          });
          const [command] = yield* Ref.get(dispatched);
          assert.equal(command?.type, "delegated_task.request");
          assert.deepEqual((command as DelegatedRequest).modelSelection, {
            instanceId: claudeInstanceId,
            model: "claude-opus-5-5",
          });
        }),
    ),
  );

  it.effect("keeps the origin worktree when the caller asks for isolation", () =>
    run(
      {
        machines: [{ sandboxId, state: "running" }],
        origin: remoteUrl,
        currentBranch: branch,
      },
      (service, _dispatched, calls) =>
        Effect.gen(function* () {
          yield* service.delegateTask(scope, {
            task: "Run the suite.",
            machine: sandboxId,
            isolation: "worktree",
            mode: "async",
            clientRequestId: "delegate-boat-isolation",
          });
          const remote = delegated(yield* Ref.get(calls));
          assert.notProperty(remote?.input, "isolation");
          assert.deepEqual(remote?.workspaceStrategy, {
            type: "worktree",
            baseRef: branch,
            startFromOrigin: true,
          });
        }),
    ),
  );

  it.effect("refuses a machine together with another environment", () =>
    run(
      { machines: [{ sandboxId, state: "running" }], origin: remoteUrl, currentBranch: branch },
      (service, _dispatched, calls) =>
        Effect.gen(function* () {
          const failure = yield* service
            .delegateTask(scope, {
              task: "Run the suite.",
              machine: sandboxId,
              target: { environmentId: EnvironmentId.make("environment:elsewhere") },
              mode: "async",
            })
            .pipe(Effect.flip);
          assert.equal(failure.code, "invalid_request");
          assert.deepEqual(yield* Ref.get(calls), []);
        }),
    ),
  );

  it.effect("says why when the machine cannot be linked, before any thread starts", () =>
    run(
      {
        machines: [{ sandboxId, state: "running" }],
        origin: remoteUrl,
        currentBranch: branch,
        linkFailure: BoatLinks.BOAT_LINKS_OFF,
      },
      (service, _dispatched, calls) =>
        Effect.gen(function* () {
          const failure = yield* delegate(service).pipe(Effect.flip);
          assert.equal(failure.code, "invalid_request");
          assert.equal(failure.message, BoatLinks.BOAT_LINKS_OFF);
          assert.isUndefined(delegated(yield* Ref.get(calls)));
        }),
    ),
  );

  it.effect("fails an unknown machine before creating a thread", () =>
    run(
      {
        machines: [{ sandboxId: "bx_other", state: "running" }],
        origin: remoteUrl,
        currentBranch: branch,
      },
      (service, _dispatched, calls) =>
        Effect.gen(function* () {
          const failure = yield* delegate(service).pipe(Effect.flip);
          assert.equal(failure.code, "invalid_request");
          assert.include(failure.message, sandboxId);
          assert.include(failure.message, "t3_boat_machine_list");
          assert.deepEqual(yield* Ref.get(calls), []);
        }),
    ),
  );

  it.effect("fails a machine that is being deleted before creating a thread", () =>
    run(
      { machines: [{ sandboxId, state: "deleting" }], origin: remoteUrl, currentBranch: branch },
      (service, _dispatched, calls) =>
        Effect.gen(function* () {
          const failure = yield* delegate(service).pipe(Effect.flip);
          assert.equal(failure.code, "invalid_request");
          assert.include(failure.message, "deleted");
          assert.deepEqual(yield* Ref.get(calls), []);
        }),
    ),
  );

  it.effect("fails when the project has no origin remote", () =>
    run(
      { machines: [{ sandboxId, state: "running" }], origin: null, currentBranch: branch },
      (service, _dispatched, calls) =>
        Effect.gen(function* () {
          const failure = yield* delegate(service).pipe(Effect.flip);
          assert.equal(failure.code, "invalid_request");
          assert.include(failure.message, "origin");
          assert.deepEqual(yield* Ref.get(calls), []);
        }),
    ),
  );

  it.effect("fails on a detached HEAD", () =>
    run(
      { machines: [{ sandboxId, state: "running" }], origin: remoteUrl, currentBranch: null },
      (service, _dispatched, calls) =>
        Effect.gen(function* () {
          const failure = yield* delegate(service).pipe(Effect.flip);
          assert.equal(failure.code, "invalid_request");
          assert.include(failure.message, "detached");
          assert.deepEqual(yield* Ref.get(calls), []);
        }),
    ),
  );

  it.effect("tells the agent to push a branch that is not on origin", () =>
    run(
      {
        machines: [{ sandboxId, state: "running" }],
        origin: remoteUrl,
        currentBranch: branch,
        branchOnOrigin: false,
        lsRemoteExitCode: 2,
      },
      (service, _dispatched, calls) =>
        Effect.gen(function* () {
          const failure = yield* delegate(service).pipe(Effect.flip);
          assert.equal(failure.code, "invalid_request");
          assert.include(failure.message, `git push -u origin ${branch}`);
          assert.deepEqual(yield* Ref.get(calls), []);
        }),
    ),
  );

  it.effect("accepts a branch origin has although it is not fetched locally", () =>
    run(
      {
        machines: [{ sandboxId, state: "running" }],
        origin: remoteUrl,
        currentBranch: branch,
        branchOnOrigin: false,
        lsRemoteExitCode: 0,
      },
      (service, _dispatched, calls) =>
        Effect.gen(function* () {
          yield* delegate(service);
          assert.isDefined(delegated(yield* Ref.get(calls)));
        }),
    ),
  );

  it.effect("leaves an unreachable origin to the machine's own check", () =>
    run(
      {
        machines: [{ sandboxId, state: "running" }],
        origin: remoteUrl,
        currentBranch: branch,
        branchOnOrigin: false,
        lsRemoteExitCode: 128,
      },
      (service, _dispatched, calls) =>
        Effect.gen(function* () {
          yield* delegate(service);
          assert.isDefined(delegated(yield* Ref.get(calls)));
        }),
    ),
  );

  it.effect("strips credentials from an https origin before the machine sees it", () =>
    run(
      {
        machines: [{ sandboxId, state: "running" }],
        origin: "https://octocat:ghp_secret@github.com/acme/app.git",
        currentBranch: branch,
      },
      (service, _dispatched, calls) =>
        Effect.gen(function* () {
          yield* delegate(service);
          const made = yield* Ref.get(calls);
          assert.deepEqual(made[0]?.input, {
            sandboxId,
            remoteUrl: "https://github.com/acme/app.git",
            branch,
          });
          assert.notInclude(JSON.stringify(made), "ghp_secret");
        }),
    ),
  );

  it.effect(
    "refuses an origin whose credentials cannot be stripped without breaking the clone",
    () =>
      run(
        {
          machines: [{ sandboxId, state: "running" }],
          origin: "ssh://octocat:ghp_secret@git.example.com/acme/app.git",
          currentBranch: branch,
        },
        (service, _dispatched, calls) =>
          Effect.gen(function* () {
            const failure = yield* delegate(service).pipe(Effect.flip);
            assert.equal(failure.code, "invalid_request");
            assert.include(failure.message, "credentials");
            assert.notInclude(failure.message, "ghp_secret");
            assert.deepEqual(yield* Ref.get(calls), []);
          }),
      ),
  );

  it.effect("keeps the local selection without a machine", () =>
    run({ machines: [] }, (service, dispatched) =>
      Effect.gen(function* () {
        yield* service.delegateTask(scope, {
          task: "Run the suite.",
          mode: "async",
          clientRequestId: "delegate-boat-local",
        });
        const [request] = yield* Ref.get(dispatched);
        const { modelSelection, workspaceStrategy } = request as DelegatedRequest;
        assert.deepEqual(modelSelection, { instanceId: codexInstanceId, model: "gpt-5.4" });
        assert.isUndefined(workspaceStrategy);
      }),
    ),
  );
});
