import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  executeAtomQuery,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { BoatSize } from "@t3tools/contracts/boat";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import type { ProjectCloneSnapshot } from "@t3tools/contracts/projectClone";
import { type M, getMessages, msg, plural, part, type Msg } from "gt-react";
import { create } from "zustand";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { suggestAppAccessForRemote } from "../components/sourceControlAppAccessToast";
import { environmentProjectClonesAtom, holdProjectCloneToasts } from "../state/projectClones";
import { projectEnvironment } from "../state/projects";
import { environmentServerConfigsAtom } from "../state/server";
import { sourceControlEnvironment } from "../state/sourceControl";
import { startBoatMachine } from "./boatMachine";
import type { MachineStartStep } from "./machineStartSteps";

/** Matches the server's read cap: a larger file would arrive truncated. */
export const COPYABLE_FILE_MAX_BYTES = 1024 * 1024;

/** The server lists at most this many ignored files, so one pick never exceeded it. */
export const COPIED_FILES_MAX_COUNT = 200;

const DEFAULT_COPIED_FILE_NAME = /^(?:\.env(?:\..+)?|\.envrc|\.dev\.vars)$/;

/** Env files are the ignored files people almost always want on a new machine. */
export function isDefaultCopiedFile(path: string): boolean {
  const name = path.split("/").at(-1) ?? path;
  return DEFAULT_COPIED_FILE_NAME.test(name);
}

/**
 * A complete read decodes a leading UTF-8 BOM away; it is the only way the text can come out
 * exactly 3 bytes shorter than the bytes read, since decoding is strict.
 */
export function withDecodedBom(read: {
  readonly contents: string;
  readonly byteLength: number;
}): string {
  const missingBytes = read.byteLength - new TextEncoder().encode(read.contents).length;
  return missingBytes === 3 ? `\uFEFF${read.contents}` : read.contents;
}

export interface AddProjectToMachineInput {
  readonly source: { readonly environmentId: EnvironmentId; readonly cwd: string };
  /** Where the source project sits below its repository root, or "". */
  readonly subdirectory: string;
  readonly target: { readonly environmentId: EnvironmentId; readonly label: string };
  readonly projectId: ProjectId;
  readonly title: string;
  readonly remoteUrl: string;
  readonly destinationPath: string;
  readonly files: ReadonlyArray<string>;
  /** Both servers carry exact bytes. Otherwise only text files copy. */
  readonly base64: boolean;
}

function failureMessage(result: Parameters<typeof squashAtomCommandFailure>[0], m: M): string {
  const error = squashAtomCommandFailure(result);
  return thrownErrorMessage(error, m) ?? m(msg("An error occurred."));
}

/**
 * Resolves when the clone finishes, or null once it is removed. A failed or
 * cancelled clone keeps waiting, since the composer offers a retry.
 */
function waitForClone(
  environmentId: EnvironmentId,
  projectId: ProjectId,
  stopOnFailure: boolean,
  earlierStart: string | undefined,
) {
  return new Promise<ProjectCloneSnapshot | null>((resolve) => {
    const atom = environmentProjectClonesAtom(environmentId);
    let seen = false;
    let settled = false;
    let unsubscribe: (() => void) | null = null;
    const check = (clones: ReadonlyArray<ProjectCloneSnapshot>) => {
      if (settled) return;
      const clone = clones.find(
        (candidate) => candidate.projectId === projectId && candidate.startedAt !== earlierStart,
      );
      if (clone) seen = true;
      const result =
        clone?.phase === "done" || (stopOnFailure && clone && clone.phase !== "running")
          ? clone
          : !clone && seen
            ? null
            : undefined;
      if (result === undefined) return;
      settled = true;
      unsubscribe?.();
      resolve(result);
    };
    unsubscribe = appAtomRegistry.subscribe(atom, check);
    if (settled) unsubscribe();
    else check(appAtomRegistry.get(atom));
  });
}

export type ProjectFileCopy =
  | { readonly phase: "copying" }
  | {
      readonly phase: "failed";
      /** A `msg()`, resolved where it is shown so it follows the UI language. */
      readonly title: string | Msg;
      readonly failures: ReadonlyArray<string>;
    };

/** Ignored-file copies still owed to a cloned project, keyed by its scoped project key. */
const useFileCopies = create<{ copies: Readonly<Record<string, ProjectFileCopy>> }>(() => ({
  copies: {},
}));

function setFileCopy(key: string, copy: ProjectFileCopy | null) {
  useFileCopies.setState(({ copies }) => {
    const { [key]: _previous, ...rest } = copies;
    return { copies: copy === null ? rest : { ...rest, [key]: copy } };
  });
}

/** The composer holds sends until the copy lands, and shows a failed copy until dismissed. */
export function useProjectFileCopy(ref: ScopedProjectRef | null): ProjectFileCopy | null {
  return useFileCopies((state) => (ref ? (state.copies[scopedProjectKey(ref)] ?? null) : null));
}

