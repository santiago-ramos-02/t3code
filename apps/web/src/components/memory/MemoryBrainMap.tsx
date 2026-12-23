import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { MemoryRelation, MemorySession } from "@t3tools/contracts/memory";
import { T, useGT, Var } from "gt-react";
import { ArrowUpRightIcon, TriangleAlertIcon } from "lucide-react";
import { useId, useState } from "react";

import { useEnvironmentQuery } from "../../state/query";
import { useDebouncedValue } from "../../state/queries";
import { serverEnvironment } from "../../state/server";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { MemoryTimeline } from "./MemoryTimeline";
import { brainDrawing, memoryColor } from "./memoryClusters";
import { brainFolds, hemisphere, layoutMemoryGraph } from "./memoryLayout";
import { memoryTypeLabel } from "./memoryParts";
import { memoryHistory } from "./memoryHistory";
import {
  memoryContentForDisplay,
  sessionSummaryPreview,
  type MemoryGraph,
  type MemoryGraphNode,
} from "./memoryModel";

interface MemoryBrainMapProps {
  readonly graph: MemoryGraph;
  readonly windowSize: number | null;
  readonly environmentId: EnvironmentId;
  readonly relations: readonly MemoryRelation[];
  readonly sessions: readonly MemorySession[];
  readonly selectedMemoryId: number | null;
  readonly onSelectMemory: (id: number | null) => void;
}

export function MemoryBrainMap(props: MemoryBrainMapProps) {
  const [cursor, setCursor] = useState<number | null>(null);
  return (
    <MemoryMapView
      frame={memoryMapFrame(props, cursor)}
      environmentId={props.environmentId}
      sessions={props.sessions}
      onSelectMemory={props.onSelectMemory}
      onSeek={setCursor}
    />
  );
}

function memoryMapFrame(props: MemoryBrainMapProps, cursor: number | null) {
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
  const drawing = brainDrawing(graph, layout.positions, changed);
  const selected = graph.nodes.find((node) => node.observation.id === props.selectedMemoryId);
  return {
    drawing,
    layout,
    event,
    selected,
    defaultKind:
      event?.group ??
      selected?.group ??
      graph.nodes.find((node) => !node.conflicted && !node.superseded)?.group ??
      graph.nodes[0]?.group,
    timeline: {
      times: history.times,
      count: graph.nodes.length,
      index,
      windowSize: props.windowSize,
    },
  };
}

function MemoryMapView(
  props: Pick<MemoryBrainMapProps, "environmentId" | "sessions" | "onSelectMemory"> & {
    readonly frame: ReturnType<typeof memoryMapFrame>;
    readonly onSeek: (time: number | null) => void;
  },
) {
  const [choice, setChoice] = useState<string | null>(null);
  const [highlight, setHighlight] = useState<string | null>(null);
  const { drawing, layout, selected, event, defaultKind, timeline } = props.frame;
  const { groups } = drawing;
  const kinds = [...groups].toSorted(([a], [b]) => a.localeCompare(b));
  const active = choice && groups.has(choice) ? choice : defaultKind;
  const members = active ? (groups.get(active) ?? []) : [];
  const focus = highlight && drawing.points.has(highlight) ? highlight : selected?.id;
  const selectNode = (node: MemoryGraphNode | null) => {
    setHighlight(null);
    if (node) setChoice(node.group);
    props.onSelectMemory(node?.observation.id ?? null);
  };
  const selectKind = (kind: string | null) => {
    setChoice(kind);
    selectNode(null);
  };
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
        <Select value={active ?? null} onValueChange={selectKind}>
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
            onClick={() => selectKind(kind)}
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
        key={selected?.id}
        drawing={drawing}
        layout={layout}
        focus={focus}
        active={active}
        onSelectKind={selectKind}
        onSelectNode={selectNode}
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
                    aria-pressed={selected?.id === node.id}
                    onClick={() => selectNode(node)}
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
          {...timeline}
          onChange={(time) => {
            selectKind(null);
            props.onSeek(time);
          }}
        />
      </div>
    </section>
  );
}

