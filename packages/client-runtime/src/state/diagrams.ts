import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

/** A thread's diagrams, the environment's saved templates, and what a user does to both. */
export function createDiagramAtoms<R, E>(runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>) {
  return {
    ofThread: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:diagrams:thread",
      tag: WS_METHODS.diagramsSubscribe,
      idleTtlMs: 30_000,
    }),
    templates: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:diagrams:templates",
      tag: WS_METHODS.diagramsSubscribeTemplates,
    }),
    act: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:diagrams:act",
      tag: WS_METHODS.diagramsAction,
    }),
  };
}
