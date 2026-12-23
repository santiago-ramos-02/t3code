import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { MemoryObservationDetail, MemoryOverview } from "@t3tools/contracts/memory";
import { T, useGT, useMessages, Var } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import ChatMarkdown from "../ChatMarkdown";
import { Skeleton } from "../ui/skeleton";
import { MemoryVerdictButtons } from "./MemoryConflicts";
import { isPendingRelation, memoryContentForDisplay, memoryRelationLabel } from "./memoryModel";
import { MemoryLink } from "./memoryParts";

function relationsOf(syncId: string, overview: MemoryOverview | null, resolve: MessageResolver) {
  const bySyncId = new Map((overview?.observations ?? []).map((entry) => [entry.syncId, entry]));
  return (overview?.relations ?? []).flatMap((relation) => {
    if (relation.relation === "not_conflict" || relation.judgmentStatus === "orphaned") return [];
    const from =
      relation.sourceId === syncId ? "source" : relation.targetId === syncId ? "target" : null;
    if (from === null) return [];
    const otherId = from === "source" ? relation.targetId : relation.sourceId;
    return [
      {
        relation,
        pending: isPendingRelation(relation),
        label: memoryRelationLabel(
          isPendingRelation(relation) ? "pending" : relation.relation,
          from,
          resolve,
        ),
        title: from === "source" ? relation.targetTitle : relation.sourceTitle,
        other: bySyncId.get(otherId) ?? null,
      },
    ];
  });
}

/** One memory read in full, with the relations the overview knows for it. */
export function useMemoryDetail(
  environmentId: EnvironmentId,
  memoryId: number | null,
  overview: MemoryOverview | null,
) {
  const m = useMessages();
  const detail = useEnvironmentQuery(
    memoryId === null
      ? null
      : serverEnvironment.memoryObservation({ environmentId, input: { id: memoryId } }),
  );
  const observation = detail.data?.observation ?? null;
  const relations = observation === null ? [] : relationsOf(observation.syncId, overview, m);
  return { detail, observation, relations };
}

export type MemoryDetailState = ReturnType<typeof useMemoryDetail>;

/**
 * A memory's content, how it relates to others (with verdict buttons where Engram is waiting for
 * one), and what was saved around it in the same session.
 */
export function MemoryDetailBody(props: {
  readonly environmentId: EnvironmentId;
  readonly state: MemoryDetailState;
  readonly onOpenMemory: (id: number) => void;
  readonly onJudged: () => void;
}) {
  const gt = useGT();
  const { detail, observation, relations } = props.state;
  if (detail.error) return <p className="text-sm text-destructive-foreground">{detail.error}</p>;
  if (!detail.data) {
    return (
      <div className="flex flex-col gap-2">
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-5/6" />
        <Skeleton className="h-4 w-2/3" />
      </div>
    );
  }
  return (
    <>
      <ChatMarkdown
        text={memoryContentForDisplay(detail.data.content)}
        cwd={undefined}
        environmentId={props.environmentId}
        lineBreaks
      />
      {observation?.topicKey ? (
        <p className="text-xs text-muted-foreground">
          <T>
            Topic{" "}
            <span className="font-mono">
              <Var>{observation.topicKey}</Var>
            </span>
          </T>
        </p>
      ) : null}
      {relations.length > 0 ? (
        <MemoryList title={gt`Relations`}>
          {relations.map((entry) => (
            <li key={entry.relation.syncId} className="flex flex-col gap-2 text-sm">
              <span>
                <span className="text-muted-foreground">{entry.label} </span>
                {entry.other ? (
                  <MemoryLink observation={entry.other} onOpen={props.onOpenMemory} />
                ) : (
                  <span>{entry.title || gt`a deleted memory`}</span>
                )}
              </span>
              {entry.pending ? (
                <MemoryVerdictButtons
                  environmentId={props.environmentId}
                  relation={entry.relation}
                  onJudged={props.onJudged}
                />
              ) : null}
            </li>
          ))}
        </MemoryList>
      ) : null}
      <SameSession detail={detail.data} onOpenMemory={props.onOpenMemory} />
    </>
  );
}

function SameSession(props: {
  readonly detail: MemoryObservationDetail;
  readonly onOpenMemory: (id: number) => void;
}) {
  const gt = useGT();
  const { before, after } = props.detail;
  if (before.length === 0 && after.length === 0) return null;
  return (
    <MemoryList title={gt`Same session`}>
      {before.map((entry) => (
        <li key={entry.id} className="text-sm">
          <span className="text-muted-foreground">
            <T context="a memory saved earlier in the same session">Before</T>{" "}
          </span>
          <MemoryLink observation={entry} onOpen={props.onOpenMemory} />
        </li>
      ))}
      {after.map((entry) => (
        <li key={entry.id} className="text-sm">
          <span className="text-muted-foreground">
            <T context="a memory saved later in the same session">After</T>{" "}
          </span>
          <MemoryLink observation={entry} onOpen={props.onOpenMemory} />
        </li>
      ))}
    </MemoryList>
  );
}

function MemoryList(props: { readonly title: string; readonly children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-xs font-medium text-muted-foreground">{props.title}</h3>
      <ul className="flex flex-col gap-2">{props.children}</ul>
    </section>
  );
}