function MemoryPlot(props: {
  readonly drawing: ReturnType<typeof brainDrawing>;
  readonly layout: ReturnType<typeof layoutMemoryGraph>;
  readonly focus: string | undefined;
  readonly active: string | undefined;
  readonly onSelectKind: (kind: string) => void;
  readonly onSelectNode: (node: MemoryGraphNode | null) => void;
}) {
  const gt = useGT();
  const [hover, setHover] = useState<string | null>(null);
  const { drawing, layout } = props;
  const { paths, dots, rings, groups, points } = drawing;
  const point = hover ? points.get(hover) : undefined;
  const hovered = point?.node;
  const focus = point ?? (props.focus ? points.get(props.focus) : undefined);
  const id = useId();
  const active = hovered?.group ?? props.active;

  const nearest = (event: React.MouseEvent<SVGSVGElement>) => {
    const matrix = event.currentTarget.getScreenCTM();
    if (!matrix || matrix.a <= 0) return;
    const cursor = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    return drawing.nearest(cursor.x, cursor.y, 11 / matrix.a);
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
          // Click coordinates are rounded to whole pixels, which can pick the next dot over.
          const mouse =
            event.nativeEvent instanceof PointerEvent && event.nativeEvent.pointerType === "mouse";
          const node = mouse && hovered ? hovered : nearest(event);
          const kind = event.target instanceof SVGElement ? event.target.dataset.kind : undefined;
          if (!node && kind) props.onSelectKind(kind);
          else props.onSelectNode(node ?? null);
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
                if (region.right !== right || !groups.has(kind)) return null;
                return (
                  <path
                    key={kind}
                    d={region.d}
                    clipPath={
                      region.start || region.end < 540 ? `url(#${id}-band-${index})` : undefined
                    }
                    data-kind={kind}
                    className="cursor-pointer"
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
      </svg>
      {/* Composite the dense, fixed paths as a layer so crossing a gap only changes opacity. */}
      <svg
        aria-hidden
        className={`pointer-events-none absolute inset-0 size-full transform-gpu ${focus ? "opacity-25" : ""}`}
        viewBox="0 0 600 540"
      >
        <g fill="none" stroke="currentColor">
          <path
            d={paths.threads}
            strokeOpacity={Math.min(0.13, 22 / points.size)}
            strokeWidth={0.8}
          />
          <path d={paths.relations} strokeOpacity={Math.min(0.24, 180 / points.size)} />
        </g>
        {[...dots].map(([key, entry]) => (
          <path
            key={key}
            d={entry.path}
            fill="none"
            stroke={memoryColor(entry.group)}
            strokeWidth={
              (layout.radii.get(entry.group) ?? 3) * (entry.group === props.active ? 2.3 : 2)
            }
            strokeLinecap="round"
            opacity={entry.dim ? 0.2 : entry.group === props.active ? 1 : 0.72}
          />
        ))}
      </svg>
      <svg
        aria-hidden
        className="pointer-events-none absolute inset-0 size-full transform-gpu"
        viewBox="0 0 600 540"
      >
        <g fill="none" stroke="currentColor">
          <path
            d={paths.warnings}
            className="text-warning"
            strokeDasharray="4 3"
            strokeWidth={1.5}
          />
          <path
            d={focus ? focus.links.map((link) => link.path).join("") : paths.highlighted}
            strokeWidth={1.7}
          />
          {rings.map(({ node, x, y, changed }) => {
            const lit = !focus && changed;
            if (!lit && (!node.conflicted || node === focus?.node)) return null;
            return (
              <circle
                key={node.id}
                cx={x}
                cy={y}
                r={lit ? 8 : 5}
                strokeWidth={lit ? 2 : 1.4}
                className={node.conflicted ? "text-warning" : "text-foreground"}
              />
            );
          })}
        </g>
        {focus && (
          <g>
            {[...new Set([focus, ...focus.links.map((link) => link.neighbor)])].map(
              ({ node, x, y }) =>
                node.superseded && node !== focus.node ? null : (
                  <circle
                    key={node.id}
                    cx={x}
                    cy={y}
                    r={(layout.radii.get(node.group) ?? 3) * (node.group === active ? 1.15 : 1)}
                    fill={memoryColor(node.group)}
                  />
                ),
            )}
            <circle
              cx={focus.x}
              cy={focus.y}
              r={8}
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              className={focus.node.conflicted ? "text-warning" : "text-foreground"}
            />
          </g>
        )}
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
