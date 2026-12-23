/**
 * Edits to a diagram as separate changes: found by comparing two versions, applied one by one, and
 * said in plain sentences for the agent.
 */

import {
  DIAGRAM_LIMITS,
  type DiagramChange,
  type DiagramEdge,
  type DiagramGroup,
  type DiagramNode,
  type DiagramSpec,
} from "@t3tools/contracts/diagram";

import { rectCenter, rectContains } from "./geometry.ts";
import { layoutDiagram, type DiagramLayout } from "./layout.ts";
import { diagramText } from "./model.ts";
import { diagramLink } from "./text.ts";

export type DiagramApplyResult =
  | { readonly ok: true; readonly spec: DiagramSpec }
  | { readonly ok: false; readonly error: string };

type ChangeOf<Op extends DiagramChange["op"]> = Extract<DiagramChange, { op: Op }>;

function byId<Item extends { readonly id: string }>(items: ReadonlyArray<Item>) {
  return new Map(items.map((item) => [item.id, item]));
}

/** The optional fields `before` and `after` disagree on, `null` where `after` has none. */
function changedFields<Item extends object, Key extends keyof Item>(
  before: Item,
  after: Item,
  keys: ReadonlyArray<Key>,
) {
  return Object.fromEntries(
    keys.filter((key) => before[key] !== after[key]).map((key) => [key, after[key] ?? null]),
  ) as { [Field in Key]?: Exclude<Item[Field], undefined> | null };
}

/**
 * The changes turning `before` into `after`, in the order they apply. An edge whose ends changed is
 * a different connection (removed and added), and edges that go with a removed node aren't listed.
 */
export function diffDiagram(before: DiagramSpec, after: DiagramSpec): ReadonlyArray<DiagramChange> {
  const old = { nodes: byId(before.nodes), edges: byId(before.edges), groups: byId(before.groups) };
  const next = { nodes: byId(after.nodes), edges: byId(after.edges), groups: byId(after.groups) };
  const sameEnds = (a: DiagramEdge, b: DiagramEdge | undefined) =>
    b !== undefined && a.from === b.from && a.to === b.to;

  const updatedGroups: DiagramChange[] = [];
  for (const group of after.groups) {
    const previous = old.groups.get(group.id);
    if (previous === undefined) continue;
    const label = previous.label === group.label ? {} : { label: group.label };
    const description = changedFields(previous, group, ["description"]);
    const patch = { ...label, ...description };
    if (Object.keys(patch).length > 0) {
      updatedGroups.push({ op: "update_group", group: group.id, ...patch });
    }
  }

  const updatedNodes: DiagramChange[] = [];
  const moves: DiagramChange[] = [];
  for (const node of after.nodes) {
    const previous = old.nodes.get(node.id);
    if (previous === undefined) continue;
    // Removing a group already takes its members out of it.
    const { group: oldGroup, ...rest } = previous;
    const grouped =
      oldGroup !== undefined && next.groups.has(oldGroup) ? { ...rest, group: oldGroup } : rest;
    const patch = {
      ...(previous.label === node.label ? {} : { label: node.label }),
      ...(previous.kind === node.kind ? {} : { kind: node.kind }),
      ...changedFields<DiagramNode, "group" | "description" | "tech" | "status">(grouped, node, [
        "group",
        "description",
        "tech",
        "status",
      ]),
    };
    if (Object.keys(patch).length > 0) {
      updatedNodes.push({ op: "update_node", node: node.id, ...patch });
    }
    if (
      node.x !== undefined &&
      node.y !== undefined &&
      (previous.x !== node.x || previous.y !== node.y)
    ) {
      moves.push({ op: "move", node: node.id, x: node.x, y: node.y });
    }
  }

  const updatedEdges: DiagramChange[] = [];
  for (const edge of after.edges) {
    const previous = old.edges.get(edge.id);
    if (previous === undefined || !sameEnds(previous, edge)) continue;
    const patch = {
      ...changedFields(previous, edge, ["label"]),
      ...(previous.style === edge.style ? {} : { style: edge.style }),
    };
    if (Object.keys(patch).length > 0) {
      updatedEdges.push({ op: "update_edge", edge: edge.id, ...patch });
    }
  }

  return [
    ...before.edges
      .filter(
        (edge) =>
          !sameEnds(edge, next.edges.get(edge.id)) &&
          next.nodes.has(edge.from) &&
          next.nodes.has(edge.to),
      )
      .map((edge) => ({ op: "remove_edge", edge: edge.id }) as const),
    ...before.nodes
      .filter((node) => !next.nodes.has(node.id))
      .map((node) => ({ op: "remove_node", node: node.id }) as const),
    ...before.groups
      .filter((group) => !next.groups.has(group.id))
      .map((group) => ({ op: "remove_group", group: group.id }) as const),
    ...after.groups
      .filter((group) => !old.groups.has(group.id))
      .map((group) => ({ op: "add_group", group }) as const),
    ...updatedGroups,
    ...(before.direction === after.direction
      ? []
      : [{ op: "set_direction", direction: after.direction } as const]),
    ...after.nodes
      .filter((node) => !old.nodes.has(node.id))
      .map((node) => ({ op: "add_node", node }) as const),
    ...updatedNodes,
    ...moves,
    ...after.edges
      .filter((edge) => !sameEnds(edge, old.edges.get(edge.id)))
      .map((edge) => ({ op: "add_edge", edge }) as const),
    ...updatedEdges,
  ];
}

