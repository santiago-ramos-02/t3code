import type { DiagramEdgeStyle, DiagramNodeKind, DiagramStatus } from "@t3tools/contracts";
import { part, plural, useGT } from "gt-react";

export const STATUS_DOT_CLASS: Readonly<Record<DiagramStatus, string>> = {
  planned: "bg-info",
  existing: "bg-success",
  deprecated: "bg-muted-foreground/60",
  risk: "bg-destructive",
};

/** The names of a diagram's vocabulary, in the interface language. */
export function usePartCount() {
  const gt = useGT();
  return (count: number) =>
    gt`${plural({ count }, { one: part`${{ count }} part`, other: part`${{ count }} parts` })}`;
}

export function useDiagramWords() {
  const gt = useGT();
  const kinds: Readonly<Record<DiagramNodeKind, string>> = {
    service: gt`Service`,
    database: gt`Database`,
    queue: gt`Queue`,
    cache: gt`Cache`,
    client: gt`Client`,
    external: gt`External`,
    storage: gt`Storage`,
    function: gt`Function`,
    note: gt`Note`,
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
  };
  return { kinds, statuses, styles };
}
