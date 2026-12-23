import {
  DIAGRAM_LIMITS,
  DiagramDirection,
  DiagramEdgeStyle,
  DiagramNodeKind,
  DiagramStatus,
  type DiagramCodeRef,
  type DiagramEdge,
  type DiagramGroup,
  type DiagramNode,
  type DiagramSpec,
} from "@t3tools/contracts/diagram";

import { parseDiagramCodeRef } from "./codeRef.ts";
import { diagramColor, diagramIcon } from "./style.ts";

export const EMPTY_DIAGRAM: DiagramSpec = { direction: "LR", groups: [], nodes: [], edges: [] };

export type DiagramParseResult =
  | { readonly ok: true; readonly spec: DiagramSpec }
  | { readonly ok: false; readonly errors: ReadonlyArray<string> };

type JsonObject = Readonly<Record<string, unknown>>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Trimmed text cut to `max` characters with a trailing "…"; `undefined` when nothing is left. */
export function diagramText(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  if (text === "") return undefined;
  const characters = Array.from(text);
  return characters.length <= max ? text : `${characters.slice(0, max - 1).join("")}…`;
}

/** Models sometimes number their nodes, so a number is an id too. */
function idOf(value: unknown): string | undefined {
  const id = typeof value === "number" ? String(value) : typeof value === "string" ? value : "";
  const text = id.trim();
  return text === "" ? undefined : Array.from(text).slice(0, DIAGRAM_LIMITS.id).join("");
}

function literalOf<Value extends string>(
  literals: ReadonlyArray<Value>,
  value: unknown,
): Value | undefined {
  if (typeof value !== "string") return undefined;
  const name = value.trim().toLowerCase();
  return literals.find((literal) => literal.toLowerCase() === name);
}

function defined<Fields extends JsonObject>(fields: Fields) {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as {
    [Key in keyof Fields]?: Exclude<Fields[Key], undefined>;
  };
}

function firstFree(base: string, separator: string, taken: (id: string) => boolean): string {
  let id = base;
  for (let suffix = 2; taken(id); suffix += 1) id = `${base}${separator}${suffix}`;
  return id;
}

/** `from->to`, with long ids cut so that a "#12" suffix still fits. */
function edgeIdBase(from: string, to: string): string {
  const max = DIAGRAM_LIMITS.id - 4;
  const id = `${from}->${to}`;
  if (Array.from(id).length <= max) return id;
  const cut = (end: string) =>
    Array.from(end)
      .slice(0, max / 2 - 1)
      .join("");
  return `${cut(from)}->${cut(to)}`;
}

/**
 * A spec from what an agent wrote. Unknown colors and icons are dropped; what would draw the wrong
 * picture (missing or repeated ids, edges to nowhere, unknown kinds) is an error the agent can read
 * and fix.
 */