/** `item` with the patch's optional text fields set, cut to size, or dropped when cleared. */
function withText<Item extends object, Key extends string & keyof Item>(
  item: Item,
  key: Key,
  value: string | null | undefined,
  max: number,
): Item {
  if (value === undefined) return item;
  const text = diagramText(value, max);
  if (text !== undefined) return { ...item, [key]: text };
  const { [key]: _cleared, ...rest } = item;
  return rest as Item;
}

function updateNode(
  spec: DiagramSpec,
  node: DiagramNode,
  change: ChangeOf<"update_node">,
): DiagramNode {
  let next: DiagramNode = {
    ...node,
    ...(change.label === undefined
      ? {}
      : { label: diagramText(change.label, DIAGRAM_LIMITS.label) ?? node.id }),
    ...(change.kind === undefined ? {} : { kind: change.kind }),
  };
  next = withText(next, "group", change.group, DIAGRAM_LIMITS.id);
  next = withText(next, "description", change.description, DIAGRAM_LIMITS.text);
  next = withText(next, "tech", change.tech, DIAGRAM_LIMITS.label);
  if (change.status === undefined) return next;
  const { status: _status, ...rest } = next;
  return change.status === null ? rest : { ...rest, status: change.status };
}

/** Applies one change, or says why it can't; `spec` itself is never touched. */
export function applyDiagramChange(spec: DiagramSpec, change: DiagramChange): DiagramApplyResult {
  const done = (next: Partial<DiagramSpec>): DiagramApplyResult => ({
    ok: true,
    spec: { ...spec, ...next },
  });
  const refuse = (error: string): DiagramApplyResult => ({ ok: false, error });
  const replaced = <Item extends { readonly id: string }>(items: ReadonlyArray<Item>, next: Item) =>
    items.map((item) => (item.id === next.id ? next : item));
  const missingGroup = (node: string, group: string | null | undefined) =>
    typeof group === "string" && !spec.groups.some((item) => item.id === group)
      ? `node "${node}": group "${group}" is not in groups`
      : undefined;

  switch (change.op) {
    case "move": {
      const node = spec.nodes.find((item) => item.id === change.node);
      if (node === undefined) return refuse(`unknown node "${change.node}"`);
      const place = { x: Math.round(change.x), y: Math.round(change.y) };
      return done({ nodes: replaced(spec.nodes, { ...node, ...place }) });
    }
    case "update_node": {
      const node = spec.nodes.find((item) => item.id === change.node);
      if (node === undefined) return refuse(`unknown node "${change.node}"`);
      const missing = missingGroup(node.id, change.group);
      if (missing !== undefined) return refuse(missing);
      return done({ nodes: replaced(spec.nodes, updateNode(spec, node, change)) });
    }
    case "add_node": {
      const { node } = change;
      if (node.id.trim() === "") return refuse("a new node needs an id");
      if (spec.nodes.some((item) => item.id === node.id)) {
        return refuse(`node "${node.id}" already exists`);
      }
      if (spec.nodes.length >= DIAGRAM_LIMITS.nodes) {
        return refuse(`too many nodes (at most ${DIAGRAM_LIMITS.nodes})`);
      }
      const missing = missingGroup(node.id, node.group);
      return missing === undefined ? done({ nodes: [...spec.nodes, node] }) : refuse(missing);
    }
    case "remove_node":
      if (!spec.nodes.some((item) => item.id === change.node)) {
        return refuse(`unknown node "${change.node}"`);
      }
      return done({
        nodes: spec.nodes.filter((item) => item.id !== change.node),
        edges: spec.edges.filter((edge) => edge.from !== change.node && edge.to !== change.node),
      });
    case "add_edge": {
      const { edge } = change;
      if (edge.id.trim() === "") return refuse("a new edge needs an id");
      if (spec.edges.some((item) => item.id === edge.id)) {
        return refuse(`edge "${edge.id}" already exists`);
      }
      if (spec.edges.length >= DIAGRAM_LIMITS.edges) {
        return refuse(`too many edges (at most ${DIAGRAM_LIMITS.edges})`);
      }
      const missing = [edge.from, edge.to].find(
        (end) => !spec.nodes.some((node) => node.id === end),
      );
      return missing === undefined
        ? done({ edges: [...spec.edges, edge] })
        : refuse(`edge "${edge.id}": node "${missing}" does not exist`);
    }
    case "update_edge": {
      const edge = spec.edges.find((item) => item.id === change.edge);
      if (edge === undefined) return refuse(`unknown edge "${change.edge}"`);
      const labelled = withText(edge, "label", change.label, DIAGRAM_LIMITS.label);
      return done({
        edges: replaced(spec.edges, { ...labelled, style: change.style ?? edge.style }),
      });
    }
    case "remove_edge":
      return spec.edges.some((item) => item.id === change.edge)
        ? done({ edges: spec.edges.filter((item) => item.id !== change.edge) })
        : refuse(`unknown edge "${change.edge}"`);
    case "add_group": {
      const { group } = change;
      if (group.id.trim() === "") return refuse("a new group needs an id");
      if (spec.groups.some((item) => item.id === group.id)) {
        return refuse(`group "${group.id}" already exists`);
      }
      return spec.groups.length >= DIAGRAM_LIMITS.groups
        ? refuse(`too many groups (at most ${DIAGRAM_LIMITS.groups})`)
        : done({ groups: [...spec.groups, group] });
    }
    case "update_group": {
      const group = spec.groups.find((item) => item.id === change.group);
      if (group === undefined) return refuse(`unknown group "${change.group}"`);
      const label =
        change.label === undefined
          ? group.label
          : (diagramText(change.label, DIAGRAM_LIMITS.label) ?? group.id);
      const next: DiagramGroup = { ...group, label };
      return done({
        groups: replaced(
          spec.groups,
          withText(next, "description", change.description, DIAGRAM_LIMITS.text),
        ),
      });
    }
    case "remove_group":
      if (!spec.groups.some((item) => item.id === change.group)) {
        return refuse(`unknown group "${change.group}"`);
      }
      return done({
        groups: spec.groups.filter((item) => item.id !== change.group),
        nodes: spec.nodes.map((node) => {
          if (node.group !== change.group) return node;
          const { group: _group, ...rest } = node;
          return rest;
        }),
      });
    case "set_direction":
      return done({ direction: change.direction });
  }
}

