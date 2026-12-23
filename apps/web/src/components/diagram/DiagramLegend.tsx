import {
  DiagramEdgeStyle,
  DiagramNodeKind,
  type DiagramSpec,
  DiagramStatus,
} from "@t3tools/contracts/diagram";
import { diagramEdgeLook, diagramNodeLook } from "@t3tools/shared/diagram/style";
import type { DiagramViewport } from "@t3tools/shared/diagram/view";
import * as Schema from "effect/Schema";
import type { ReactNode } from "react";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import { cn } from "~/lib/utils";

import { DIAGRAM_ICON_COMPONENTS } from "./diagramIcons";
import { diagramEdgeStroke, STATUS_DOT_CLASS, useDiagramWords } from "./diagramLook";

const Saved = Schema.NullOr(Schema.Boolean);

/** Open where it leaves the diagram room, until someone opens or closes it. */
export function useDiagramLegend(viewport: DiagramViewport) {
  const [saved, setOpen] = useLocalStorage("t3code:diagram-legend:open", null, Saved);
  return { open: saved ?? (viewport.w >= 640 && viewport.h >= 520), setOpen };
}

function Row(props: { readonly symbol: ReactNode; readonly name: string }) {
  return (
    <li className="flex items-center gap-2">
      <span aria-hidden className="flex w-6 shrink-0 items-center justify-center">
        {props.symbol}
      </span>
      {props.name}
    </li>
  );
}

/** What the symbols on this canvas mean: only those the diagram uses, drawn as it draws them. */
export function DiagramLegend(props: { readonly id: string; readonly spec: DiagramSpec }) {
  const { nodes, edges } = props.spec;
  const { kinds, statuses, stylesIn } = useDiagramWords();
  const styles = stylesIn(props.spec);
  return (
    <div
      id={props.id}
      className="flex min-h-0 select-none gap-4 overflow-y-auto rounded-lg border bg-popover px-2.5 py-2 text-xs leading-4 shadow-xs/5"
    >
      <ul className="space-y-1">
        {DiagramNodeKind.literals.map((kind) => {
          const node = nodes.find((item) => item.kind === kind);
          if (node === undefined) return null;
          const look = diagramNodeLook(node);
          const Icon = DIAGRAM_ICON_COMPONENTS[look.icon];
          return (
            <Row
              key={kind}
              name={kinds[kind]}
              symbol={
                <span
                  data-tone={look.color}
                  className={cn(
                    "flex size-4 items-center justify-center rounded-sm bg-tone text-white",
                    kind === "decision" && "size-3.5 rotate-45",
                  )}
                >
                  <Icon className={cn("size-2.5", kind === "decision" && "-rotate-45")} />
                </span>
              }
            />
          );
        })}
      </ul>
      <ul className="space-y-1">
        {DiagramEdgeStyle.literals.map((style) => {
          const edge = edges.find((item) => item.style === style);
          if (edge === undefined) return null;
          const look = diagramEdgeLook(edge);
          return (
            <Row
              key={style}
              name={styles[style]}
              symbol={
                <svg
                  width={24}
                  height={8}
                  fill="none"
                  data-tone={look.color}
                  className={diagramEdgeStroke(edge)}
                  strokeWidth={look.width}
                >
                  <path d="M0 4H22" strokeDasharray={look.dash?.join(" ")} />
                  {look.arrow ? <path d="M19 1L22.5 4L19 7" /> : null}
                </svg>
              }
            />
          );
        })}
        {DiagramStatus.literals.map((status) =>
          nodes.some((node) => node.status === status) ? (
            <Row
              key={status}
              name={statuses[status]}
              symbol={<span className={`size-2 rounded-full ${STATUS_DOT_CLASS[status]}`} />}
            />
          ) : null,
        )}
      </ul>
    </div>
  );
}
