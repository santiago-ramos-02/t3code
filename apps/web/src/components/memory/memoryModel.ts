import type {
  MemoryDayCount,
  MemoryObservation,
  MemoryProject,
  MemoryRelation,
} from "@t3tools/contracts";
import { msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";

/**
 * The groups the brain map colors memories by. Engram has more types than a reader can tell
 * apart by color, so they fold into three that answer "what kind of thing did the agent keep".
 */
export type MemoryGroup = "decisions" | "findings" | "sessions" | "other";

const GROUP_BY_TYPE: Record<string, MemoryGroup> = {
  decision: "decisions",
  architecture: "decisions",
  pattern: "decisions",
  preference: "decisions",
  config: "decisions",
  bugfix: "findings",
  discovery: "findings",
  learning: "findings",
  passive: "findings",
  session_summary: "sessions",
};

export const memoryGroup = (type: string): MemoryGroup => GROUP_BY_TYPE[type] ?? "other";

export const MEMORY_GROUP_LABELS: Record<MemoryGroup, string> = {
  decisions: "Decisions",
  findings: "Findings",
  sessions: "Session summaries",
  other: "Other",
};

/**
 * Engram writes UTC as `YYYY-MM-DD HH:MM:SS`, sessions with nanoseconds after it, which `Date`
 * would read as local time.
 */
export const parseMemoryTime = (value: string) => {
  const match = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})(\.\d+)?$/.exec(value);
  return Date.parse(match ? `${match[1]}T${match[2]}${match[3]?.slice(0, 4) ?? ""}Z` : value);
};

/** An Engram time as ISO, for the shared timestamp formatters; empty when unreadable. */
export const memoryIsoTime = (value: string) => {
  const time = parseMemoryTime(value);
  return Number.isNaN(time) ? "" : new Date(time).toISOString();
};

/** How a relation reads from the memory on each side of it. */
export function memoryRelationLabel(
  kind: string,
  from: "source" | "target",
  resolve: MessageResolver,
) {
  switch (kind) {
    case "supersedes":
      return from === "source"
        ? resolve(msg({ context: "relation between two memories" })`Replaces`)
        : resolve(msg({ context: "relation between two memories" })`Replaced by`);
    case "conflicts_with":
      return resolve(msg({ context: "relation between two memories" })`Contradicts`);
    case "compatible":
      return resolve(msg({ context: "relation between two memories" })`Compatible with`);
    case "scoped":
      return resolve(msg({ context: "relation between two memories" })`Applies elsewhere than`);
    case "pending":
      return resolve(msg({ context: "relation between two memories" })`May conflict with`);
    default:
      return resolve(msg({ context: "relation between two memories" })`Related to`);
  }
}

/**
 * A relation waiting for a verdict. Engram keeps `relation: "pending"` on pairs it later marks
 * `orphaned` when one memory is deleted; those have nothing left to judge.
 */
export const isPendingRelation = (relation: MemoryRelation) =>
  relation.judgmentStatus === "pending";

export interface MemoryGraphNode {
  readonly id: string;
  readonly observation: MemoryObservation;
  readonly group: MemoryGroup;
  // A newer memory replaced it.
  readonly superseded: boolean;
  // It contradicts another memory, or may, and is waiting for a verdict.
  readonly conflicted: boolean;
}

export interface MemoryGraphEdge {
  readonly id: string;
  readonly source: string;
  readonly target: string;
  readonly kind: string;
  readonly pending: boolean;
}

/** Joins two memories saved one after the other in the same session. */
export interface MemoryGraphThread {
  readonly source: string;
  readonly target: string;
}

/**
 * The brain map's nodes and links, for the newest `limit` memories. Relations whose memories were
 * deleted, or that are outside the chosen project, are dropped; a `not_conflict` verdict says the
 * two are unrelated, so it draws no link. Threads chain each session's memories in the order they
 * were saved, so a session reads as one cluster.
 */
export function buildMemoryGraph(
  observations: ReadonlyArray<MemoryObservation>,
  relations: ReadonlyArray<MemoryRelation>,
  project: string | null,
  limit = Number.POSITIVE_INFINITY,
) {
  const inProject = observations
    .filter((entry) => project === null || entry.project === project)
    .toSorted((a, b) => parseMemoryTime(b.createdAt) - parseMemoryTime(a.createdAt));
  const shown = inProject.slice(0, limit);
  const ids = new Set(shown.map((entry) => entry.syncId));
  const edges: Array<MemoryGraphEdge> = [];
  const superseded = new Set<string>();
  const conflicted = new Set<string>();
  for (const relation of relations) {
    if (relation.relation === "not_conflict") continue;
    if (!ids.has(relation.sourceId) || !ids.has(relation.targetId)) continue;
    const pending = isPendingRelation(relation);
    edges.push({
      id: relation.syncId,
      source: relation.sourceId,
      target: relation.targetId,
      kind: relation.relation,
      pending,
    });
    if (relation.relation === "supersedes") superseded.add(relation.targetId);
    if (pending || relation.relation === "conflicts_with") {
      conflicted.add(relation.sourceId);
      conflicted.add(relation.targetId);
    }
  }
  const nodes: Array<MemoryGraphNode> = shown.map((observation) => ({
    id: observation.syncId,
    observation,
    group: memoryGroup(observation.type),
    superseded: superseded.has(observation.syncId),
    conflicted: conflicted.has(observation.syncId),
  }));
  const threads: Array<MemoryGraphThread> = [];
  const lastInSession = new Map<string, string>();
  for (const observation of shown.toReversed()) {
    const previous = lastInSession.get(observation.sessionId);
    if (previous !== undefined) threads.push({ source: previous, target: observation.syncId });
    lastInSession.set(observation.sessionId, observation.syncId);
  }
  return { nodes, edges, threads, hidden: inProject.length - shown.length };
}

