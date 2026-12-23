import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  diagramSendFailed,
  diagramSent,
  openDiagramEdits,
  pendingDiagramChanges,
  receiveDiagram,
  startSendingDiagram,
  type DiagramEdits,
} from "@t3tools/client-runtime/state/diagram-edits";
import { createDiagramAtoms } from "@t3tools/client-runtime/state/diagrams";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  DiagramAction,
  DiagramTemplate,
  ThreadDiagram,
  ThreadDiagrams,
} from "@t3tools/contracts/diagram";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { create } from "zustand";

import { connectionAtomRuntime } from "../connection/runtime";
import { useAtomCommand } from "./use-atom-command";

export const diagramsEnvironment = createDiagramAtoms(connectionAtomRuntime);

const noDiagramsAtom = Atom.make(AsyncResult.initial<ThreadDiagrams>()).pipe(
  Atom.withLabel("diagrams:none"),
);

/** The thread's diagrams, or `undefined` until the environment has answered. */
export function useThreadDiagrams(
  threadRef: ScopedThreadRef | null,
): ReadonlyArray<ThreadDiagram> | undefined {
  return useAtomValue(
    threadRef === null
      ? noDiagramsAtom
      : diagramsEnvironment.ofThread({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId },
        }),
    (result) => Option.getOrUndefined(AsyncResult.value(result))?.diagrams,
  );
}

const NO_TEMPLATES: ReadonlyArray<DiagramTemplate> = [];

export function useDiagramTemplates(environmentId: EnvironmentId): ReadonlyArray<DiagramTemplate> {
  return useAtomValue(
    diagramsEnvironment.templates({ environmentId, input: {} }),
    (result) => Option.getOrUndefined(AsyncResult.value(result))?.templates ?? NO_TEMPLATES,
  );
}

export type DiagramOutcome =
  | { readonly ok: true; readonly diagram: ThreadDiagram | null }
  | { readonly ok: false; readonly error: string };

/** Runs one action on the thread's diagrams or the saved templates. */
export function useDiagramAction(environmentId: EnvironmentId) {
  const gt = useGT();
  const act = useAtomCommand(diagramsEnvironment.act, {
    reportFailure: false,
    reportDefect: false,
  });
  return async (input: DiagramAction): Promise<DiagramOutcome> => {
    const result = await act({ environmentId, input });
    if (result._tag === "Success") return { ok: true, diagram: result.value.diagram };
    if (isAtomCommandInterrupted(result)) return { ok: false, error: gt`The connection was lost.` };
    const failure = squashAtomCommandFailure(result);
    return {
      ok: false,
      error:
        failure instanceof Error && failure.message !== ""
          ? failure.message
          : gt`Could not reach the environment.`,
    };
  };
}

interface DiagramEditsStore {
  readonly byDiagram: Readonly<Record<string, DiagramEdits>>;
}

/** Unsent edits, kept while the user is elsewhere and shared by every place that shows them. */
const useDiagramEditsStore = create<DiagramEditsStore>()(() => ({ byDiagram: {} }));

const onLatest = (stored: DiagramEdits | undefined, diagram: ThreadDiagram) =>
  stored === undefined ? openDiagramEdits(diagram) : receiveDiagram(stored, diagram);

/** The user's edits on top of `diagram`'s latest version, and how to change and send them. */
export function useDiagramEdits(threadRef: ScopedThreadRef, diagram: ThreadDiagram) {
  const key = `${scopedThreadKey(threadRef)}:${diagram.id}`;
  const stored = useDiagramEditsStore((state) => state.byDiagram[key]);
  const act = useDiagramAction(threadRef.environmentId);

  const change = (next: (edits: DiagramEdits) => DiagramEdits) =>
    useDiagramEditsStore.setState((state) => ({
      byDiagram: { ...state.byDiagram, [key]: next(onLatest(state.byDiagram[key], diagram)) },
    }));

  /** `document` also asks the agent to put the diagram in the project's docs. */
  const send = async (note: string, document = false): Promise<boolean> => {
    const edits = onLatest(useDiagramEditsStore.getState().byDiagram[key], diagram);
    if (edits.send.status === "sending") return false;
    change(startSendingDiagram);
    const outcome = await act({
      action: "send",
      threadId: threadRef.threadId,
      id: diagram.id,
      version: edits.version,
      changes: pendingDiagramChanges(edits),
      ...(note.trim() === "" ? {} : { note: note.trim() }),
      ...(document ? { document } : {}),
    });
    change((current) => {
      if (!outcome.ok) return diagramSendFailed(current, outcome.error);
      return outcome.diagram === null ? current : diagramSent(current, outcome.diagram);
    });
    return outcome.ok;
  };

  return { edits: onLatest(stored, diagram), change, send };
}