export function parseDiagram(raw: unknown, workspaceRoot?: string): DiagramParseResult {
  if (!isObject(raw)) return { ok: false, errors: ["the spec must be a JSON object"] };
  const errors: string[] = [];
  const fail = (error: string) => {
    if (errors.length < DIAGRAM_LIMITS.errors) errors.push(error);
  };
  const oneOf = <Value extends string>(
    literals: ReadonlyArray<Value>,
    value: unknown,
    what: string,
  ): Value | undefined => {
    const literal = literalOf(literals, value);
    if (literal === undefined && value !== undefined && value !== null) {
      const text = diagramText(String(value), DIAGRAM_LIMITS.id) ?? "";
      fail(`${what} "${text}" (use ${literals.join(", ")})`);
    }
    return literal;
  };
  const list = (key: "nodes" | "edges" | "groups"): ReadonlyArray<unknown> => {
    const value = raw[key];
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value)) {
      fail(`"${key}" must be an array`);
      return [];
    }
    if (value.length > DIAGRAM_LIMITS[key]) {
      fail(`too many ${key} (${value.length}, at most ${DIAGRAM_LIMITS[key]})`);
    }
    return value.slice(0, DIAGRAM_LIMITS[key]);
  };
  const rawNodes = list("nodes");
  const rawEdges = list("edges");
  const rawGroups = list("groups");

  const groups = new Map<string, DiagramGroup>();
  for (const [index, item] of rawGroups.entries()) {
    const id = isObject(item) ? idOf(item.id) : undefined;
    if (!isObject(item) || id === undefined) {
      fail(`group #${index + 1} has no id`);
    } else if (groups.has(id)) {
      fail(`duplicate group id "${id}"`);
    } else {
      groups.set(id, {
        id,
        label: diagramText(item.label, DIAGRAM_LIMITS.label) ?? id,
        ...defined({
          description: diagramText(item.description, DIAGRAM_LIMITS.text),
          color: diagramColor(item.color),
        }),
      });
    }
  }

  const nodes = new Map<string, DiagramNode>();
  for (const [index, item] of rawNodes.entries()) {
    const id = isObject(item) ? idOf(item.id) : undefined;
    if (!isObject(item) || id === undefined) {
      fail(`node #${index + 1} has no id`);
      continue;
    }
    if (nodes.has(id)) {
      fail(`duplicate node id "${id}"`);
      continue;
    }
    const group = idOf(item.group);
    if (group !== undefined && !groups.has(group)) {
      fail(`node "${id}": group "${group}" is not in groups`);
    }
    let ref: DiagramCodeRef | undefined;
    if (item.ref !== undefined && item.ref !== null) {
      const parsed = parseDiagramCodeRef(item.ref, workspaceRoot);
      if (parsed.ok) ref = parsed.ref;
      else fail(`node "${id}": ref ${parsed.error}`);
    }
    const placed =
      typeof item.x === "number" &&
      typeof item.y === "number" &&
      Number.isFinite(item.x) &&
      Number.isFinite(item.y)
        ? { x: Math.round(item.x), y: Math.round(item.y) }
        : {};
    nodes.set(id, {
      id,
      label: diagramText(item.label, DIAGRAM_LIMITS.label) ?? id,
      kind: oneOf(DiagramNodeKind.literals, item.kind, `node "${id}": unknown kind`) ?? "service",
      ...defined({
        group,
        description: diagramText(item.description, DIAGRAM_LIMITS.text),
        tech: diagramText(item.tech, DIAGRAM_LIMITS.label),
        status: oneOf(DiagramStatus.literals, item.status, `node "${id}": unknown status`),
      }),
      ...placed,
      ...defined({ ref, color: diagramColor(item.color), icon: diagramIcon(item.icon) }),
    });
  }

  // Explicit ids are reserved first, so a generated id never takes one a later edge names.
  const reserved = new Set(
    rawEdges.flatMap((item) => {
      const id = isObject(item) ? idOf(item.id) : undefined;
      return id === undefined ? [] : [id];
    }),
  );
  const edges = new Map<string, DiagramEdge>();
  for (const [index, item] of rawEdges.entries()) {
    const named = isObject(item) ? idOf(item.id) : undefined;
    const from = isObject(item) ? idOf(item.from) : undefined;
    const to = isObject(item) ? idOf(item.to) : undefined;
    if (!isObject(item) || from === undefined || to === undefined) {
      const which = named === undefined ? `#${index + 1}` : `"${named}"`;
      fail(`edge ${which} needs both "from" and "to"`);
      continue;
    }
    const id =
      named ??
      firstFree(edgeIdBase(from, to), "#", (taken) => reserved.has(taken) || edges.has(taken));
    if (edges.has(id)) {
      fail(`duplicate edge id "${id}"`);
      continue;
    }
    for (const end of new Set([from, to])) {
      if (!nodes.has(end)) fail(`edge "${id}": node "${end}" does not exist`);
    }
    edges.set(id, {
      id,
      from,
      to,
      ...defined({ label: diagramText(item.label, DIAGRAM_LIMITS.label) }),
      style: oneOf(DiagramEdgeStyle.literals, item.style, `edge "${id}": unknown style`) ?? "sync",
      ...defined({ color: diagramColor(item.color) }),
    });
  }

  const direction = oneOf(DiagramDirection.literals, raw.direction, "unknown direction") ?? "LR";
  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    spec: {
      direction,
      groups: [...groups.values()],
      nodes: [...nodes.values()],
      edges: [...edges.values()],
    },
  };
}

/** `item` laid over `target`: `null` clears a field and the id stays. */
function merged(target: JsonObject, item: JsonObject): JsonObject {
  const next: Record<string, unknown> = { ...target };
  for (const [key, value] of Object.entries(item)) {
    if (key === "id") continue;
    if (value === null) delete next[key];
    else next[key] = value;
  }
  return next;
}

const PARTS = ["groups", "nodes", "edges"] as const;
type Part = (typeof PARTS)[number];
const PATCH_FIELDS: ReadonlyArray<string> = ["direction", ...PARTS, "remove"];

/**
 * An agent's update: `nodes`, `groups` and `edges` add or merge by id (an edge without an id
 * matches by its ends), `remove` deletes by id, and `direction` replaces. What would quietly do
 * something else than the agent meant is refused.
 */