export function dismissProjectFileCopy(ref: ScopedProjectRef) {
  setFileCopy(scopedProjectKey(ref), null);
}

/**
 * Clones onto another machine and relays ignored files through this client.
 * A handoff waits for setup to finish before it uses the project.
 */
export async function addProjectToMachine(
  input: AddProjectToMachineInput,
  options?: { readonly waitUntilReady: true },
): Promise<ProjectId> {
  const encoding = input.base64 ? ({ encoding: "base64" } as const) : {};
  // Read first, so the copy reflects the files as they were when the user asked.
  const reads = await Promise.all(
    input.files.map(async (relativePath) => {
      const result = await executeAtomQuery(
        appAtomRegistry,
        projectEnvironment.readFile({
          environmentId: input.source.environmentId,
          input: { cwd: input.source.cwd, relativePath, ...encoding },
        }),
        { label: "Read file to copy", reportFailure: false, refresh: true },
      );
      if (result._tag === "Failure")
        return { relativePath, error: failureMessage(result, await getMessages()) };
      if (result.value.truncated)
        return { relativePath, error: (await getMessages())(msg("Too large to copy.")) };
      return {
        relativePath,
        contents: input.base64 ? result.value.contents : withDecodedBom(result.value),
      };
    }),
  );

  const requestedRef = { environmentId: input.target.environmentId, projectId: input.projectId };
  const requestedKey = scopedProjectKey(requestedRef);
  if (reads.length > 0) setFileCopy(requestedKey, { phase: "copying" });
  // A reused project's earlier clone can still be listed when the start reply arrives.
  const earlierClones = appAtomRegistry.get(
    environmentProjectClonesAtom(input.target.environmentId),
  );
  const started = await runAtomCommand(
    appAtomRegistry,
    sourceControlEnvironment.startProjectClone,
    {
      environmentId: input.target.environmentId,
      input: {
        projectId: input.projectId,
        title: input.title,
        createdAt: new Date().toISOString(),
        remoteUrl: input.remoteUrl,
        destinationPath: input.destinationPath,
        ...(input.subdirectory ? { subdirectory: input.subdirectory } : {}),
      },
    },
    { label: "Add project to machine", reportFailure: false },
  );
  if (started._tag === "Failure") {
    setFileCopy(requestedKey, null);
    throw new Error(failureMessage(started, await getMessages()));
  }
  // The server clones for the existing project when one already owns the empty destination.
  const { projectId } = started.value;
  const earlierStart = earlierClones.find((clone) => clone.projectId === projectId)?.startedAt;
  const targetRef = { environmentId: input.target.environmentId, projectId };
  const copyKey = scopedProjectKey(targetRef);
  if (projectId !== input.projectId) {
    if (reads.length > 0) {
      setFileCopy(copyKey, { phase: "copying" });
      setFileCopy(requestedKey, null);
    }
  }
  void suggestAppAccessForRemote(input.target.environmentId, input.remoteUrl);
  if (reads.length === 0 && !options) return projectId;

  const finish = async () => {
    const clone = await waitForClone(
      input.target.environmentId,
      projectId,
      options !== undefined,
      earlierStart,
    );
    if (clone?.phase !== "done") {
      setFileCopy(copyKey, null);
      if (options)
        throw new Error(clone?.error ?? (await getMessages())(msg("Could not start the clone.")));
      return;
    }
    const failed: Array<string> = [];
    for (const read of reads) {
      if (!("contents" in read)) {
        failed.push(`${read.relativePath}: ${read.error}`);
        continue;
      }
      const { contents } = read;
      const write = (cwd: string, relativePath: string) =>
        runAtomCommand(
          appAtomRegistry,
          projectEnvironment.writeFile,
          {
            environmentId: input.target.environmentId,
            input: { cwd, relativePath, contents, ...encoding },
          },
          { label: "Copy file to machine", reportFailure: false },
        );
      const { cwd } = started.value;
      let written = await write(
        input.subdirectory ? `${cwd}/${input.subdirectory}` : cwd,
        read.relativePath,
      );
      // The project stays at the repository root when the clone lacks the subdirectory.
      if (written._tag === "Failure" && input.subdirectory) {
        const atRoot = await write(cwd, `${input.subdirectory}/${read.relativePath}`);
        if (atRoot._tag === "Success") written = atRoot;
      }
      if (written._tag === "Failure")
        failed.push(`${read.relativePath}: ${failureMessage(written, await getMessages())}`);
    }
    setFileCopy(
      copyKey,
      failed.length === 0
        ? null
        : {
            phase: "failed",
            title: msg`Could not copy ${plural(
              { count: failed.length },
              {
                one: part`${{ count: failed.length }} file`,
                other: part`${{ count: failed.length }} files`,
              },
            )} to ${{ target: input.target.label }}`,
            failures: failed,
          },
    );
    if (options && failed.length > 0) throw new Error(failed.join("\n"));
  };
  if (options) await finish();
  else void finish();
  return projectId;
}