/** Applies every change, or none. */
export function applyDiagramChanges(
  spec: DiagramSpec,
  changes: ReadonlyArray<DiagramChange>,
): DiagramApplyResult {
  let next = spec;
  for (const change of changes) {
    const result = applyDiagramChange(next, change);
    if (!result.ok) return result;
    next = result.spec;
  }
  return { ok: true, spec: next };
}

/** The label of the other node whose center is nearest to `id`'s. */
function nearestLabel(spec: DiagramSpec, layout: DiagramLayout, id: string): string | undefined {
  const own = layout.nodes.get(id);
  if (own === undefined) return undefined;
  const center = rectCenter(own);
  let best: { label: string; distance: number } | undefined;
  for (const node of spec.nodes) {
    const rect = node.id === id ? undefined : layout.nodes.get(node.id);
    if (rect === undefined) continue;
    const other = rectCenter(rect);
    const distance = Math.hypot(other.x - center.x, other.y - center.y);
    if (best === undefined || distance < best.distance) best = { label: node.label, distance };
  }
  return best?.label;
}

/** One sentence about `change`, with labels rather than ids. */
function describeChange(
  change: DiagramChange,
  before: DiagramSpec,
  after: DiagramSpec,
  layout: DiagramLayout,
): string {
  const label = (id: string) =>
    [...after.nodes, ...before.nodes].find((node) => node.id === id)?.label ?? id;
  const groupLabel = (spec: DiagramSpec, id: string) =>
    spec.groups.find((group) => group.id === id)?.label ?? id;
  const connection = (id: string, first = after) => {
    const edge = [...first.edges, ...before.edges].find((item) => item.id === id);
    return edge === undefined ? id : diagramLink(edge, label);
  };
  const joined = (parts: ReadonlyArray<string | false | undefined>, fallback: string) =>
    parts.filter((part) => typeof part === "string").join(", ") || fallback;

  switch (change.op) {
    case "move": {
      const near = nearestLabel(after, layout, change.node);
      return near === undefined
        ? `moved ${label(change.node)}`
        : `moved ${label(change.node)} next to ${near}`;
    }
    case "update_node": {
      const name = label(change.node);
      const old = before.nodes.find((node) => node.id === change.node);
      const left = old?.group === undefined ? "its group" : groupLabel(before, old.group);
      return joined(
        [
          change.label !== undefined && `renamed ${old?.label ?? change.node} to ${change.label}`,
          change.kind !== undefined && `changed ${name}'s kind to ${change.kind}`,
          change.status !== undefined &&
            (change.status === null
              ? `cleared ${name}'s status`
              : `set ${name}'s status to ${change.status}`),
          change.description !== undefined &&
            `${change.description === null ? "cleared" : "updated"} ${name}'s description`,
          change.tech !== undefined &&
            (change.tech === null
              ? `cleared ${name}'s tech`
              : `updated ${name}'s tech to ${change.tech}`),
          change.group !== undefined &&
            (change.group === null
              ? `took ${name} out of ${left}`
              : `moved ${name} into ${groupLabel(after, change.group)}`),
        ],
        `updated ${name}`,
      );
    }
    case "add_node":
      return `added ${change.node.label} (${change.node.kind})`;
    case "remove_node": {
      const count = before.edges.filter(
        (edge) => edge.from === change.node || edge.to === change.node,
      ).length;
      const lost = count === 0 ? "" : ` (and its ${count} connection${count === 1 ? "" : "s"})`;
      return `removed ${label(change.node)}${lost}`;
    }
    case "add_edge": {
      const { edge } = change;
      const text = edge.label === undefined ? "" : ` (label: ${edge.label})`;
      return `connected ${diagramLink(edge, label)}${text}`;
    }
    case "update_edge": {
      const link = connection(change.edge);
      return joined(
        [
          change.label !== undefined &&
            (change.label === null
              ? `removed the label of ${link}`
              : `relabeled ${link} to “${change.label}”`),
          change.style !== undefined &&
            `made ${link} ${change.style === "line" ? "a line without an arrow" : change.style}`,
        ],
        `updated ${link}`,
      );
    }
    case "remove_edge":
      return `disconnected ${connection(change.edge, before)}`;
    case "add_group":
      return `created the group ${change.group.label}`;
    case "update_group": {
      const old = groupLabel(before, change.group);
      const name = change.label ?? old;
      return joined(
        [
          change.label !== undefined && `renamed the group ${old} to ${change.label}`,
          change.description !== undefined &&
            `${change.description === null ? "cleared" : "updated"} the description of ${name}`,
        ],
        `updated the group ${name}`,
      );
    }
    case "remove_group": {
      const count = before.nodes.filter((node) => node.group === change.group).length;
      const freed =
        count === 0
          ? ""
          : count === 1
            ? " (its 1 node is now ungrouped)"
            : ` (its ${count} nodes are now ungrouped)`;
      return `removed the group ${groupLabel(before, change.group)}${freed}`;
    }
    case "set_direction":
      return change.direction === "LR"
        ? "laid the diagram out left to right"
        : "laid the diagram out top to bottom";
  }
}

