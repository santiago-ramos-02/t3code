import { pastedSecretReferenceFiles } from "@t3tools/client-runtime/secret-request";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { useParams, useRouter } from "@tanstack/react-router";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  getAddProjectInitialQuery,
  getCloneDestinationPath,
  getCloneDirectoryPath,
  projectPathWhitespaceMessage,
  projectSubdirectory,
} from "@t3tools/client-runtime/operations/projects";
import { hasUnrepresentableProjectPathWhitespace } from "@t3tools/client-runtime/state/projects";
import { resolvePastedPath } from "@t3tools/shared/path";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { BOAT_SIZE_DETAILS, BoatSize } from "@t3tools/contracts/boat";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import type { ProjectIgnoredFile } from "@t3tools/contracts/project";
import { resolveEnvironmentMachineKind } from "@t3tools/contracts/server";
import {
  type CloneProtocol,
  cloneUrlForProtocol,
  cloneUrlProtocol,
  withoutRemoteUrlCredentials,
} from "@t3tools/shared/cloneUrl";
import { ArrowRightIcon } from "lucide-react";
import { useId, useState } from "react";
import { useMessages, T, useGT, Var, plural, part } from "gt-react";
import { create } from "zustand";

import { type DraftId, useComposerDraftStore } from "../composerDraftStore";
import { useAddProjectTargets } from "../hooks/useAddProjectTargets";
import { useBoat, useBoatHostFor } from "../hooks/useBoat";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { useLogicalProjectEnvironments } from "../hooks/useLogicalProjectEnvironments";
import {
  COPIED_FILES_MAX_COUNT,
  COPYABLE_FILE_MAX_BYTES,
  addProjectToMachine,
  isDefaultCopiedFile,
  startAddProjectToMachine,
} from "../lib/addProjectToMachine";
import { formatBytes } from "../lib/formatBytes";
import { seedDraftModelSelection } from "../lib/seedDraftModelSelection";
import { newProjectId } from "../lib/utils";
import { readProject, subscribeProject, useProject } from "../state/entities";
import { useEnvironments } from "../state/environments";
import { holdProjectCloneToasts, silenceProjectCloneToasts } from "../state/projectClones";
import { projectEnvironment } from "../state/projects";
import { useDebouncedValue } from "../state/queries";
import { useEnvironmentQuery } from "../state/query";
import { getEnvironmentBrowsePlatform } from "./CommandPalette.logic";
import { EnvironmentMachineIcon } from "./EnvironmentMachineIcon";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { MiddleTruncate } from "./ui/middle-truncate";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "./ui/select";
import { Toggle, ToggleGroup } from "./ui/toggle-group";
import { textDirection } from "~/textDirection";

/** Picks a new Boat machine, started for this project, as the target. */
const BOAT_TARGET = "boat" as const;

interface AddProjectToMachineRequest {
  readonly projectRef: ScopedProjectRef;
  readonly targetEnvironmentId: EnvironmentId | typeof BOAT_TARGET | null;
  /** Keeps the dialog open until project setup finishes, then hands over the new project. */
  readonly onReady?: (target: ScopedProjectRef) => void;
}

const useRequest = create<{ request: AddProjectToMachineRequest | null; session: number }>(() => ({
  request: null,
  session: 0,
}));

let endRequestWithProject: (() => void) | null = null;

/** Opens the dialog that clones a project onto another connected machine. */
export function openAddProjectToMachine(request: AddProjectToMachineRequest) {
  if (readProject(request.projectRef) === null) return;
  endRequestWithProject?.();
  // The request ends when its project goes away, so a project that comes back
  // later cannot reopen a dialog nobody asked for.
  endRequestWithProject = subscribeProject(request.projectRef, (project) => {
    if (project === null) close();
  });
  useRequest.setState((state) => ({ request, session: state.session + 1 }));
}

function close() {
  endRequestWithProject?.();
  endRequestWithProject = null;
  useRequest.setState({ request: null });
}

