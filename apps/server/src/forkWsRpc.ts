import { ForkWsRpcGroup, WS_METHODS } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";

import * as BoatMachines from "./boat/BoatMachines.ts";
import * as CliProxy from "./cliProxy/CliProxy.ts";
import * as DiagramActions from "./diagram/DiagramActions.ts";
import * as Diagrams from "./diagram/Diagrams.ts";
import * as GentleAi from "./gentleAi/GentleAi.ts";
import * as GentleDesktop from "./gentleAi/GentleDesktop.ts";
import * as Engram from "./memory/Engram.ts";
import { RpcInstrumentation } from "./observability/RpcInstrumentation.ts";
import * as ProviderSessionManager from "./orchestration-v2/ProviderSessionManager.ts";
import * as ProviderInstanceRegistry from "./provider/ProviderInstanceRegistry.ts";
import { runPiGentle, runPiGentleAction } from "./provider/PiGentleRpc.ts";

const ServerForkWsRpcGroup = ForkWsRpcGroup.middleware(RpcInstrumentation);

/** Handlers for the fork's RPCs, served next to the core WebSocket handlers. */
export const layer = ServerForkWsRpcGroup.toLayer(
  Effect.gen(function* () {
    const gentleAi = yield* GentleAi.GentleAi;
    const gentleDesktop = yield* GentleDesktop.GentleDesktop;
    const cliProxy = yield* CliProxy.CliProxy;
    const diagrams = yield* Diagrams.Diagrams;
    const runDiagramAction = yield* DiagramActions.make;
    const boat = yield* BoatMachines.BoatMachines;
    const engram = yield* Engram.Engram;
    const providerInstances = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
    const providerSessionManager = yield* ProviderSessionManager.ProviderSessionManagerV2;

    return ServerForkWsRpcGroup.of({
      [WS_METHODS.gentleAiRead]: () => gentleAi.current,
      [WS_METHODS.gentleAiAction]: (input) => gentleAi.action(input),
      [WS_METHODS.gentleAiQuery]: (input) =>
        gentleAi.query(input.method, input.params).pipe(Effect.map((data) => ({ data }))),
      [WS_METHODS.gentleAiStartJob]: (input) => gentleAi.startJob(input.method, input.params),
      [WS_METHODS.gentleAiSubscribeStatus]: () => gentleAi.streamChanges,
      [WS_METHODS.gentleAiSubscribeJob]: () => gentleAi.streamJob,
      [WS_METHODS.gentleDesktopCall]: (input) => gentleDesktop.call(input.threadId, input.call),
      [WS_METHODS.gentleDesktopSubscribe]: (input) => gentleDesktop.subscribe(input.threadId),
      [WS_METHODS.diagramsAction]: runDiagramAction,
      [WS_METHODS.diagramsSubscribe]: (input) => diagrams.subscribe(input.threadId),
      [WS_METHODS.diagramsSubscribeTemplates]: () => diagrams.subscribeTemplates,
      [WS_METHODS.cliProxySubscribeStatus]: () => cliProxy.streamChanges,
      [WS_METHODS.cliProxyAction]: (input) => cliProxy.action(input.action),
      [WS_METHODS.cliProxyManagement]: (input) => cliProxy.management(input),
      [WS_METHODS.boatSubscribeStatus]: () => boat.streamChanges,
      [WS_METHODS.boatConfigure]: (input) => boat.configure(input),
      [WS_METHODS.boatSpawn]: (input) => boat.spawn(input),
      [WS_METHODS.boatAcquire]: (input) => boat.acquire(input),
      [WS_METHODS.boatPair]: (input) => boat.pair(input),
      [WS_METHODS.boatMachineAction]: (input) => boat.machineAction(input),
      [WS_METHODS.memoryOverview]: () => engram.overview,
      [WS_METHODS.memoryPage]: (input) => engram.page(input.cursor),
      [WS_METHODS.memorySearch]: (input) => engram.search(input),
      [WS_METHODS.memoryObservation]: (input) => engram.observation(input.id),
      [WS_METHODS.memoryHealth]: () => engram.health,
      [WS_METHODS.memoryJudge]: (input) => engram.judge(input).pipe(Effect.as({})),
      [WS_METHODS.memoryExportObsidian]: (input) => engram.exportObsidian(input),
      [WS_METHODS.providerPiGentleRead]: (input) =>
        runPiGentle(providerInstances, input.instanceId, "pi-gentle-read", (gentle) =>
          gentle.read(input.cwd, { refresh: input.refresh === true }),
        ),
      [WS_METHODS.providerPiGentleComposerRead]: (input) =>
        runPiGentle(providerInstances, input.instanceId, "pi-gentle-composer-read", (gentle) =>
          gentle.readComposer(input.cwd),
        ),
      [WS_METHODS.providerPiGentleAction]: (input) =>
        runPiGentleAction(
          providerInstances,
          providerSessionManager,
          input.instanceId,
          input.action,
        ),
    });
  }),
);
