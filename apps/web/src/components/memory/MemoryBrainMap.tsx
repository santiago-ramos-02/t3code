import type { EnvironmentId, MemoryRelation, MemorySession } from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import { ArrowUpRightIcon, TriangleAlertIcon } from "lucide-react";
import { useId, useState } from "react";

import { useEnvironmentQuery } from "../../state/query";
import { useDebouncedValue } from "../../state/queries";
import { serverEnvironment } from "../../state/server";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { MemoryTimeline } from "./MemoryTimeline";
import { brainDrawing, memoryColor, memoryRegions } from "./memoryClusters";
import { brainFolds, hemisphere, layoutMemoryGraph } from "./memoryLayout";
import { memoryTypeLabel } from "./memoryParts";
import { memoryHistory } from "./memoryHistory";
import {
  memoryContentForDisplay,
  sessionSummaryPreview,
  type MemoryGraph,
  type MemoryGraphNode,
} from "./memoryModel";

export function MemoryBrainMap(props: {
  readonly graph: MemoryGraph;
  readonly windowSize: number | null;
  readonly environmentId: EnvironmentId;
  readonly relations: readonly MemoryRelation[];
  readonly sessions: readonly MemorySession[];
  readonly selectedMemoryId: number | null;
  readonly onOpenMemory: (id: number) => void;
}) {
  const [cursor, setCursor] = useState<number | null>(null);
  const [choice, setChoice] = useState<string | null>(null);
  const [highlight, setHighlight] = useState<string | null>(null);
  const history = memoryHistory(props.graph, props.relations);
  const last = history.times.length - 1;
  const index =
    cursor === null
      ? last
      : Math.max(
          0,
          history.times.findLastIndex((time) => time <= cursor),
        );
  const time = index === last ? null : (history.times[index] ?? null);
  const graph = history.through(time);
  const changed = history.changedAt(time);
  const event = graph.nodes.find((node) => changed.has(node.id));
  const layout = layoutMemoryGraph(props.graph);
  const groups = memoryRegions(graph.nodes);
  const kinds = [...groups].toSorted(([a], [b]) => a.localeCompare(b));
  const selected = graph.nodes.find((node) => node.observation.id === props.selectedMemoryId);
  const active =
    choice && groups.has(choice)
      ? choice
      : (event?.group ??
        selected?.group ??
        graph.nodes.find((node) => !node.conflicted && !node.superseded)?.group ??
        graph.nodes[0]?.group);
  const members = active ? (groups.get(active) ?? []) : [];
  const focus =
    highlight && graph.nodes.some((node) => node.id === highlight) ? highlight : selected?.id;
  const examples = members.filter((node) => !node.superseded && !node.conflicted);
  const shown = new Map<string, MemoryGraphNode>();
  const first = event && examples.includes(event) ? event : examples[0];
  if (first) shown.set(first.observation.title.trim().toLowerCase(), first);
  for (const node of examples.length ? examples : members) {
    const key = node.observation.title.trim().toLowerCase();
    if (!shown.has(key)) shown.set(key, node);
    if (shown.size === 3) break;
  }
  const featured = first?.observation;
  const featuredId = useDebouncedValue(featured?.id, 250);
  const detail = useEnvironmentQuery(
    featuredId === undefined || featuredId !== featured?.id || featured.type === "session_summary"
      ? null
      : serverEnvironment.memoryObservation({
          environmentId: props.environmentId,
          input: { id: featuredId },
        }),
  );
  const excerpt =
    detail.data && detail.data.observation.id === featured?.id
      ? sessionSummaryPreview(memoryContentForDisplay(detail.data.content)).replace(
          /^(What|Decision|Learned|Context):\s*/i,
          "",
        )
      : "";
  const summaries = new Map(
    props.sessions.map((session) => [session.summaryMemoryId, session.summary]),
  );
  const sessions = new Set(members.map((node) => node.observation.sessionId));
  const gt = useGT();
  const stories = new Map([
    [
      "preference",
      {
        title: gt`How you work`,
        description: gt`Agents can follow your preferences and reuse decisions you’ve already made.`,
      },
    ],
    [
      "decision",
      {
        title: gt`Why you chose it`,
        description: gt`Agents can check the reasoning behind a decision before proposing a change.`,
      },
    ],
    [
      "architecture",
      {
        title: gt`How the pieces fit`,
        description: gt`Agents can check where a feature belongs and which boundaries to keep.`,
      },
    ],
    [
      "bugfix",
      {
        title: gt`Fixes worth reusing`,
        description: gt`Agents can compare a new failure with past bugs and see what fixed them.`,
      },
    ],
    [
      "pattern",
      {
        title: gt`Patterns to follow`,
        description: gt`Agents can find an established approach before writing new code.`,
      },
    ],
    [
      "config",
      {
        title: gt`How it runs`,
        description: gt`Agents can look up the settings and commands that worked for this project.`,
      },
    ],
    [
      "discovery",
      {
        title: gt`What agents discovered`,
        description: gt`Agents can check earlier fixes and discoveries before investigating a problem again.`,
      },
    ],
    [
      "learning",
      {
        title: gt`Lessons learned`,
        description: gt`Agents can reuse lessons from past attempts and avoid repeating mistakes.`,
      },
    ],
    [
      "passive",
      {
        title: gt`Context from past work`,
        description: gt`Agents can revisit details captured while you worked.`,
      },
    ],
    [
      "session_summary",
      {
        title: gt`Where you left off`,
        description: gt`Agents can pick up unfinished work by reading summaries from past sessions.`,
      },
    ],
    [
      "manual",
      {
        title: gt`Your notes`,
        description: gt`Agents can refer to instructions you saved for later.`,
      },
    ],
  ]);
  const story = stories.get(active ?? "") ?? {
    title: gt`What else you saved`,
    description: gt`Agents can look up project notes when a new task needs context.`,
  };

  return (
    <section className="grid min-w-0 items-center gap-x-6 gap-y-3 @3xl:grid-cols-[minmax(0,1fr)_minmax(15rem,28%)] @5xl:grid-cols-[minmax(9rem,16%)_minmax(0,1fr)_minmax(16rem,27%)]">
      <div className="row-start-3 min-w-0 @3xl:hidden">
        <Select value={active ?? null} onValueChange={setChoice}>
          <SelectTrigger aria-label={gt`Memory type`} className="w-full">
            <SelectValue>
              {active ? (
                <span className="flex min-w-0 items-center gap-2">
                  <span
                    className="size-2.5 shrink-0 rounded-full"
                    style={{ backgroundColor: memoryColor(active) }}
                  />
                  <span className="truncate">{memoryTypeLabel(active)}</span>
                  <span className="tabular-nums">{members.length}</span>
                </span>
              ) : null}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup align="start" alignItemWithTrigger={false}>
            {kinds.map(([kind, nodes]) => (
              <SelectItem key={kind} value={kind}>
                <span className="flex min-w-0 items-center gap-2">
                  <span
                    className="size-2.5 shrink-0 rounded-full"
                    style={{ backgroundColor: memoryColor(kind) }}
                  />
                  <span className="truncate">{memoryTypeLabel(kind)}</span>
                  <span className="ms-auto text-xs tabular-nums">{nodes.length}</span>
                </span>
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </div>
      <div
        className="hidden min-w-0 flex-wrap gap-x-3 gap-y-1 overflow-y-auto py-1 @3xl:col-span-2 @3xl:row-start-2 @3xl:flex @3xl:max-h-40 @5xl:col-span-1 @5xl:row-start-1 @5xl:grid @5xl:max-h-[55dvh] @5xl:gap-y-0.5"
        role="group"
        aria-label={gt`Memory type`}
      >
        {kinds.map(([kind, nodes]) => (
          <button
            key={kind}
            type="button"
            aria-pressed={active === kind}
            onClick={() => setChoice(kind)}
            className="flex min-w-0 cursor-pointer items-center gap-2 rounded-sm px-1 py-1.5 text-start text-xs text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring aria-pressed:font-semibold aria-pressed:text-foreground @5xl:text-sm"
          >
            <span
              className="size-2.5 shrink-0 rounded-full in-aria-pressed:ring-1 in-aria-pressed:ring-inset in-aria-pressed:ring-foreground"
              style={{ backgroundColor: memoryColor(kind) }}
            />
            <span className="truncate">{memoryTypeLabel(kind)}</span>
            <span className="ms-auto text-xs tabular-nums">{nodes.length}</span>
          </button>
        ))}
      </div>
      <MemoryPlot
        graph={graph}
        layout={layout}
        focus={focus}
        changed={changed}
        active={active}
        onSelectKind={setChoice}
        onOpenMemory={(node) => {
          setChoice(node.group);
          props.onOpenMemory(node.observation.id);
        }}
      />
      {active ? (
        <div className="row-start-4 flex min-w-0 flex-col gap-3 @3xl:col-start-2 @3xl:row-start-1 @5xl:col-start-3">
          <h2 className="text-balance text-2xl font-semibold leading-tight tracking-tight @4xl:text-3xl">
            {story.title}
          </h2>
          <p className="text-sm leading-relaxed">{story.description}</p>
          <div className="flex items-center gap-2 text-xs text-muted-foreground tabular-nums">
            <span
              className="size-2 rounded-full"
              style={{ backgroundColor: memoryColor(active) }}
            />
            <T>
              Memories <Var>{members.length}</Var> · Sessions <Var>{sessions.size}</Var>
            </T>
          </div>
          <ul className="divide-y">
            {[...shown.values()].map((node) => {
              const observation = node.observation;
              const summary = summaries.get(observation.id);
              return (
                <li key={node.id}>
                  <button
                    type="button"
                    className="group flex w-full cursor-pointer items-start gap-2 py-3 text-start text-sm leading-snug focus-visible:outline-2 focus-visible:outline-ring"
                    onPointerEnter={() => setHighlight(node.id)}
                    onPointerLeave={() => setHighlight(null)}
                    onFocus={() => setHighlight(node.id)}
                    onBlur={() => setHighlight(null)}
                    onClick={() => props.onOpenMemory(observation.id)}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="line-clamp-2 font-medium wrap-anywhere underline-offset-3 group-hover:underline">
                        {(summary && sessionSummaryPreview(summary)) || observation.title}
                      </span>
                      {featured?.id === observation.id &&
                      excerpt &&
                      excerpt !== observation.title ? (
                        <span className="mt-1 line-clamp-3 text-sm leading-relaxed wrap-anywhere">
                          {excerpt}
                        </span>
                      ) : null}
                      <MemoryState node={node} />
                      {observation.project ? (
                        <span className="mt-1 block truncate text-xs text-muted-foreground">
                          {observation.project}
                        </span>
                      ) : null}
                    </span>
                    <ArrowUpRightIcon
                      aria-hidden
                      className="mt-0.5 size-4 shrink-0 text-muted-foreground group-hover:text-foreground"
                    />
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
      <div className="row-start-2 @3xl:col-span-2 @3xl:row-start-3 @5xl:col-span-3 @5xl:row-start-2">
        <MemoryTimeline
          times={history.times}
          count={graph.nodes.length}
          index={index}
          onChange={(time) => {
            setChoice(null);
            setCursor(time);
          }}
          windowSize={props.windowSize}
        />
      </div>
    </section>
  );
}

function MemoryPlot(props: {
  readonly graph: MemoryGraph;
  readonly layout: ReturnType<typeof layoutMemoryGraph>;
  readonly focus: string | undefined;
  readonly changed: ReadonlySet<string>;
  readonly active: string | undefined;
  readonly onSelectKind: (kind: string) => void;
  readonly onOpenMemory: (node: MemoryGraphNode) => void;
}) {
  const gt = useGT();
  const [hover, setHover] = useState<string | null>(null);
  const { graph, layout } = props;
  const hovered = graph.nodes.find((node) => node.id === hover);
  const point = hovered && layout.positions.get(hovered.id);
  const focus = hovered?.id ?? props.focus;
  const { paths, dots, rings } = brainDrawing(graph, layout.positions, focus, props.changed);
  const id = useId();
  const present = new Set(graph.nodes.map((node) => node.group));
  const active = hovered?.group ?? props.active;

  const nearest = (event: React.MouseEvent<SVGSVGElement>) => {
    const matrix = event.currentTarget.getScreenCTM();
    if (!matrix) return;
    const cursor = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    let best = (11 / matrix.a) ** 2;
    let target: MemoryGraphNode | undefined;
    for (const node of graph.nodes) {
      const p = layout.positions.get(node.id);
      if (!p) continue;
      const distance = (p.x - cursor.x) ** 2 + (p.y - cursor.y) ** 2;
      if (distance < best) {
        best = distance;
        target = node;
      }
    }
    return target;
  };

  return (
    <div className="relative row-start-1 mx-auto aspect-[10/9] w-full max-w-[min(100%,max(25rem,calc((100dvh-21rem)*1.111)))] min-w-0 @3xl:col-start-1 @5xl:col-start-2">
      <svg
        className={`size-full ${hovered ? "cursor-pointer" : ""}`}
        viewBox="0 0 600 540"
        role="img"
        aria-label={gt`Memory connections`}
        onPointerMove={(event) => {
          if (event.pointerType !== "touch") setHover(nearest(event)?.id ?? null);
        }}
        onPointerLeave={() => setHover(null)}
        onClick={(event) => {
          const node = nearest(event);
          if (node) props.onOpenMemory(node);
          else if (event.target instanceof SVGElement) {
            const kind = event.target.dataset.kind;
            if (kind) props.onSelectKind(kind);
          }
        }}
      >
        <defs>
          <clipPath id={id + "-half"}>
            <path d={hemisphere} />
          </clipPath>
          {layout.regions.map((region, index) =>
            region.start || region.end < 540 ? (
              <clipPath key={region.kind} id={`${id}-band-${index}`}>
                <rect
                  x="0"
                  width="300"
                  y={region.start}
                  height={Math.max(0, region.end - region.start)}
                />
              </clipPath>
            ) : null,
          )}
          <radialGradient id={id + "-surface"} cx="53%" cy="43%" r="58%">
            <stop offset="0%" stopColor="currentColor" stopOpacity={0.1} />
            <stop offset="70%" stopColor="currentColor" stopOpacity={0.04} />
            <stop offset="100%" stopColor="currentColor" stopOpacity={0.015} />
          </radialGradient>
          <filter id={id + "-soften"} x="-10%" y="-10%" width="120%" height="120%">
            <feGaussianBlur stdDeviation="4" />
          </filter>
        </defs>
        {[false, true].map((right) => (
          <g
            key={right ? "right" : "left"}
            transform={right ? "translate(600 0) scale(-1 1)" : undefined}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path
              d={hemisphere}
              fill={`url(#${id}-surface)`}
              stroke="currentColor"
              strokeWidth={1.4}
              strokeOpacity={0.32}
            />
            <g clipPath={`url(#${id}-half)`}>
              {layout.regions.map((region, index) => {
                const kind = region.kind;
                if (region.right !== right || !present.has(kind)) return null;
                return (
                  <path
                    key={kind}
                    d={region.d}
                    clipPath={
                      region.start || region.end < 540 ? `url(#${id}-band-${index})` : undefined
                    }
                    data-kind={kind}
                    className="cursor-pointer motion-safe:transition-[fill-opacity] motion-safe:duration-200"
                    fill={memoryColor(kind)}
                    fillOpacity={active === kind ? 0.32 : 0.105}
                  />
                );
              })}
              <g pointerEvents="none" fill="none">
                <path
                  d={brainFolds}
                  stroke="var(--color-black)"
                  strokeWidth={12}
                  strokeOpacity={0.19}
                  filter={`url(#${id}-soften)`}
                />
                <path
                  d={brainFolds}
                  stroke="var(--color-white)"
                  strokeWidth={2.5}
                  strokeOpacity={0.22}
                  transform="translate(0 3)"
                />
                <path
                  d={brainFolds}
                  stroke="var(--color-black)"
                  strokeWidth={3}
                  strokeOpacity={0.35}
                />
                <path
                  d={hemisphere}
                  stroke="var(--color-black)"
                  strokeWidth={16}
                  strokeOpacity={0.24}
                  filter={`url(#${id}-soften)`}
                />
              </g>
            </g>
          </g>
        ))}
        <g pointerEvents="none">
          <g fill="none" stroke="currentColor">
            <path
              d={paths.threads}
              strokeOpacity={focus ? 0.01 : Math.min(0.13, 22 / graph.nodes.length)}
              strokeWidth={0.8}
            />
            <path
              d={paths.relations}
              strokeOpacity={focus ? 0.03 : Math.min(0.24, 180 / graph.nodes.length)}
            />
            <path
              d={paths.warnings}
              className="text-warning"
              strokeDasharray="4 3"
              strokeWidth={1.5}
            />
            <path d={paths.highlighted} strokeWidth={1.7} />
          </g>
          {[...dots].map(([key, entry]) => (
            <path
              key={key}
              d={entry.path}
              fill="none"
              stroke={memoryColor(entry.group)}
              strokeWidth={
                (layout.radii.get(entry.group) ?? 3) * (entry.group === active ? 2.3 : 2)
              }
              strokeLinecap="round"
              opacity={entry.dim ? 0.2 : focus || entry.group === active ? 1 : 0.72}
            />
          ))}
          {rings.map(({ id, point, lit, warning }) => (
            <circle
              key={id}
              cx={point.x}
              cy={point.y}
              r={lit ? 8 : 5}
              fill="none"
              stroke="currentColor"
              strokeWidth={lit ? 2 : 1.4}
              className={warning ? "text-warning" : "text-foreground"}
            />
          ))}
        </g>
      </svg>
      {hovered && point ? (
        <div
          className="pointer-events-none absolute z-10 w-max max-w-[min(17rem,90%)] rounded-lg bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md"
          style={{
            left: `clamp(0px, calc(${point.x / 6}% - 6rem), max(0px, 100% - 17rem))`,
            ...(point.y < 270
              ? { top: `calc(${point.y / 5.4}% + 14px)` }
              : { bottom: `calc(${(540 - point.y) / 5.4}% + 14px)` }),
          }}
        >
          <div className="line-clamp-3 font-medium wrap-anywhere">{hovered.observation.title}</div>
          <span className="text-muted-foreground">{memoryTypeLabel(hovered.group)}</span>
          <MemoryState node={hovered} />
        </div>
      ) : null}
    </div>
  );
}

export function MemoryState({ node }: { readonly node: MemoryGraphNode | undefined }) {
  if (!node?.conflicted && !node?.superseded) return null;
  return (
    <span className="flex flex-wrap gap-2 text-xs">
      {node.conflicted ? (
        <span className="flex items-center gap-1 text-warning-foreground">
          <TriangleAlertIcon aria-hidden className="size-3" />
          <T>Possible conflict</T>
        </span>
      ) : null}
      {node.superseded ? (
        <span className="text-muted-foreground">
          <T>Replaced by a newer memory</T>
        </span>
      ) : null}
    </span>
  );
}
