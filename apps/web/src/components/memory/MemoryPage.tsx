import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  MemoryObservation,
  MemoryObservationPage,
  MemoryOverview,
} from "@t3tools/contracts/memory";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { part, plural, T, useGT, Var } from "gt-react";
import { NetworkIcon, SearchIcon } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import { isElectron } from "../../env";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { useMemoryEnvironments, usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { useDebouncedValue } from "../../state/queries";
import { serverEnvironment } from "../../state/server";
import { Button, InlineButton } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { Input } from "../ui/input";
import { RefreshIcon } from "../ui/refresh-icon";
import { ScrollArea } from "../ui/scroll-area";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SidebarInset } from "../ui/sidebar";
import { Skeleton } from "../ui/skeleton";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../WorkspaceBreadcrumb";
import { WorkspacePageContainer } from "../WorkspacePageContainer";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { MemoryDetailAside, MemoryDetailSheet } from "./MemoryDetailSheet";
import { MemoryFacts, MemoryLink, memoryTimeLabel, memoryTypeLabel } from "./memoryParts";
import { MemoryActivity } from "./MemoryActivity";
import { MemoryBrainMap, MemoryState } from "./MemoryBrainMap";
import { MemoryConflictsButton } from "./MemoryConflicts";
import { MemoryHealthButton } from "./MemoryHealthButton";
import { MemoryObsidianExport } from "./MemoryObsidianExport";
import { MemoryScopeSentence } from "./MemoryScopeSentence";
import {
  buildMemoryGraph,
  type MemoryGraphNode,
  relationsInProject,
  sessionSummaryPreview,
  withOlderMemories,
} from "./memoryModel";

// Engram does not announce changes, so an open page reads it again on this interval.
const OVERVIEW_REFRESH_MS = 30_000;
const ALL = "all";
// Keep the initial Explore list short even when the overview contains thousands of memories.
const LIST_LIMIT = 12;