export function patchDiagram(
  spec: DiagramSpec,
  patch: unknown,
  workspaceRoot?: string,
): DiagramParseResult {
  if (!isObject(patch)) return { ok: false, errors: ["the patch must be a JSON object"] };
  const errors: string[] = [];
  const strange = Object.keys(patch).filter((key) => !PATCH_FIELDS.includes(key));
  if (strange.length > 0) {
    errors.push(`a patch has only ${PATCH_FIELDS.join(", ")}, not ${strange.join(", ")}`);
  }
  const items = (key: Part): ReadonlyArray<JsonObject> => {
    const value = patch[key];
    if (value === undefined || value === null) return [];
    if (Array.isArray(value) && value.every(isObject)) return value;
    errors.push(`patch "${key}" must be an array of objects`);
    return [];
  };
  const removals = patch.remove ?? {};
  if (
    !isObject(removals) ||
    Object.entries(removals).some(
      ([key, ids]) =>
        !PARTS.some((part) => part === key) ||
        !Array.isArray(ids) ||
        ids.some((id) => idOf(id) === undefined),
    )
  ) {
    errors.push('patch "remove" must be {nodes?, groups?, edges?}, each an array of ids');
  }
  if (errors.length > 0) return { ok: false, errors };
  const removed = (key: Part) => {
    const ids = isObject(removals) ? removals[key] : undefined;
    const names = new Set(Array.isArray(ids) ? ids.map(idOf) : []);
    for (const name of names) {
      if (!spec[key].some((item) => item.id === name)) {
        errors.push(`remove: there is no ${key.slice(0, -1)} "${name}"`);
      }
    }
    return names;
  };
  const goneNodes = removed("nodes");
  const goneEdges = removed("edges");
  const goneGroups = removed("groups");

  const upsert = (
    current: ReadonlyArray<JsonObject>,
    updates: ReadonlyArray<JsonObject>,
    matches: (existing: JsonObject, update: JsonObject) => boolean,
  ) => {
    const next = [...current];
    for (const update of updates) {
      const index = next.findIndex((existing) => matches(existing, update));
      const existing = next[index];
      if (existing === undefined) next.push(update);
      else next[index] = merged(existing, update);
    }
    return next;
  };
  const byId = (existing: JsonObject, update: JsonObject) => existing.id === idOf(update.id);

  const keptNodes = spec.nodes
    .filter((node) => !goneNodes.has(node.id))
    .map((node) =>
      node.group !== undefined && goneGroups.has(node.group) ? merged(node, { group: null }) : node,
    );
  const keptEdges = spec.edges.filter(
    (edge) => !goneEdges.has(edge.id) && !goneNodes.has(edge.from) && !goneNodes.has(edge.to),
  );
  const nodeItems = items("nodes");
  for (const item of nodeItems) {
    const id = idOf(item.id);
    // Most often a misspelled id, which would leave a stray part behind.
    if (id !== undefined && item.label === undefined && !keptNodes.some((node) => node.id === id)) {
      errors.push(`there is no node "${id}" to change; a new one needs a label`);
    }
  }
  const edgeItems = items("edges");
  for (const item of edgeItems) {
    if (idOf(item.id) !== undefined) continue;
    const [from, to] = [idOf(item.from), idOf(item.to)];
    const same = keptEdges.filter((edge) => edge.from === from && edge.to === to);
    if (same.length > 1) {
      const ids = same.map((edge) => edge.id).join(", ");
      errors.push(`several edges go from "${from}" to "${to}": name one by its id (${ids})`);
    }
  }
  const next = {
    direction: patch.direction ?? spec.direction,
    groups: upsert(
      spec.groups.filter((group) => !goneGroups.has(group.id)),
      items("groups"),
      byId,
    ),
    nodes: upsert(keptNodes, nodeItems, byId),
    edges: upsert(keptEdges, edgeItems, (existing, update) =>
      idOf(update.id) === undefined
        ? existing.from === idOf(update.from) && existing.to === idOf(update.to)
        : byId(existing, update),
    ),
  };
  return errors.length > 0
    ? { ok: false, errors: errors.slice(0, DIAGRAM_LIMITS.errors) }
    : parseDiagram(next, workspaceRoot);
}

/** A slug of `base` ("New node" → "new-node") that no id in `taken` uses. */
export function freshDiagramId(
  base: string,
  fallback: string,
  taken: ReadonlyArray<{ readonly id: string }>,
): string {
  const slug = base
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_]+/gu, "-")
    .replace(/^-+|-+$/g, "");
  // Four characters stay free for a "-123" suffix.
  const short = Array.from(slug === "" ? fallback : slug)
    .slice(0, DIAGRAM_LIMITS.id - 4)
    .join("");
  return firstFree(short, "-", (id) => taken.some((item) => item.id === id));
}

/** `name`, or "name (2)" and up when `taken` has it, whatever its case. */
export function freshDiagramName(name: string, taken: ReadonlyArray<string>): string {
  const used = new Set(taken.map((item) => item.toLowerCase()));
  const base = Array.from(name)
    .slice(0, DIAGRAM_LIMITS.label - 5)
    .join("");
  let next = name;
  for (let suffix = 2; used.has(next.toLowerCase()); suffix += 1) next = `${base} (${suffix})`;
  return next;
}

export function freshDiagramEdgeId(spec: DiagramSpec, from: string, to: string): string {
  return firstFree(edgeIdBase(from, to), "#", (id) => spec.edges.some((edge) => edge.id === id));
}