export function AddProjectToMachineDialogHost() {
  const request = useRequest((state) => state.request);
  const session = useRequest((state) => state.session);
  return request ? <AddProjectToMachineDialog key={session} request={request} /> : null;
}

function AddProjectToMachineDialog({ request }: { request: AddProjectToMachineRequest }) {
  const m = useMessages();
  const gt = useGT();
  const id = useId();
  const project = useProject(request.projectRef);
  const handleNewThread = useNewThreadHandler();
  const { draftId: routeDraftId } = useParams({ strict: false });
  const router = useRouter();
  const { environments } = useEnvironments();
  const logicalEnvironments = useLogicalProjectEnvironments(project, false);
  const availableTargets = useAddProjectTargets(project, logicalEnvironments);
  // A machine leaves the live list once the clone gives it the project, so keep what was submitted.
  const [submittedTargets, setSubmittedTargets] = useState<typeof availableTargets | null>(null);
  const submitting = submittedTargets !== null;
  const targets =
    submittedTargets ??
    (request.onReady
      ? availableTargets.filter((target) => target.environmentId === request.targetEnvironmentId)
      : availableTargets);
  const projectBoatHost = useBoatHostFor(project);
  // A handoff waits on one chosen machine, so it never offers a new Boat machine.
  const boatHost = request.onReady ? null : projectBoatHost;
  const boatSettings = useBoat().status?.settings ?? null;
  const [targetId, setTargetId] = useState(request.targetEnvironmentId);
  const defaultTarget =
    targets.toSorted(
      (a, b) => a.label.localeCompare(b.label) || a.environmentId.localeCompare(b.environmentId),
    )[0] ?? null;
  const boatChosen = boatHost !== null && (targetId === BOAT_TARGET || targets.length === 0);
  const target = boatChosen
    ? null
    : (targets.find((t) => t.environmentId === targetId) ?? defaultTarget);
  const targetLabel = boatChosen ? "the Boat machine" : (target?.label ?? "the other machine");
  const [chosenSize, setChosenSize] = useState<BoatSize | null>(null);
  const size = chosenSize ?? boatSettings?.defaultSize ?? "default";
  const source = environments.find((env) => env.environmentId === request.projectRef.environmentId);
  // An environment on an older version reports the remote URL as configured, login included.
  const sourceUrl = withoutRemoteUrlCredentials(
    project?.repositoryIdentity?.origin?.remoteUrl ??
      project?.repositoryIdentity?.locator.remoteUrl ??
      "",
  );
  // A new Boat machine has no SSH keys, so it clones over HTTPS unless the user picks SSH.
  const [chosenProtocol, setProtocol] = useState<CloneProtocol | null>(null);
  const protocol = chosenProtocol ?? (boatChosen ? "https" : cloneUrlProtocol(sourceUrl));
  const sshUrl = cloneUrlForProtocol(sourceUrl, "ssh");
  const httpsUrl = cloneUrlForProtocol(sourceUrl, "https");
  const remoteUrl =
    (protocol === "ssh" ? sshUrl : protocol === "https" ? httpsUrl : null) ?? sourceUrl;

  const targetEnvironment = environments.find((env) => env.environmentId === target?.environmentId);
  const defaultPath = getCloneDestinationPath(
    getAddProjectInitialQuery(targetEnvironment?.serverConfig?.settings.addProjectBaseDirectory),
    getCloneDirectoryPath(
      sourceUrl,
      targetEnvironment?.serverConfig?.settings.ghqCloneLayout === true,
    ),
  );
  const [pathOverride, setPathOverride] = useState<string | null>(null);
  const destinationPath = pathOverride ?? defaultPath;

  const capabilities = source?.serverConfig?.environment.capabilities;
  const canListFiles = capabilities?.ignoredFileListing === true;
  const canSearchFiles = canListFiles && capabilities?.ignoredFileSearch === true;
  const allIgnoredFiles = useEnvironmentQuery(
    project && canListFiles
      ? projectEnvironment.listIgnoredFiles({
          environmentId: project.environmentId,
          input: { cwd: project.workspaceRoot },
        })
      : null,
  );
  const [fileQuery, setFileQuery] = useState("");
  const sentFileQuery = useDebouncedValue(fileQuery.trim(), 120);
  const searching = canSearchFiles && sentFileQuery.length > 0;
  const searchedFiles = useEnvironmentQuery(
    project && searching
      ? projectEnvironment.listIgnoredFiles({
          environmentId: project.environmentId,
          input: { cwd: project.workspaceRoot, query: sentFileQuery },
        })
      : null,
  );
  const ignoredFiles = searching ? searchedFiles : allIgnoredFiles;
  const files = ignoredFiles.data?.files ?? [];
  // Keyed by path with the file kept, so picks made under one search survive the next.
  const [selected, setSelected] = useState<ReadonlyMap<string, ProjectIgnoredFile> | null>(null);
  const selectedFiles = selected ?? defaultSelection(allIgnoredFiles.data?.files ?? []);
  const copyable = files.filter((file) => file.byteLength <= COPYABLE_FILE_MAX_BYTES);
  const allCopyableSelected = copyable.every((file) => selectedFiles.has(file.path));
  const atSelectionLimit = selectedFiles.size >= COPIED_FILES_MAX_COUNT;
  const selectedBytes = [...selectedFiles.values()].reduce(
    (total, file) => total + file.byteLength,
    0,
  );

  const [error, setError] = useState<string | null>(null);

  // The project or every target can vanish while the dialog is open. Submitting
  // before the file list loads would silently skip the default .env copies.
  const unavailable =
    project === null ||
    (target === null && !boatChosen) ||
    (canListFiles && allIgnoredFiles.data === null && allIgnoredFiles.error === null);
  const toggleFile = (file: ProjectIgnoredFile, checked: boolean) => {
    const next = new Map(selectedFiles);
    if (!checked) next.delete(file.path);
    else if (!atSelectionLimit) next.set(file.path, file);
    setSelected(next);
  };
  const toggleShownFiles = () => {
    const next = new Map(selectedFiles);
    for (const file of copyable) {
      if (allCopyableSelected) next.delete(file.path);
      else if (next.size < COPIED_FILES_MAX_COUNT) next.set(file.path, file);
    }
    setSelected(next);
  };

  // Lands the user on the new machine right away; its composer shows the clone
  // and holds sends until it finishes. A draft open on the source project moves
  // over with whatever was typed in it.
  const openClonedProject = (targetRef: ScopedProjectRef) => {
    const drafts = useComposerDraftStore.getState();
    const draftId = routeDraftId as DraftId | undefined;
    const draft = draftId ? drafts.getDraftSession(draftId) : null;
    if (
      draftId &&
      draft &&
      !draft.promotedTo &&
      draft.environmentId === request.projectRef.environmentId &&
      draft.projectId === request.projectRef.projectId &&
      pastedSecretReferenceFiles(drafts.getComposerDraft(draftId)?.prompt ?? "").length === 0
    ) {
      drafts.setDraftThreadContext(draftId, {
        projectRef: targetRef,
        environmentSelection: "manual",
        loadBalancedEnvironmentId: null,
      });
      seedDraftModelSelection(draftId, targetRef);
      return;
    }
    void handleNewThread(targetRef);
  };

  // A handoff keeps the dialog open until the clone is ready to use.
  const submitAndWait = async (
    source: NonNullable<typeof project>,
    destination: { readonly environmentId: EnvironmentId; readonly label: string },
    onReady: (target: ScopedProjectRef) => void,
  ) => {
    setSubmittedTargets(targets);
    setError(null);
    // The defaults follow live machine and file lists, so a retry could pick others.
    setTargetId(destination.environmentId);
    setSelected(selectedFiles);
    const requestedId = newProjectId();
    // The clone list can arrive before the start reply.
    const releaseToastHold = holdProjectCloneToasts(
      scopeProjectRef(destination.environmentId, requestedId),
    );
    try {
      const projectId = await addProjectToMachine(
        {
          source: { environmentId: source.environmentId, cwd: source.workspaceRoot },
          subdirectory: projectSubdirectory(
            source.repositoryIdentity?.rootPath,
            source.workspaceRoot,
          ),
          target: { environmentId: destination.environmentId, label: destination.label },
          projectId: requestedId,
          title: source.title,
          remoteUrl,
          destinationPath: destinationPath.trim(),
          files: [...selectedFiles.keys()],
          base64:
            capabilities?.base64FileTransfer === true &&
            targetEnvironment?.serverConfig?.environment.capabilities.base64FileTransfer === true,
        },
        { waitUntilReady: true },
      );
      if (useRequest.getState().request === request) {
        close();
        onReady(scopeProjectRef(destination.environmentId, projectId));
      }
    } catch (cause) {
      setError(thrownErrorMessage(cause, m) ?? gt`Could not start the clone.`);
      setSubmittedTargets(null);
    }
    releaseToastHold();
  };

  // Closes at once: the composer shows the steps, so the dialog never waits on the machine.
  const submit = () => {
    if (submitting) return;
    const destination = boatChosen
      ? boatHost
        ? ({
            kind: "boat",
            hostEnvironmentId: boatHost,
            size,
            projectId: project?.environmentId === boatHost ? project.id : null,
          } as const)
        : null
      : target
        ? ({
            kind: "machine",
            environmentId: target.environmentId,
            label: target.label,
          } as const)
        : null;
    if (!project || !destination) return;
    if (destinationPath.trim().length === 0) {
      setError(
        boatChosen
          ? gt`Choose a folder on the Boat machine.`
          : target
            ? gt`Choose a folder on ${{ machine: target.label }}.`
            : gt`Choose a folder on the other machine.`,
      );
      return;
    }
    if (
      hasUnrepresentableProjectPathWhitespace(
        destinationPath.trim(),
        getEnvironmentBrowsePlatform(
          boatChosen ? "linux" : targetEnvironment?.serverConfig?.environment.platform.os,
        ),
      )
    ) {
      setError(m(projectPathWhitespaceMessage));
      return;
    }
    if (request.onReady && destination.kind === "machine") {
      void submitAndWait(project, destination, request.onReady);
      return;
    }
    const startedAt = router.state.location.href;
    startAddProjectToMachine({
      source: request.projectRef,
      title: project.title,
      // oxlint-disable-next-line t3code/no-untranslated-copy -- interpolated into the English clone banner title
      targetLabel: boatChosen ? "a new Boat machine" : targetLabel,
      destination,
      add: {
        source: { environmentId: project.environmentId, cwd: project.workspaceRoot },
        subdirectory: projectSubdirectory(
          project.repositoryIdentity?.rootPath,
          project.workspaceRoot,
        ),
        projectId: newProjectId(),
        title: project.title,
        remoteUrl,
        destinationPath: destinationPath.trim(),
        files: [...selectedFiles.keys()],
        base64:
          destination.kind === "machine" &&
          capabilities?.base64FileTransfer === true &&
          targetEnvironment?.serverConfig?.environment.capabilities.base64FileTransfer === true,
      },
      // Someone who moved on while the machine started is not pulled back to the new project.
      onStarted: (targetRef) => {
        // The composer shows the job's progress, so the clone never toasts.
        silenceProjectCloneToasts(targetRef);
        if (router.state.location.href === startedAt) openClonedProject(targetRef);
      },
    });
    close();
  };

  const selectedTarget: EnvironmentId | typeof BOAT_TARGET | null = boatChosen
    ? BOAT_TARGET
    : (target?.environmentId ?? null);
  const targetOptions: ReadonlyArray<{
    readonly value: EnvironmentId | typeof BOAT_TARGET;
    readonly label: string;
  }> = [
    ...targets.map((t) => ({ value: t.environmentId, label: t.label })),
    ...(boatHost ? [{ value: BOAT_TARGET, label: gt`New Boat machine` }] : []),
  ];

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="sm:max-w-xl">
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              <T>Add to another machine</T>
            </DialogTitle>
            <DialogDescription>
              <T>
                Clone <Var>{project?.repositoryIdentity?.displayName ?? project?.title}</Var> and
                bring the local files git does not track.
              </T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3">
              <div className="flex min-w-0 flex-col gap-1">
                <span className="flex min-w-0 items-center gap-1.5 font-medium text-sm">
                  <EnvironmentMachineIcon
                    kind={resolveEnvironmentMachineKind(source?.serverConfig ?? null)}
                    className="size-3.5 shrink-0"
                  />
                  <span className="truncate" dir={source ? textDirection(source.label) : undefined}>
                    {source?.label ?? gt`This machine`}
                  </span>
                </span>
                <span className="flex min-w-0 font-mono text-muted-foreground text-xs">
                  <MiddleTruncate value={project?.workspaceRoot ?? ""} />
                </span>
              </div>
              <div className="flex w-28 flex-col items-center gap-0.5 text-muted-foreground text-xs">
                {/* oxlint-disable-next-line t3code/no-untranslated-copy -- git command name */}
                <span>git clone</span>
                <span className="flex w-full items-center">
                  <span className="h-px flex-1 bg-border" />
                  <ArrowRightIcon className="-ms-1 size-3.5" aria-hidden />
                </span>
                <span>
                  {selectedFiles.size === 0
                    ? gt`no files`
                    : gt`${plural(
                        { count: selectedFiles.size },
                        {
                          one: part`+ ${{ count: selectedFiles.size }} file`,
                          other: part`+ ${{ count: selectedFiles.size }} files`,
                        },
                      )}`}
                </span>
              </div>
              <div className="flex min-w-0 flex-col gap-1">
                {targetOptions.length > 1 ? (
                  <Select<EnvironmentId | typeof BOAT_TARGET>
                    disabled={submitting}
                    value={selectedTarget}
                    onValueChange={(value) => {
                      if (!value) return;
                      setTargetId(value);
                      setError(null);
                    }}
                    items={targetOptions}
                  >
                    <SelectTrigger size="sm" aria-label={gt`Machine to add the project to`}>
                      <EnvironmentMachineIcon
                        kind={boatChosen ? "cloud" : (target?.machine ?? "server")}
                        className="size-3.5"
                      />
                      <SelectValue />
                    </SelectTrigger>
                    <SelectPopup>
                      {targets.map((t) => (
                        <SelectItem key={t.environmentId} value={t.environmentId}>
                          <span className="inline-flex items-center gap-1.5">
                            <EnvironmentMachineIcon kind={t.machine} className="size-3" />
                            {t.label}
                          </span>
                        </SelectItem>
                      ))}
                      {boatHost ? (
                        <SelectItem value={BOAT_TARGET}>
                          <span className="inline-flex items-center gap-1.5">
                            <EnvironmentMachineIcon kind="cloud" className="size-3" />
                            {gt`New Boat machine`}
                          </span>
                        </SelectItem>
                      ) : null}
                    </SelectPopup>
                  </Select>
                ) : (
                  <span className="flex min-w-0 items-center gap-1.5 font-medium text-sm">
                    {boatChosen || target ? (
                      <EnvironmentMachineIcon
                        kind={boatChosen ? "cloud" : (target?.machine ?? "server")}
                        className="size-3.5 shrink-0"
                      />
                    ) : null}
                    <span
                      className="truncate"
                      dir={!boatChosen && target ? textDirection(target.label) : undefined}
                    >
                      {boatChosen
                        ? gt`New Boat machine`
                        : (target?.label ?? gt`No machine available`)}
                    </span>
                  </span>
                )}
                <span className="flex min-w-0 font-mono text-muted-foreground text-xs">
                  <MiddleTruncate value={destinationPath} />
                </span>
              </div>
            </div>

            {boatChosen ? (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${id}-size`}>{gt`Machine size`}</Label>
                <Select
                  value={size}
                  onValueChange={(value) => {
                    if (value) setChosenSize(value);
                  }}
                  items={BoatSize.literals.map((value) => ({ value, label: value }))}
                >
                  <SelectTrigger id={`${id}-size`} size="sm">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectPopup>
                    {BoatSize.literals.map((value) => (
                      <SelectItem key={value} value={value}>
                        <span className="flex flex-col">
                          <span>{value}</span>
                          <span className="text-muted-foreground text-xs">
                            {boatSizeSummary(value)}
                          </span>
                        </span>
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
                <p className="text-muted-foreground text-xs">
                  {gt`${{ summary: boatSizeSummary(size) }} while it runs. It stops after ${plural(
                    { minutes: boatSettings?.idleStopMinutes ?? 5 },
                    {
                      one: part`${{ minutes: boatSettings?.idleStopMinutes ?? 5 }} idle minute`,
                      other: part`${{ minutes: boatSettings?.idleStopMinutes ?? 5 }} idle minutes`,
                    },
                  )} and wakes when you open its thread.`}
                </p>
              </div>
            ) : null}

            <div className="flex flex-col gap-1.5">
              <Label>
                <T>Clone over</T>
              </Label>
              {sshUrl && httpsUrl ? (
                <ToggleGroup
                  disabled={submitting}
                  aria-label={gt`Clone protocol`}
                  value={protocol ? [protocol] : []}
                  onValueChange={(next) => {
                    const value = next[0];
                    if (value !== "ssh" && value !== "https") return;
                    setProtocol(value);
                    setError(null);
                  }}
                >
                  <Toggle value="ssh">SSH</Toggle>
                  <Toggle value="https">HTTPS</Toggle>
                </ToggleGroup>
              ) : null}
              <span className="truncate font-mono text-muted-foreground text-xs">{remoteUrl}</span>
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${id}-path`}>
                {boatChosen
                  ? gt`Folder on the Boat machine`
                  : target
                    ? gt`Folder on ${{ machine: target.label }}`
                    : gt`Folder on the other machine`}
              </Label>
              <Input
                id={`${id}-path`}
                dir="ltr"
                value={destinationPath}
                readOnly={submitting}
                onChange={(event) => {
                  setPathOverride(resolvePastedPath(destinationPath, event.target.value));
                  setError(null);
                }}
                spellCheck={false}
                autoComplete="off"
              />
            </div>

            {canListFiles ? (
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center gap-2">
                  <Label className="flex-1">
                    <T>Copy ignored files</T>
                  </Label>
                  {copyable.length > 0 ? (
                    <>
                      <span className="text-muted-foreground text-xs">
                        {gt`${{ selected: selectedFiles.size }} of ${{ total: allIgnoredFiles.data?.files.length ?? 0 }}`}
                        {selectedBytes > 0 ? ` · ${formatBytes(selectedBytes)}` : ""}
                      </span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        disabled={submitting}
                        onClick={toggleShownFiles}
                      >
                        {allCopyableSelected
                          ? gt({ context: "select no files" })`None`
                          : gt({ context: "select all files" })`All`}
                      </Button>
                    </>
                  ) : null}
                </div>
                {canSearchFiles && (allIgnoredFiles.data?.truncated || fileQuery.length > 0) ? (
                  // Native search inputs clear on Escape even during IME composition.
                  <Input
                    dir="ltr"
                    size="sm"
                    type="text"
                    role="searchbox"
                    enterKeyHint="search"
                    aria-label={gt`Search ignored files`}
                    placeholder={gt`Search ignored files`}
                    value={fileQuery}
                    maxLength={256}
                    onChange={(event) => setFileQuery(event.target.value)}
                    onKeyDown={(event) => {
                      // Enter would otherwise submit the clone.
                      if (event.key === "Enter") event.preventDefault();
                      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                      if (event.key === "Escape" && (fileQuery || event.repeat)) {
                        event.preventDefault();
                        event.stopPropagation();
                        setFileQuery("");
                      }
                    }}
                    spellCheck={false}
                    autoComplete="off"
                  />
                ) : null}
                {ignoredFiles.error ? (
                  <p
                    key="ignored-files-error"
                    role="alert"
                    className="text-destructive-foreground text-xs"
                  >
                    {ignoredFiles.error}
                  </p>
                ) : files.length === 0 ? (
                  <p className="text-muted-foreground text-xs">
                    {!ignoredFiles.isSuccess
                      ? gt`Finding ignored files…`
                      : searching
                        ? gt`No ignored files match.`
                        : gt`No ignored files to copy.`}
                  </p>
                ) : (
                  <div className="max-h-52 overflow-y-auto rounded-md border">
                    {files.map((file) => (
                      <IgnoredFileRow
                        key={file.path}
                        file={file}
                        checked={selectedFiles.has(file.path)}
                        disabled={submitting || (atSelectionLimit && !selectedFiles.has(file.path))}
                        onCheckedChange={(checked) => toggleFile(file, checked)}
                      />
                    ))}
                  </div>
                )}
                {ignoredFiles.data?.truncated ? (
                  <p className="text-muted-foreground text-xs">
                    {canSearchFiles
                      ? gt`${plural(
                          { count: files.length },
                          {
                            one: part`Showing the first ${{ count: files.length }} files. Search to find the rest.`,
                            other: part`Showing the first ${{ count: files.length }} files. Search to find the rest.`,
                          },
                        )}`
                      : gt`${plural(
                          { count: files.length },
                          {
                            one: part`Showing the first ${{ count: files.length }} files.`,
                            other: part`Showing the first ${{ count: files.length }} files.`,
                          },
                        )}`}
                  </p>
                ) : null}
                <p className="text-muted-foreground text-xs">
                  <T>
                    Files are copied after the clone finishes. Folders git ignores whole, like
                    node_modules, are left out.
                  </T>
                </p>
              </div>
            ) : null}

            {error ? (
              <p role="alert" className="text-destructive-foreground text-sm">
                {error}
              </p>
            ) : null}
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close}>
              <T>Cancel</T>
            </Button>
            <Button type="submit" disabled={unavailable || submitting}>
              {submitting
                ? gt`Starting…`
                : boatChosen
                  ? gt`Start ${{ size }} machine`
                  : target
                    ? gt`Clone to ${{ machine: target.label }}`
                    : gt`Clone to machine`}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

function boatSizeSummary(size: BoatSize) {
  const details = BOAT_SIZE_DETAILS[size];
  return [details.specs, details.hourlyPrice, details.note].filter(Boolean).join(" · ");
}

function defaultSelection(
  files: readonly ProjectIgnoredFile[],
): ReadonlyMap<string, ProjectIgnoredFile> {
  return new Map(
    files
      .filter(
        (file) => file.byteLength <= COPYABLE_FILE_MAX_BYTES && isDefaultCopiedFile(file.path),
      )
      .map((file) => [file.path, file]),
  );
}

function IgnoredFileRow({
  file,
  checked,
  disabled,
  onCheckedChange,
}: {
  file: ProjectIgnoredFile;
  checked: boolean;
  disabled: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  const gt = useGT();
  const tooLarge = file.byteLength > COPYABLE_FILE_MAX_BYTES;
  return (
    <label className="flex cursor-pointer items-center gap-2 px-2.5 py-1.5 text-sm not-last:border-b has-disabled:cursor-not-allowed has-disabled:opacity-64">
      <Checkbox
        checked={checked}
        disabled={tooLarge || disabled}
        onCheckedChange={onCheckedChange}
      />
      <span className="min-w-0 flex-1 truncate font-mono text-xs">{file.path}</span>
      <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
        {tooLarge ? gt`Over 1 MB` : formatBytes(file.byteLength)}
      </span>
    </label>
  );
}