/** What the agents on an environment remember, read from Engram. */
export function MemoryPage() {
  const gt = useGT();
  const search = useSearch({ from: "/memory" });
  const navigate = useNavigate({ from: "/memory" });
  const environments = useMemoryEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const environment =
    environments.find((entry) => entry.environmentId === search.environmentId) ??
    environments.find((entry) => entry.environmentId === primaryEnvironmentId) ??
    environments[0] ??
    null;
  const environmentId = environment?.environmentId ?? null;
  const overview = useEnvironmentQuery(
    environmentId === null ? null : serverEnvironment.memoryOverview({ environmentId, input: {} }),
  );
  // Engram's project name, or null for every project; kept in the URL like other page scopes.
  const projectName = search.project ?? null;
  // Wide screens read a memory beside the map, so the open one stays in view; narrow ones use a sheet.
  const sideBySide = useMediaQuery("xl");

  // The open memory lives in the URL so it can be linked, but reading one is not a step to go back
  // through: Back leaves the page instead of retracing every memory opened.
  const openMemory = (id: number) =>
    void navigate({ search: (previous) => ({ ...previous, memory: id }), replace: true });
  const closeMemory = () =>
    void navigate({ search: ({ memory: _memory, ...previous }) => previous, replace: true });

  const asideOpen = sideBySide && search.memory !== undefined;
  const dismissAside = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.repeat)
      return;
    event.preventDefault();
    closeMemory();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- let popups handle Escape on document before the non-modal aside
  useEffect(() => {
    if (!asideOpen) return;
    window.addEventListener("keydown", dismissAside);
    return () => window.removeEventListener("keydown", dismissAside);
  }, [asideOpen]);

  const { refresh } = overview;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- interval that re-reads Engram while the page is open and visible
  useEffect(() => {
    if (environmentId === null) return;
    const interval = window.setInterval(() => {
      if (document.visibilityState === "visible") refresh();
    }, OVERVIEW_REFRESH_MS);
    return () => window.clearInterval(interval);
  }, [environmentId, refresh]);

  const newest = overview.data;
  const archive = useEnvironmentQuery(
    environmentId !== null && newest?.nextCursor
      ? serverEnvironment.memoryArchive({ environmentId, input: { cursor: newest.nextCursor } })
      : null,
  );
  // Each new memory moves the archive's boundary, so its query starts over. What was loaded stays
  // on the page until the new answer arrives.
  const [loaded, setLoaded] = useState<{
    readonly environmentId: EnvironmentId;
    readonly archive: MemoryObservationPage;
    readonly observations: readonly MemoryObservation[];
  } | null>(null);
  if (environmentId !== null && newest && archive.data && loaded?.archive !== archive.data) {
    setLoaded({
      environmentId,
      archive: archive.data,
      observations: [...newest.observations, ...archive.data.observations],
    });
  }
  const older =
    archive.data?.observations ??
    (loaded?.environmentId === environmentId ? loaded.observations : null);
  const data =
    newest?.nextCursor && older
      ? {
          ...newest,
          observations: withOlderMemories(newest.observations, older),
          observationsTruncated: false,
        }
      : newest;
  const running = data?.status.state === "running";
  const relations = data ? relationsInProject(data.observations, data.relations, projectName) : [];

  const [browsing, setBrowsing] = useState(false);
  const explore = browsing || Boolean(search.q);
  const topbar = (
    <div className="flex w-full min-w-0 flex-wrap items-center gap-x-3 gap-y-1 py-2">
      <WorkspaceBreadcrumb ariaLabel={gt`Memory breadcrumb`} className="min-w-0">
        <WorkspaceBreadcrumbItem>
          <h1>
            <T context="title of the page showing what agents remember">Memory</T>
          </h1>
        </WorkspaceBreadcrumbItem>
      </WorkspaceBreadcrumb>
      <div className="ms-auto flex items-center gap-1">
        {running && environment ? (
          <MemoryConflictsButton
            environmentId={environment.environmentId}
            relations={relations}
            observations={data.observations}
            onOpenMemory={openMemory}
            onJudged={refresh}
          />
        ) : null}
        <Button
          onClick={() => {
            refresh();
            if (newest?.nextCursor) archive.refresh();
          }}
          aria-label={gt`Refresh memory`}
          aria-busy={overview.isPending}
          disabled={environmentId === null || overview.isPending}
          size="icon-sm"
          variant="ghost"
        >
          <RefreshIcon size="sm" refreshing={overview.isPending} />
        </Button>
      </div>
    </div>
  );

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none isolate">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background text-foreground">
        <WorkspacePageHeader electron={isElectron} className="h-auto">
          {topbar}
        </WorkspacePageHeader>
        <div className="flex min-h-0 flex-1">
          <ScrollArea className="min-h-0 flex-1">
            <WorkspacePageContainer width="expanded" className="max-w-[100rem] gap-4 pb-6">
              {environment ? (
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <MemoryScopeSentence
                    local={environmentId === primaryEnvironmentId}
                    environmentIds={environments.map((entry) => entry.environmentId)}
                    environmentId={environment.environmentId}
                    onEnvironmentChange={(next) =>
                      void navigate({ search: () => ({ environmentId: next }) })
                    }
                    projects={running ? data.projects : []}
                    project={projectName}
                    onProjectChange={(next) =>
                      void navigate({
                        search: ({ project: _project, memory: _memory, ...previous }) =>
                          next === null ? previous : { ...previous, project: next },
                      })
                    }
                  />
                  {running && data.observations.length > 0 ? (
                    <ToggleGroup
                      aria-label={gt`Memory view`}
                      variant="segmented"
                      value={[explore ? "explore" : "map"]}
                      onValueChange={(values) => {
                        if (values[0] === "explore") setBrowsing(true);
                        if (values[0] === "map") {
                          setBrowsing(false);
                          if (search.q)
                            void navigate({
                              search: ({ q: _q, ...previous }) => previous,
                              replace: true,
                            });
                        }
                      }}
                    >
                      <Toggle value="map">
                        <NetworkIcon aria-hidden />
                        <T>Map</T>
                      </Toggle>
                      <Toggle value="explore">
                        <SearchIcon aria-hidden />
                        <T>Explore</T>
                      </Toggle>
                    </ToggleGroup>
                  ) : null}
                </div>
              ) : null}
              {archive.error ? (
                <div role="alert" className="flex items-center gap-2 text-sm">
                  <T>Could not load older memories.</T>
                  <InlineButton onClick={archive.refresh}>
                    <T>Try again</T>
                  </InlineButton>
                </div>
              ) : archive.isPending && !older ? (
                <div role="status" className="text-sm">
                  <T>Loading older memories…</T>
                </div>
              ) : null}
              {environmentId === null ? (
                <MemoryEmpty
                  title={gt`No environment reads memory`}
                  description={gt`Connect an environment running a T3 Code server that can read Engram.`}
                />
              ) : overview.error && !data ? (
                <MemoryEmpty title={gt`Memory could not be read`} description={overview.error} />
              ) : !data ? (
                <MemorySkeleton />
              ) : data.status.state === "not-installed" ? (
                <MemoryEmpty
                  title={gt`Engram is not installed`}
                  description={
                    <T>
                      Engram gives agents a memory that lasts between sessions. Install it with
                      Gentle AI in{" "}
                      <InlineButton render={<Link to="/settings/gentle-ai" />}>
                        Settings
                      </InlineButton>
                      .
                    </T>
                  }
                />
              ) : data.status.state === "unreachable" ? (
                <MemoryEmpty
                  title={gt`Engram is not answering`}
                  description={
                    data.status.problem ?? gt`Its server on this environment could not be started.`
                  }
                />
              ) : (
                <MemoryContent
                  key={JSON.stringify([environmentId, projectName, search.q])}
                  explore={explore}
                  environmentId={environmentId}
                  overview={data}
                  project={projectName}
                  initialQuery={search.q ?? ""}
                  selectedMemoryId={search.memory ?? null}
                  onOpenMemory={openMemory}
                  onCloseMemory={closeMemory}
                />
              )}
              {running && environment ? (
                <footer className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                  <div className="me-auto">
                    <MemoryActivity
                      activity={data.activity}
                      project={projectName}
                      now={overview.dataUpdatedAt}
                    />
                  </div>
                  <MemoryHealthButton
                    environmentId={environment.environmentId}
                    version={data.status.version}
                  />

                  <MemoryObsidianExport
                    environmentId={environment.environmentId}
                    environmentLabel={environment.environmentLabel}
                    local={environment.environmentId === primaryEnvironmentId}
                    project={projectName}
                  />
                </footer>
              ) : null}
            </WorkspacePageContainer>
          </ScrollArea>
          {asideOpen && environmentId !== null ? (
            <MemoryDetailAside
              key={search.memory}
              environmentId={environmentId}
              memoryId={search.memory}
              overview={data}
              onOpenMemory={openMemory}
              onJudged={refresh}
              onClose={closeMemory}
            />
          ) : null}
        </div>
      </div>
      {!sideBySide && environmentId !== null ? (
        <MemoryDetailSheet
          environmentId={environmentId}
          memoryId={search.memory ?? null}
          overview={data}
          onOpenMemory={openMemory}
          onJudged={refresh}
          onClose={closeMemory}
        />
      ) : null}
    </SidebarInset>
  );
}

