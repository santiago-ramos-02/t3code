import type {
  DiagramEdge,
  DiagramEdgeStyle,
  DiagramNodeKind,
  DiagramSpec,
  DiagramStatus,
} from "@t3tools/contracts/diagram";
import { diagramEdgeLook, isDiagramFlow } from "@t3tools/shared/diagram/style";
import { part, plural, useGT } from "gt-react";

export const STATUS_DOT_CLASS: Readonly<Record<DiagramStatus, string>> = {
  planned: "bg-info",
  existing: "bg-success",
  deprecated: "bg-muted-foreground/60",
  risk: "bg-destructive",
};

/** Goes with `data-tone`, which colors the edges that have a color. */
export function diagramEdgeStroke(edge: Pick<DiagramEdge, "style" | "color">) {
  if (diagramEdgeLook(edge).color !== undefined) return "stroke-tone";
  return edge.style === "dependency" ? "stroke-muted-foreground/60" : "stroke-muted-foreground/85";
}

export function usePartCount() {
  const gt = useGT();
  return (count: number) =>
    gt`${plural({ count }, { one: part`${{ count }} part`, other: part`${{ count }} parts` })}`;
}

/** The names of a diagram's vocabulary, in the interface language. */
export function useDiagramWords() {
  const gt = useGT();
  const kinds: Readonly<Record<DiagramNodeKind, string>> = {
    service: gt`Service`,
    database: gt`Database`,
    queue: gt({ context: "noun, a message queue in a system diagram" })`Queue`,
    cache: gt`Cache`,
    client: gt`Client`,
    external: gt`External`,
    storage: gt`Storage`,
    function: gt`Function`,
    step: gt({ context: "noun, a step in a flowchart" })`Step`,
    decision: gt({ context: "noun, a yes or no question in a flowchart" })`Decision`,
    state: gt({ context: "noun, a state in a state machine" })`State`,
    topic: gt({ context: "noun, an idea in a mind map" })`Topic`,
    note: gt({ context: "noun, a comment placed on a diagram" })`Note`,
  };
  const statuses: Readonly<Record<DiagramStatus, string>> = {
    planned: gt`Planned`,
    existing: gt`Existing`,
    deprecated: gt`Deprecated`,
    risk: gt`Risk`,
  };
  const styles: Readonly<Record<DiagramEdgeStyle, string>> = {
    sync: gt`Sync call`,
    async: gt`Async`,
    data: gt`Data flow`,
    dependency: gt`Dependency`,
    line: gt({ context: "noun, a line without an arrow between two parts" })`Line`,
  };
  const arrow = gt({ context: "noun, an arrow from one step of a flowchart to the next" })`Arrow`;
  /** The styles as they read in this diagram: only between systems is a plain arrow a call. */
  const stylesIn = (spec: DiagramSpec) =>
    isDiagramFlow(spec) ? { ...styles, sync: arrow } : styles;
  return { kinds, statuses, styles, stylesIn };
}