export type MemoryGraph = ReturnType<typeof buildMemoryGraph>;

/** The relations that touch a project's memories; every relation when no project is picked. */
export function relationsInProject(
  observations: ReadonlyArray<MemoryObservation>,
  relations: ReadonlyArray<MemoryRelation>,
  project: string | null,
) {
  if (project === null) return relations;
  const ids = new Set(
    observations.filter((entry) => entry.project === project).map((entry) => entry.syncId),
  );
  return relations.filter((relation) => ids.has(relation.sourceId) || ids.has(relation.targetId));
}

/** Relations waiting for a person's verdict, newest first. */
export const pendingConflicts = (relations: ReadonlyArray<MemoryRelation>) =>
  relations
    .filter(isPendingRelation)
    .toSorted((a, b) => parseMemoryTime(b.updatedAt) - parseMemoryTime(a.updatedAt));

const DAY_MS = 86_400_000;
const utcDay = (time: number) => new Date(time).toISOString().slice(0, 10);

/**
 * Memories saved per UTC day over the last `days` days, oldest first, including empty days; in
 * one project, or in all of them when `project` is null.
 */
export function memoryActivity(
  activity: ReadonlyArray<MemoryDayCount>,
  project: string | null,
  days: number,
  now: number,
) {
  const counts = new Map<string, number>();
  for (let offset = days - 1; offset >= 0; offset -= 1)
    counts.set(utcDay(now - offset * DAY_MS), 0);
  for (const entry of activity) {
    if (project !== null && entry.project !== project) continue;
    const count = counts.get(entry.day);
    if (count !== undefined) counts.set(entry.day, count + entry.count);
  }
  return Array.from(counts, ([day, count]) => ({ day, count }));
}

/** Engram's canonical form of a project name: trimmed, lowercase, without doubled separators. */
const canonicalProjectName = (name: string) =>
  name.trim().toLowerCase().replace(/-{2,}/g, "-").replace(/_{2,}/g, "_");

interface MemoryProjectCandidate {
  readonly title: string;
  readonly workspaceRoot: string;
  readonly repositoryIdentity?: { readonly name?: string | undefined } | null | undefined;
}

const folderName = (workspaceRoot: string) =>
  workspaceRoot.split(/[\\/]/).findLast((part) => part !== "") ?? "";

/**
 * Engram's projects that hold memories, each with the T3 project it belongs to when one matches.
 * Engram names a project after its git remote's repository, else its folder. A T3 project with
 * that folder or title lends its title; one that only shares the repository lends just its icon.
 */
export function memoryProjectChoices<P extends MemoryProjectCandidate>(
  engramProjects: ReadonlyArray<MemoryProject>,
  projects: ReadonlyArray<P>,
) {
  const exact = new Map<string, P>();
  const sameRepository = new Map<string, P>();
  for (const project of projects) {
    for (const name of [project.title, folderName(project.workspaceRoot)].map(
      canonicalProjectName,
    )) {
      if (name !== "" && !exact.has(name)) exact.set(name, project);
    }
    const repository = canonicalProjectName(project.repositoryIdentity?.name ?? "");
    if (repository !== "" && !sameRepository.has(repository)) {
      sameRepository.set(repository, project);
    }
  }
  return engramProjects
    .filter((entry) => entry.observationCount > 0)
    .map((entry) => {
      const name = canonicalProjectName(entry.name);
      const match = exact.get(name);
      return {
        name: entry.name,
        count: entry.observationCount,
        project: match ?? sameRepository.get(name) ?? null,
        label: match?.title ?? entry.name,
      };
    });
}

// Labels agents use to structure a memory, following Engram's What/Why/Where/Learned format.
const MEMORY_FIELD_LABEL =
  /\s*(\*\*(?:What|Why|When|Where|How|Learned|Result|Context|Decision)\*\*:)/g;

/**
 * A memory's text with each labeled field (`**What**:`, `**Why**:`…) as its own paragraph, read
 * like the headed sections of a session summary.
 */
export const memoryContentForDisplay = (content: string) =>
  content.replace(MEMORY_FIELD_LABEL, "\n\n$1").trimStart();

/**
 * The first paragraph of a session summary as plain text, for a list. Summaries are Markdown that
 * open with headings such as `## Goal`, which say nothing on their own.
 */
export function sessionSummaryPreview(summary: string) {
  const paragraph: Array<string> = [];
  for (const line of summary.split("\n")) {
    const text = line
      .trim()
      .replace(/^[-*]\s+/, "")
      .replace(/\*\*|__|`/g, "");
    if (text.startsWith("#")) {
      if (paragraph.length > 0) break;
      continue;
    }
    if (text === "") {
      if (paragraph.length > 0) break;
      continue;
    }
    paragraph.push(text);
  }
  return paragraph.join(" ");
}