/** A sentence for each of `changes`, which turned `before` into `after`. */
export function describeDiagramChanges(
  changes: ReadonlyArray<DiagramChange>,
  before: DiagramSpec,
  after: DiagramSpec,
): ReadonlyArray<string> {
  const layout = layoutDiagram(after);
  return changes.map((change) => describeChange(change, before, after, layout));
}

/**
 * The group a dropped node now belongs to, judged by the group boxes from before the drag, or
 * `undefined` when that hasn't changed (`null`: out of every group). Another group's box wins over
 * its own, and a node alone in its group stays in it.
 */
export function diagramGroupOnDrop(
  spec: DiagramSpec,
  before: DiagramLayout,
  after: DiagramLayout,
  nodeId: string,
): string | null | undefined {
  const node = spec.nodes.find((item) => item.id === nodeId);
  const rect = after.nodes.get(nodeId);
  if (node === undefined || rect === undefined) return undefined;
  const center = rectCenter(rect);
  const holds = (id: string) => {
    const box = before.groups.get(id);
    return box !== undefined && rectContains(box, center);
  };
  const current = node.group ?? null;
  const target =
    spec.groups.findLast((group) => group.id !== current && holds(group.id))?.id ??
    (current !== null && holds(current) ? current : null);
  const alone =
    current !== null && !spec.nodes.some((other) => other.id !== nodeId && other.group === current);
  return target === current || (target === null && alone) ? undefined : target;
}