/** A project being added to another machine, from the confirmed dialog until its clone is done. */
export interface MachineStartJob {
  readonly id: string;
  readonly source: ScopedProjectRef;
  /** Set once the clone started on the machine, which is where the user lands. */
  readonly destination: ScopedProjectRef | null;
  readonly title: string;
  readonly targetLabel: string;
  readonly steps: ReadonlyArray<MachineStartStep>;
  readonly phase: "machine" | "clone";
  readonly error: string | null;
}

export interface MachineStartRun {
  readonly source: ScopedProjectRef;
  readonly title: string;
  readonly targetLabel: string;
  /** A new Boat machine started for the project, or a machine that is already connected. */
  readonly destination:
    | {
        readonly kind: "boat";
        readonly hostEnvironmentId: EnvironmentId;
        readonly size: BoatSize;
        readonly projectId: ProjectId | null;
      }
    | { readonly kind: "machine"; readonly environmentId: EnvironmentId; readonly label: string };
  readonly add: Omit<AddProjectToMachineInput, "target">;
  /** Called once the clone started, to take the user to the new project. */
  readonly onStarted: (target: ScopedProjectRef) => void;
}

const useMachineStarts = create<{ jobs: Readonly<Record<string, MachineStartJob>> }>(() => ({
  jobs: {},
}));

function patchJob(id: string, changes: Partial<MachineStartJob> | null) {
  useMachineStarts.setState(({ jobs }) => {
    const { [id]: job, ...rest } = jobs;
    if (!job) return { jobs };
    return { jobs: changes === null ? rest : { ...rest, [id]: { ...job, ...changes } } };
  });
}

/** The job whose rows this project's composer shows: on the source until the user lands. */
export function useMachineStartJob(ref: ScopedProjectRef | null): MachineStartJob | null {
  return useMachineStarts((state) => {
    if (!ref) return null;
    const key = scopedProjectKey(ref);
    return (
      Object.values(state.jobs).find(
        (job) =>
          scopedProjectKey(job.source) === key ||
          (job.destination !== null && scopedProjectKey(job.destination) === key),
      ) ?? null
    );
  });
}

// What a retry needs. A machine that already started is kept, so a retry never starts a second.
const runs = new Map<
  string,
  { readonly run: MachineStartRun; machine: { environmentId: EnvironmentId; label: string } | null }
>();
let jobCount = 0;

async function execute(id: string) {
  const entry = runs.get(id);
  if (!entry) return;
  const { run } = entry;
  patchJob(id, { error: null });
  try {
    if (run.destination.kind === "boat" && entry.machine === null) {
      patchJob(id, { phase: "machine", steps: [] });
      entry.machine = await startBoatMachine({
        hostEnvironmentId: run.destination.hostEnvironmentId,
        size: run.destination.size,
        projectId: run.destination.projectId,
        onSteps: (steps) => patchJob(id, { steps }),
      });
    }
    const target =
      run.destination.kind === "machine"
        ? { environmentId: run.destination.environmentId, label: run.destination.label }
        : entry.machine;
    if (!target) return;
    patchJob(id, { phase: "clone" });
    // The clone list can arrive before the start reply; a new Boat machine's target is only known now.
    const releaseToastHold = holdProjectCloneToasts(
      scopeProjectRef(target.environmentId, run.add.projectId),
    );
    const projectId = await addProjectToMachine({ ...run.add, target }).finally(releaseToastHold);
    const destination = scopeProjectRef(target.environmentId, projectId);
    patchJob(id, { destination });
    run.onStarted(destination);
    const tracked =
      appAtomRegistry.get(environmentServerConfigsAtom).get(target.environmentId)?.environment
        .capabilities.projectCloneTracking === true;
    if (!tracked) return dismissMachineStart(id);
    void waitForClone(target.environmentId, projectId, false, undefined).then(() =>
      dismissMachineStart(id),
    );
  } catch (cause) {
    patchJob(id, {
      error:
        cause instanceof Error
          ? cause.message
          : (await getMessages())(msg("Could not add the project.")),
    });
  }
}

/**
 * Adds a project to another machine after the dialog closes: starts the Boat machine when asked,
 * then clones. Progress is the job's rows in the composer, and a failure there offers a retry.
 */
export function startAddProjectToMachine(run: MachineStartRun) {
  const id = `machine-start-${++jobCount}`;
  runs.set(id, { run, machine: null });
  useMachineStarts.setState(({ jobs }) => ({
    jobs: {
      ...jobs,
      [id]: {
        id,
        source: run.source,
        destination: null,
        title: run.title,
        targetLabel: run.targetLabel,
        steps: [],
        phase: run.destination.kind === "boat" ? "machine" : "clone",
        error: null,
      },
    },
  }));
  void execute(id);
}

export function retryMachineStart(id: string) {
  void execute(id);
}

export function dismissMachineStart(id: string) {
  runs.delete(id);
  patchJob(id, null);
}
