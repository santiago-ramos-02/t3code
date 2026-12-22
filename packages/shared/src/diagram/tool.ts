/** The T3 MCP tool agents draw diagrams with. */
export const DIAGRAM_TOOL_NAME = "t3_diagram";

/** The diagram a `t3_diagram` call showed or changed, as its result names it. */
export interface DiagramReference {
  readonly id: string;
  readonly title: string;
  readonly version: number;
}

const MAX_TEXT_LENGTH = 256;

export function readDiagramReference(value: unknown): DiagramReference | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { id, title, version } = value as Readonly<Record<string, unknown>>;
  return typeof id === "string" &&
    id !== "" &&
    id.length <= MAX_TEXT_LENGTH &&
    typeof title === "string" &&
    title.length <= MAX_TEXT_LENGTH &&
    typeof version === "number"
    ? { id, title, version }
    : undefined;
}