function MemoryContent(props: {
  readonly environmentId: EnvironmentId;
  readonly overview: MemoryOverview;
  readonly project: string | null;
  readonly initialQuery: string;
  readonly explore: boolean;
  readonly selectedMemoryId: number | null;
  readonly onOpenMemory: (id: number) => void;
  readonly onCloseMemory: () => void;
}) {
  const gt = useGT();
  const { overview, project } = props;
  const observations =
    project === null
      ? overview.observations
      : overview.observations.filter((entry) => entry.project === project);
  // Sessions that saved nothing and left no summary, such as short subagent runs, say nothing.
  const sessions = overview.sessions.filter(
    (entry) =>
      (project === null || entry.project === project) &&
      (entry.summary !== null || entry.observationCount > 0),
  );

  if (overview.observations.length === 0) {
    return (
      <MemoryEmpty
        title={gt`Nothing remembered yet`}
        description={gt`Agents save decisions, fixes and what they learn here as they work.`}
      />
    );
  }
  const graph = buildMemoryGraph(observations, overview.relations, null);
  if (!props.explore) {
    if (graph.nodes.length === 0 && overview.nextCursor && overview.observationsTruncated) {
      return null;
    }
    return graph.nodes.length === 0 ? (
      <MemoryEmpty
        title={gt`No recent memories in this project`}
        description={gt`Open Explore to search older memories, or choose another project.`}
      />
    ) : (
      <div className="@container">
        <MemoryBrainMap
          graph={graph}
          windowSize={overview.observationsTruncated ? overview.observations.length : null}
          environmentId={props.environmentId}
          relations={overview.relations}
          sessions={sessions}
          selectedMemoryId={props.selectedMemoryId}
          onSelectMemory={(id) => {
            if (id !== null && id !== props.selectedMemoryId) props.onOpenMemory(id);
            else if (props.selectedMemoryId !== null) props.onCloseMemory();
          }}
        />
      </div>
    );
  }
  return (
    <div className="@container flex flex-col gap-5">
      {overview.observationsTruncated ? (
        <p className="text-xs text-muted-foreground">
          <T>
            The page holds the newest <Var>{overview.observations.length.toLocaleString()}</Var>{" "}
            memories. Search reaches all of them.
          </T>
        </p>
      ) : null}
      <div className="grid gap-8 @3xl:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
        <MemorySearch
          environmentId={props.environmentId}
          project={project}
          newest={observations}
          mapNodes={graph.nodes}
          types={[...new Set(overview.observations.map((entry) => entry.type))].toSorted()}
          initialQuery={props.initialQuery}
          onOpenMemory={props.onOpenMemory}
        />
        <div className="flex min-w-0 flex-col gap-8">
          <section className="flex min-w-0 flex-col gap-3">
            <h2 className="text-sm font-medium">
              <T>Recent sessions</T>
            </h2>
            {sessions.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                <T>No sessions yet.</T>
              </p>
            ) : (
              <ul className="flex flex-col divide-y">
                {sessions.slice(0, LIST_LIMIT).map((session) => (
                  <li key={session.id} className="flex flex-col gap-1 py-3 first:pt-0">
                    <div className="flex items-baseline justify-between gap-3 text-xs text-muted-foreground">
                      <span className="truncate">{session.project ?? gt`No project`}</span>
                      <span className="shrink-0 tabular-nums">
                        {memoryTimeLabel(session.startedAt)}
                      </span>
                    </div>
                    <SessionSummary
                      summary={session.summary}
                      summaryMemoryId={session.summaryMemoryId ?? null}
                      observationCount={session.observationCount}
                      onOpenMemory={props.onOpenMemory}
                    />
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

function MemorySearch(props: {
  readonly environmentId: EnvironmentId;
  readonly project: string | null;
  // Newest first.
  readonly newest: ReadonlyArray<MemoryObservation>;
  readonly mapNodes: readonly MemoryGraphNode[];
  readonly types: ReadonlyArray<string>;
  readonly initialQuery: string;
  readonly onOpenMemory: (id: number) => void;
}) {
  const gt = useGT();
  const [text, setText] = useState(props.initialQuery);
  const query = useDebouncedValue(text.trim(), 250);
  const [type, setType] = useState<string>(ALL);
  const results = useEnvironmentQuery(
    query === ""
      ? null
      : serverEnvironment.memorySearch({
          environmentId: props.environmentId,
          input: {
            query,
            ...(props.project === null ? {} : { project: props.project }),
            ...(type === ALL ? {} : { type }),
          },
        }),
  );
  const [limit, setLimit] = useState(LIST_LIMIT);
  const matches = props.newest.filter((entry) => type === ALL || entry.type === type);
  const newest = matches.slice(0, limit);
  const anyType = gt`Any type`;
  const nodes = new Map(props.mapNodes.map((node) => [node.observation.id, node]));

  return (
    <section className="flex min-w-0 flex-col gap-3">
      <h2 className="text-sm font-medium">
        <T>Memories</T>
      </h2>
      <div className="flex flex-col gap-2 @sm:flex-row @sm:items-center">
        <Input
          type="search"
          aria-label={gt`Search memory`}
          placeholder={gt`Search memory`}
          value={text}
          onValueChange={setText}
        />
        <Select value={type} onValueChange={(value) => setType(value ?? ALL)}>
          <SelectTrigger
            aria-label={gt`Memory type`}
            className="min-w-0 shrink-0 @sm:w-auto @sm:max-w-1/2"
          >
            <SelectValue>{type === ALL ? anyType : memoryTypeLabel(type)}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            <SelectItem value={ALL}>{anyType}</SelectItem>
            {props.types.map((entry) => (
              <SelectItem key={entry} value={entry}>
                {memoryTypeLabel(entry)}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </div>
      {query === "" ? (
        newest.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            <T>No memories of this kind yet.</T>
          </p>
        ) : (
          <>
            <ul className="flex flex-col divide-y">
              {newest.map((observation) => (
                <li key={observation.id} className="flex flex-col gap-1 py-3 first:pt-0">
                  <MemoryLink observation={observation} onOpen={props.onOpenMemory} />
                  <MemoryState node={nodes.get(observation.id)} />
                  <MemoryFacts observation={observation} className="text-xs" />
                </li>
              ))}
            </ul>
            {limit < matches.length ? (
              <Button size="sm" variant="outline" onClick={() => setLimit(limit + 50)}>
                <T>Show more</T>
              </Button>
            ) : null}
          </>
        )
      ) : results.error ? (
        <p className="text-sm text-destructive-foreground">{results.error}</p>
      ) : !results.data ? (
        <Skeleton className="h-16 w-full" />
      ) : results.data.results.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          <T>
            Nothing matches “<Var>{query}</Var>”.
          </T>
        </p>
      ) : (
        <ul className="flex flex-col divide-y">
          {results.data.results.map((result) => (
            <li key={result.observation.id} className="flex flex-col gap-1 py-3 first:pt-0">
              <MemoryLink observation={result.observation} onOpen={props.onOpenMemory} />
              <p className="line-clamp-2 text-sm text-muted-foreground">{result.snippet}</p>
              <MemoryState node={nodes.get(result.observation.id)} />
              <MemoryFacts observation={result.observation} className="text-xs" />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** A session's summary in brief, opening the summary memory in full when there is one. */
function SessionSummary(props: {
  readonly summary: string | null;
  readonly summaryMemoryId: number | null;
  readonly observationCount: number;
  readonly onOpenMemory: (id: number) => void;
}) {
  const gt = useGT();
  const preview = props.summary === null ? "" : sessionSummaryPreview(props.summary);
  if (preview === "") {
    return (
      <p className="text-sm text-muted-foreground">
        {gt`No summary · ${plural(
          { count: props.observationCount },
          {
            one: part`${{ count: props.observationCount }} memory`,
            other: part`${{ count: props.observationCount }} memories`,
          },
        )}`}
      </p>
    );
  }
  const { summaryMemoryId } = props;
  return summaryMemoryId === null ? (
    <p className="line-clamp-4 text-sm">{preview}</p>
  ) : (
    <button
      type="button"
      className="line-clamp-4 cursor-pointer text-start text-sm underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
      onClick={() => props.onOpenMemory(summaryMemoryId)}
    >
      {preview}
    </button>
  );
}

function MemoryEmpty(props: { readonly title: string; readonly description: React.ReactNode }) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>{props.title}</EmptyTitle>
        <EmptyDescription>{props.description}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

function MemorySkeleton() {
  return (
    <div className="flex flex-col gap-6">
      <div className="flex gap-10">
        <Skeleton className="h-12 w-24" />
        <Skeleton className="h-12 w-24" />
        <Skeleton className="h-12 w-24" />
      </div>
      <Skeleton className="h-80 w-full" />
    </div>
  );
}
