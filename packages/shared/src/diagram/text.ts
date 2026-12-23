/** How a diagram's words fit in its cards. */

import type { DiagramEdge, DiagramNode } from "@t3tools/contracts/diagram";

import { isDiagramNameOnly } from "./style.ts";

export const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** Lines of at most `width` characters, the last cut with "…" when more text is left. */
export function wrapped(text: string, width: number, limit: number): ReadonlyArray<string> {
  const lines: string[] = [];
  let rest = Array.from(oneLine(text));
  while (rest.length > 0 && lines.length < limit) {
    if (rest.length <= width) return [...lines, rest.join("")];
    if (lines.length === limit - 1) {
      return [
        ...lines,
        `${rest
          .slice(0, width - 1)
          .join("")
          .trimEnd()}…`,
      ];
    }
    const space = rest.slice(0, width + 1).lastIndexOf(" ");
    lines.push(rest.slice(0, space > 0 ? space : width).join(""));
    rest = rest.slice(space > 0 ? space + 1 : width);
  }
  return lines;
}

/**
 * A card's title in the lines it takes, of about `width` characters; a second one costs the
 * description a line, and without one there is room for four.
 */
export function diagramTitleLines(node: DiagramNode, width = 21): ReadonlyArray<string> {
  return wrapped(node.label, width, isDiagramNameOnly(node) ? 4 : 2);
}

/** "API → Queue", or "Idea – Plan" for a connection without a direction. */
export function diagramLink(
  { from, to, style }: Pick<DiagramEdge, "from" | "to" | "style">,
  label: (id: string) => string,
): string {
  return `${label(from)} ${style === "line" ? "–" : "→"} ${label(to)}`;
}
