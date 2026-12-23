/**
 * A deterministic Sugiyama-style layout, ported from Gentle Desktop and kept cheap because it runs
 * on every edit. Groups sit in bands across the ranks, and edges run orthogonally.
 */

import type { DiagramSpec } from "@t3tools/contracts/diagram";

import {
  DIAGRAM_CORNER,
  isStraight,
  moveAlong,
  orthogonalPath,
  pathBounds,
  pathDistance,
  pathLabelPoint,
  rectAround,
  rectCenter,
  rectContains,
  rectInflate,
  rectsBounds,
  rectsIntersect,
  rectUnion,
  reversePath,
  type DiagramPath,
  type DiagramPoint,
  type DiagramRect,
} from "./geometry.ts";
import { isDiagramStyleNamed } from "./style.ts";

/** Room for the title, a two-line description and the kind and tech line. */
const DIAGRAM_NODE_WIDTH = 208;
const DIAGRAM_NODE_HEIGHT = 88;
/** Wide enough between ranks for a short edge label; gaps widen for longer ones. */
const DIAGRAM_RANK_GAP = 120;
const DIAGRAM_GROUP_PADDING = 20;
export const DIAGRAM_GROUP_HEADER = 26;
const NODE_GAP = 32;
const GROUP_GAP = 40;

const ORDER_SWEEPS = 4;
const TRANSPOSE_PASSES = 4;
/** How many bands of detour a link takes to stay out of one rank of a group's box. */
const BOX_COST = 1;
/** Cross-axis room a dummy takes in its cell, besides the usual gap. */
const DUMMY_SIZE = 8;
/** Ends nearer than this across the main axis count as aligned: the edge runs straight. */
const ALIGNED = 1;
/** Where channels may start in a rank gap: past the group boxes reaching into it. */
const CHANNEL_LEAD = DIAGRAM_GROUP_PADDING + 8;
const LOOP_REACH = 24;
const LOOP_SPAN = 36;
/** A label's height, so labels on neighboring runs can sit side by side. */
const PORT_GAP = 24;
const PORT_INSET = 14;
/** Label pills, estimated: 10.5 px text runs about 6.2 per character, plus the padding. */
const LABEL_CHARACTER = 6.2;
const LABEL_PADDING = 28;
export const DIAGRAM_LABEL_MAX_WIDTH = 240;
const LABEL_HEIGHT = 22;
const LABEL_LINE = 14;
const LABEL_CAPTION = 12;
const LABEL_CLEARANCE = 6;
const LABEL_STEP = 8;

/** Everything is keyed by id. A group without members has no box; an unlabeled edge no label. */
export interface DiagramLayout {
  readonly nodes: ReadonlyMap<string, DiagramRect>;
  readonly groups: ReadonlyMap<string, DiagramRect>;
  readonly edges: ReadonlyMap<string, DiagramPath>;
  readonly labels: ReadonlyMap<string, DiagramPoint>;
  readonly bounds: DiagramRect;
}

interface Size {
  readonly w: number;
  readonly h: number;
}

/** A node, or a dummy carrying a link through a rank it skips. */
interface Vertex {
  rank: number;
  readonly size: number;
  /** The cross-axis center. */
  cross: number;
  readonly up: Vertex[];
  readonly down: Vertex[];
}

interface NodeVertex extends Vertex {
  readonly id: string;
  readonly group: string | null;
  readonly pinned: DiagramPoint | undefined;
}

/** An edge between two nodes from its lower rank to its higher one. */
interface Link {
  readonly edgeId: string;
  readonly low: NodeVertex;
  readonly high: NodeVertex;
  /** The edge closes a cycle, so it runs from `high` to `low`. */
  readonly reversed: boolean;
  readonly dummies: Vertex[];
  readonly label: Size | undefined;
}

/** The vertices of one band in one rank, in cross-axis order. */
interface Cell {
  items: Vertex[];
}

/** What a band takes whole: a group, or a node without one. */
interface Block {
  readonly group: string | null;
  readonly members: ReadonlyArray<NodeVertex>;
  readonly first: number;
  readonly last: number;
}

interface Band {
  /** One per rank. */
  readonly cells: ReadonlyArray<Cell>;
  extent: number;
  start: number;
}

/** A label pill's estimated size; `caption` adds the line naming the edge's style. */
export function diagramLabelSize(text: string, caption: boolean): Size {
  const w = Array.from(text).length * LABEL_CHARACTER + LABEL_PADDING;
  return {
    w: Math.min(w, DIAGRAM_LABEL_MAX_WIDTH),
    h:
      LABEL_HEIGHT + (w > DIAGRAM_LABEL_MAX_WIDTH ? LABEL_LINE : 0) + (caption ? LABEL_CAPTION : 0),
  };
}

interface Ends {
  readonly from: NodeVertex;
  readonly to: NodeVertex;
}

/** Edges a depth-first walk (in spec order) finds pointing back into its own path. */
function backEdges<Edge extends Ends>(
  vertices: Iterable<NodeVertex>,
  edges: ReadonlyArray<Edge>,
): ReadonlySet<Edge> {
  const outgoing = Map.groupBy(edges, (edge) => edge.from);
  const state = new Map<NodeVertex, "open" | "done">();
  const back = new Set<Edge>();
  for (const root of vertices) {
    if (state.has(root)) continue;
    const visit = (vertex: NodeVertex) => {
      state.set(vertex, "open");
      return { vertex, rest: (outgoing.get(vertex) ?? []).values() };
    };
    const stack = [visit(root)];
    for (let top = stack.at(-1); top !== undefined; top = stack.at(-1)) {
      const next = top.rest.next();
      if (next.done === true) {
        state.set(top.vertex, "done");
        stack.pop();
      } else if (state.get(next.value.to) === "open") {
        back.add(next.value);
      } else if (!state.has(next.value.to)) {
        stack.push(visit(next.value.to));
      }
    }
  }
  return back;
}

/** Ranks every vertex one after its furthest predecessor; returns them in topological order. */
function rankByLongestPath(
  vertices: Iterable<NodeVertex>,
  links: ReadonlyArray<Link>,
): ReadonlyArray<NodeVertex> {
  const outgoing = Map.groupBy(links, (link) => link.low);
  const waiting = new Map<NodeVertex, number>();
  for (const link of links) waiting.set(link.high, (waiting.get(link.high) ?? 0) + 1);
  const queue = [...vertices].filter((vertex) => !waiting.has(vertex));
  for (const vertex of queue) {
    for (const { high } of outgoing.get(vertex) ?? []) {
      high.rank = Math.max(high.rank, vertex.rank + 1);
      const left = (waiting.get(high) ?? 1) - 1;
      waiting.set(high, left);
      if (left === 0) queue.push(high);
    }
  }
  return queue;
}

/**
 * Moves what only feeds a later step up to that step. No move lengthens the links in total: a
 * vertex goes later when it has at least as many links out as in, then back again when nothing
 * before it followed.
 */
function tightenRanks(order: ReadonlyArray<NodeVertex>, links: ReadonlyArray<Link>): void {
  const outgoing = Map.groupBy(links, (link) => link.low);
  const incoming = Map.groupBy(links, (link) => link.high);
  for (const vertex of [...order].reverse()) {
    const out = outgoing.get(vertex) ?? [];
    if (out.length === 0 || out.length < (incoming.get(vertex)?.length ?? 0)) continue;
    vertex.rank = Math.min(...out.map((link) => link.high.rank)) - 1;
  }
  for (const vertex of order) {
    const into = incoming.get(vertex) ?? [];
    if (into.length === 0 || into.length < (outgoing.get(vertex)?.length ?? 0)) continue;
    vertex.rank = Math.max(...into.map((link) => link.low.rank)) + 1;
  }
}

/**
 * Ranks the nodes without links: into the emptiest ranks of their group, or in a grid when the
 * whole group has none. Those without a group line up along the flow.
 */
function rankLoose(vertices: ReadonlyArray<NodeVertex>, linked: ReadonlySet<NodeVertex>): void {
  const flow = Math.max(-1, ...Array.from(linked, (vertex) => vertex.rank)) + 1;
  for (const [group, members] of Map.groupBy(vertices, (vertex) => vertex.group)) {
    const loose = members.filter((vertex) => !linked.has(vertex));
    const ranks = members.flatMap((vertex) => (linked.has(vertex) ? [vertex.rank] : []));
    if (group === null || ranks.length === 0) {
      const square = Math.ceil(Math.sqrt(loose.length));
      const columns = group === null ? Math.max(square, flow) : square;
      for (const [index, vertex] of loose.entries()) vertex.rank = index % columns;
      continue;
    }
    const first = Math.min(...ranks);
    const counts = Array.from({ length: Math.max(...ranks) - first + 1 }, () => 0);
    for (const rank of ranks) counts[rank - first] = (counts[rank - first] ?? 0) + 1;
    for (const vertex of loose) {
      const emptiest = counts.indexOf(Math.min(...counts));
      counts[emptiest] = (counts[emptiest] ?? 0) + 1;
      vertex.rank = first + emptiest;
    }
  }
}

function blocksOf(
  groupIds: ReadonlyArray<string>,
  vertices: ReadonlyArray<NodeVertex>,
): ReadonlyArray<Block> {
  const members = Map.groupBy(vertices, (vertex) => vertex.group);
  const block = (group: string | null, own: ReadonlyArray<NodeVertex>): Block => {
    const ranks = own.map((vertex) => vertex.rank);
    return { group, members: own, first: Math.min(...ranks), last: Math.max(...ranks) };
  };
  return [
    ...(members.get(null) ?? []).map((vertex) => block(null, [vertex])),
    ...groupIds.flatMap((id) => {
      const own = members.get(id);
      return own === undefined ? [] : [block(id, own)];
    }),
  ];
}

/** Whether two blocks can share a band: a group's box must not reach over anything else. */
function sharesBand(a: Block, b: Block): boolean {
  return (a.group === null && b.group === null) || a.last < b.first || b.last < a.first;
}

/**
 * The blocks of each band, in cross-axis order. The block most linked to the ones already placed
 * goes next, to the band nearest to them that has its ranks free, else to a new one on the side
 * that pulls more. Ties go to the most linked block, then to spec order.
 */
function stackBlocks(
  blocks: ReadonlyArray<Block>,
  links: ReadonlyArray<Link>,
): ReadonlyArray<ReadonlyArray<Block>> {
  const blockOf = new Map(
    blocks.flatMap((block) => block.members.map((vertex) => [vertex, block] as const)),
  );
  const weights = new Map<Block, Map<Block, number>>(blocks.map((block) => [block, new Map()]));
  for (const { low, high } of links) {
    const a = blockOf.get(low);
    const b = blockOf.get(high);
    if (a === undefined || b === undefined || a === b) continue;
    weights.get(a)?.set(b, (weights.get(a)?.get(b) ?? 0) + 1);
    weights.get(b)?.set(a, (weights.get(b)?.get(a) ?? 0) + 1);
  }
  const total = new Map(
    blocks.map((block) => [
      block,
      [...(weights.get(block)?.values() ?? [])].reduce((sum, weight) => sum + weight, 0),
    ]),
  );
  const bands: Array<Array<Block>> = [];
  const pull = new Map<Block, number>();
  const left = new Set(blocks);
  while (left.size > 0) {
    let next: Block | undefined;
    for (const block of left) {
      const gain =
        next === undefined
          ? 1
          : (pull.get(block) ?? 0) - (pull.get(next) ?? 0) ||
            (total.get(block) ?? 0) - (total.get(next) ?? 0);
      if (gain > 0) next = block;
    }
    if (next === undefined) break;
    const block = next;
    left.delete(block);
    const linkedTo = bands.map((band) =>
      band.reduce((sum, other) => sum + (weights.get(block)?.get(other) ?? 0), 0),
    );
    const nearness = (index: number) =>
      linkedTo.reduce((sum, weight, other) => sum + weight / (1 + Math.abs(other - index)), 0);
    const fitting = bands.flatMap((band, index) =>
      band.every((other) => sharesBand(block, other)) ? [{ index, near: nearness(index) }] : [],
    );
    const best = fitting.reduce<(typeof fitting)[number] | undefined>(
      (found, place) => (found === undefined || place.near > found.near ? place : found),
      undefined,
    );
    const above = nearness(-1);
    const below = nearness(bands.length);
    if (best !== undefined && best.near >= Math.max(above, below)) bands[best.index]?.push(block);
    else if (above > below) bands.unshift([block]);
    else bands.push([block]);
    for (const [other, weight] of weights.get(block) ?? []) {
      pull.set(other, (pull.get(other) ?? 0) + weight);
    }
  }
  return bands;
}

/** Cross-axis length of a cell's vertices laid end to end. */
function cellExtent(cell: Cell): number {
  return cell.items.reduce((sum, vertex) => sum + vertex.size + NODE_GAP, -NODE_GAP);
}

/** Centers a cell in its band and spaces its vertices by size. */
function spaceCell(band: Band, cell: Cell): void {
  let cursor = band.start + (band.extent - cellExtent(cell)) / 2;
  for (const vertex of cell.items) {
    vertex.cross = cursor + vertex.size / 2;
    cursor += vertex.size + NODE_GAP;
  }
}

/** Sorts every cell of a rank by the mean position of its neighbors in the rank before or after. */
function sweepRank(bands: ReadonlyArray<Band>, rank: number, side: "up" | "down"): void {
  for (const band of bands) {
    const cell = band.cells[rank];
    if (cell === undefined || cell.items.length < 2) continue;
    cell.items = cell.items
      .map((vertex) => {
        const near = vertex[side];
        return {
          vertex,
          key:
            near.length === 0
              ? vertex.cross
              : near.reduce((sum, other) => sum + other.cross, 0) / near.length,
        };
      })
      .sort((a, b) => a.key - b.key)
      .map(({ vertex }) => vertex);
    spaceCell(band, cell);
  }
}

/** Whether swapping two cell neighbors, `first` before `second`, removes crossings. */
function swapHelps(first: Vertex, second: Vertex): boolean {
  let kept = 0;
  let swapped = 0;
  for (const side of ["up", "down"] as const) {
    for (const a of first[side]) {
      for (const b of second[side]) {
        if (a.cross > b.cross) kept += 1;
        else if (a.cross < b.cross) swapped += 1;
      }
    }
  }
  return swapped < kept;
}

/** Swaps neighbors within cells while that removes crossings. */
function transpose(bands: ReadonlyArray<Band>): void {
  for (let pass = 0; pass < TRANSPOSE_PASSES; pass += 1) {
    let improved = false;
    for (const { cells } of bands) {
      for (const { items } of cells) {
        for (let index = 1; index < items.length; index += 1) {
          const first = items[index - 1];
          const second = items[index];
          if (first === undefined || second === undefined || !swapHelps(first, second)) continue;
          const start = first.cross - first.size / 2;
          items[index - 1] = second;
          items[index] = first;
          second.cross = start + second.size / 2;
          first.cross = start + second.size + NODE_GAP + first.size / 2;
          improved = true;
        }
      }
    }
    if (!improved) return;
  }
}

/** Pairs out of order, by merge sort. */
function inversions(values: ReadonlyArray<number>): {
  readonly sorted: ReadonlyArray<number>;
  readonly count: number;
} {
  if (values.length < 2) return { sorted: values, count: 0 };
  const middle = values.length >> 1;
  const left = inversions(values.slice(0, middle));
  const right = inversions(values.slice(middle));
  const sorted: number[] = [];
  let count = left.count + right.count;
  let i = 0;
  for (const value of right.sorted) {
    for (let next = left.sorted[i]; next !== undefined && next <= value; next = left.sorted[i]) {
      sorted.push(next);
      i += 1;
    }
    count += left.sorted.length - i;
    sorted.push(value);
  }
  return { sorted: [...sorted, ...left.sorted.slice(i)], count };
}

/** Crossings between links of neighboring ranks. */
function countCrossings(bands: ReadonlyArray<Band>, rankCount: number): number {
  let total = 0;
  for (let rank = 0; rank < rankCount - 1; rank += 1) {
    const pairs = bands.flatMap((band) =>
      (band.cells[rank]?.items ?? []).flatMap((vertex) =>
        vertex.down.map((other) => ({ from: vertex.cross, to: other.cross })),
      ),
    );
    pairs.sort((a, b) => a.from - b.from || a.to - b.to);
    total += inversions(pairs.map((pair) => pair.to)).count;
  }
  return total;
}

/** Alternating sweeps, each followed by swaps; the order with the fewest crossings wins. */
function orderCells(bands: ReadonlyArray<Band>, rankCount: number): void {
  const cells = bands.flatMap((band) => band.cells.map((cell) => ({ band, cell })));
  const spaceAll = () => {
    for (const { band, cell } of cells) spaceCell(band, cell);
  };
  spaceAll();
  let best = countCrossings(bands, rankCount);
  let order = cells.map(({ cell }) => [...cell.items]);
  for (let sweep = 0; sweep < 2 * ORDER_SWEEPS && best > 0; sweep += 1) {
    if (sweep % 2 === 0) {
      for (let rank = 1; rank < rankCount; rank += 1) sweepRank(bands, rank, "up");
    } else {
      for (let rank = rankCount - 2; rank >= 0; rank -= 1) sweepRank(bands, rank, "down");
    }
    transpose(bands);
    const count = countCrossings(bands, rankCount);
    if (count < best) {
      best = count;
      order = cells.map(({ cell }) => [...cell.items]);
    }
  }
  for (const [index, { cell }] of cells.entries()) cell.items = order[index] ?? cell.items;
  spaceAll();
}

/** How far channels stay from the side edges arrive at; in TB a group's title reaches in too. */
function channelTrail(leftRight: boolean): number {
  return CHANNEL_LEAD + (leftRight ? 0 : DIAGRAM_GROUP_HEADER);
}

/** The gap after every rank, widened where a label spanning just that gap would not fit. */
function rankGaps(
  rankCount: number,
  links: ReadonlyArray<Link>,
  leftRight: boolean,
): ReadonlyArray<number> {
  const channelsEnd = DIAGRAM_RANK_GAP - channelTrail(leftRight);
  return Array.from({ length: rankCount }, (_, rank) =>
    links.reduce((gap, { low, high, label }) => {
      if (label === undefined || low.rank !== rank || high.rank !== rank + 1) return gap;
      const along = leftRight ? label.w : label.h;
      return Math.max(gap, channelsEnd + DIAGRAM_CORNER + along + 2 * LABEL_CLEARANCE);
    }, DIAGRAM_RANK_GAP),
  );
}

export interface DiagramJog<Key> {
  readonly key: Key;
  /** The cross position it enters the gap at, and the one it leaves at. */
  readonly enter: number;
  readonly leave: number;
}

/**
 * Main-axis positions, evenly spaced from `low` to `high`, for the cross runs sharing one gap.
 * Among jogs heading toward higher crosses, the one entering furthest along turns first, which
 * never crosses more than the other way round; jogs heading back mirror that.
 */
export function diagramChannels<Key>(
  jogs: ReadonlyArray<DiagramJog<Key>>,
  low: number,
  high: number,
): ReadonlyMap<Key, number> {
  const ahead = (jog: DiagramJog<Key>) => jog.leave > jog.enter;
  const sorted = [...jogs].sort((a, b) => {
    if (ahead(a) !== ahead(b)) return ahead(a) ? -1 : 1;
    const order = a.enter - b.enter || a.leave - b.leave;
    return ahead(a) ? -order : order;
  });
  return new Map(
    sorted.map((jog, index) => [jog.key, low + ((high - low) * (index + 1)) / (sorted.length + 1)]),
  );
}

/**
 * Offsets of the ports along one side: links spread around the middle in the order of the cross
 * position they head to, so they neither share a run nor cross on the way out.
 */
function spreadPorts(
  side: ReadonlyArray<{ readonly link: Link; readonly toward: number }>,
  length: number,
): ReadonlyArray<readonly [Link, number]> {
  const last = side.length - 1;
  const gap = last < 1 ? 0 : Math.min(PORT_GAP, Math.max(0, length - 2 * PORT_INSET) / last);
  return [...side]
    .sort((a, b) => a.toward - b.toward)
    .map(({ link }, index) => [link, (index - last / 2) * gap] as const);
}

/** Orthogonal paths for the links whose ends are both placed automatically. */
function routeLinks(
  links: ReadonlyArray<Link>,
  rects: ReadonlyMap<Vertex, DiagramRect>,
  starts: ReadonlyArray<number>,
  leftRight: boolean,
): ReadonlyMap<string, DiagramPath> {
  const side = leftRight ? DIAGRAM_NODE_HEIGHT : DIAGRAM_NODE_WIDTH;
  const mainSize = leftRight ? DIAGRAM_NODE_WIDTH : DIAGRAM_NODE_HEIGHT;
  const outPorts = new Map(
    [...Map.groupBy(links, (link) => link.low).values()].flatMap((leaving) =>
      spreadPorts(
        leaving.map((link) => ({ link, toward: (link.dummies[0] ?? link.high).cross })),
        side,
      ),
    ),
  );
  const inPorts = new Map(
    [...Map.groupBy(links, (link) => link.high).values()].flatMap((arriving) =>
      spreadPorts(
        arriving.map((link) => ({ link, toward: (link.dummies.at(-1) ?? link.low).cross })),
        side,
      ),
    ),
  );

  const legs = new Map<Link, Array<DiagramJog<object>>>();
  const gaps = new Map<number, Array<DiagramJog<object>>>();
  for (const link of links) {
    const crosses = [
      link.low.cross + (outPorts.get(link) ?? 0),
      ...link.dummies.map((dummy) => dummy.cross),
      link.high.cross + (inPorts.get(link) ?? 0),
    ];
    let previous: number | undefined;
    const steps: Array<DiagramJog<object>> = [];
    for (const [index, cross] of crosses.entries()) {
      // A step smaller than ALIGNED keeps the previous position, so near-aligned ends run straight.
      const next =
        previous !== undefined && Math.abs(cross - previous) < ALIGNED ? previous : cross;
      if (previous !== undefined) {
        const jog = { key: {}, enter: previous, leave: next };
        steps.push(jog);
        if (next !== previous) {
          const rank = link.low.rank + index - 1;
          gaps.set(rank, [...(gaps.get(rank) ?? []), jog]);
        }
      }
      previous = next;
    }
    legs.set(link, steps);
  }

  const channels = new Map<object, number>();
  for (const [rank, jogs] of gaps) {
    // Channels keep to the base gap's zone at the leaving side; a widened gap leaves its room to
    // the labels on the arriving runs.
    const start = (starts[rank] ?? 0) + mainSize;
    const low = start + CHANNEL_LEAD;
    const high = Math.max(low, start + DIAGRAM_RANK_GAP - channelTrail(leftRight));
    for (const [key, main] of diagramChannels(jogs, low, high)) channels.set(key, main);
  }

  const at = (main: number, cross: number): DiagramPoint =>
    leftRight ? { x: main, y: cross } : { x: cross, y: main };
  return new Map(
    links.flatMap((link) => {
      const from = rects.get(link.low);
      const to = rects.get(link.high);
      const steps = legs.get(link) ?? [];
      const first = steps[0];
      const last = steps.at(-1);
      if (from === undefined || to === undefined || first === undefined || last === undefined) {
        return [];
      }
      const path = orthogonalPath([
        at(leftRight ? from.x + from.w : from.y + from.h, first.enter),
        ...steps.flatMap((jog) => {
          const main = channels.get(jog.key);
          return main === undefined ? [] : [at(main, jog.enter), at(main, jog.leave)];
        }),
        at(leftRight ? to.x : to.y, last.leave),
      ]);
      return [[link.edgeId, link.reversed ? reversePath(path) : path] as const];
    }),
  );
}

/** Two boxes placed by hand: out of the sides facing each other, with the elbow halfway. */
function connectBoxes(a: DiagramRect, b: DiagramRect): DiagramPath {
  const from = rectCenter(a);
  const to = rectCenter(b);
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const gapX = Math.max(b.x - (a.x + a.w), a.x - (b.x + b.w));
  const gapY = Math.max(b.y - (a.y + a.h), a.y - (b.y + b.h));
  const acrossX = Math.abs(dx) >= Math.abs(dy) ? gapX > 0 || gapY <= 0 : gapX > 0 && gapY <= 0;
  if (acrossX) {
    const start = { x: dx >= 0 ? a.x + a.w : a.x, y: from.y };
    const end = { x: dx >= 0 ? b.x : b.x + b.w, y: to.y };
    const middle = (start.x + end.x) / 2;
    return orthogonalPath(
      Math.abs(dy) < ALIGNED
        ? [start, end]
        : [start, { x: middle, y: start.y }, { x: middle, y: end.y }, end],
    );
  }
  const start = { x: from.x, y: dy >= 0 ? a.y + a.h : a.y };
  const end = { x: to.x, y: dy >= 0 ? b.y : b.y + b.h };
  const middle = (start.y + end.y) / 2;
  return orthogonalPath(
    Math.abs(dx) < ALIGNED
      ? [start, end]
      : [start, { x: start.x, y: middle }, { x: end.x, y: middle }, end],
  );
}

/** Out of the side no routed edge uses (the top in LR, the right in TB) and back. */
function selfLoop(rect: DiagramRect, leftRight: boolean): DiagramPath {
  const center = rectCenter(rect);
  const half = LOOP_SPAN / 2;
  if (leftRight) {
    const top = rect.y - LOOP_REACH;
    return orthogonalPath([
      { x: center.x + half, y: rect.y },
      { x: center.x + half, y: top },
      { x: center.x - half, y: top },
      { x: center.x - half, y: rect.y },
    ]);
  }
  const side = rect.x + rect.w;
  return orthogonalPath([
    { x: side, y: center.y - half },
    { x: side + LOOP_REACH, y: center.y - half },
    { x: side + LOOP_REACH, y: center.y + half },
    { x: side, y: center.y + half },
  ]);
}

/** The course of an edge that isn't routed between ranks. */
function directPath(from: DiagramRect, to: DiagramRect, leftRight: boolean): DiagramPath {
  return from === to ? selfLoop(from, leftRight) : connectBoxes(from, to);
}

function groupBox(members: ReadonlyArray<DiagramRect>): DiagramRect | undefined {
  const around = rectsBounds(members);
  if (around === undefined) return undefined;
  const box = rectInflate(around, DIAGRAM_GROUP_PADDING);
  return { ...box, y: box.y - DIAGRAM_GROUP_HEADER, h: box.h + DIAGRAM_GROUP_HEADER };
}

interface Run {
  readonly from: DiagramPoint;
  readonly to: DiagramPoint;
}

/** Whether an axis-aligned run passes through the inside of `rect`. */
function runsUnder({ from, to }: Run, rect: DiagramRect): boolean {
  if (Math.abs(from.y - to.y) < 1e-3) {
    return (
      from.y > rect.y &&
      from.y < rect.y + rect.h &&
      Math.min(from.x, to.x) < rect.x + rect.w &&
      Math.max(from.x, to.x) > rect.x
    );
  }
  return (
    Math.abs(from.x - to.x) < 1e-3 &&
    from.x > rect.x &&
    from.x < rect.x + rect.w &&
    Math.min(from.y, to.y) < rect.y + rect.h &&
    Math.max(from.y, to.y) > rect.y
  );
}

/**
 * Each labelled edge's label center, on its straight runs: main-axis runs the label fits on first,
 * then other runs it fits on, then the rest, longest first, sliding along each from its middle. An
 * edge takes the first spot clear of nodes, earlier labels and other edges, or the least clashing.
 */
function placeLabels(
  edges: ReadonlyMap<string, DiagramPath>,
  sizes: ReadonlyMap<string, Size>,
  nodes: ReadonlyArray<DiagramRect>,
  leftRight: boolean,
): ReadonlyMap<string, DiagramPoint> {
  if (sizes.size === 0) return new Map();
  const runs = Array.from(edges, ([id, path]) => ({
    id,
    path,
    runs: path.filter(isStraight),
  }));
  const everyRun = runs.flatMap((edge) => edge.runs.map((run) => ({ id: edge.id, run })));
  const placed: DiagramRect[] = [];
  const labels = new Map<string, DiagramPoint>();
  for (const { id, path, runs: own } of runs) {
    const size = sizes.get(id);
    if (size === undefined) continue;
    const candidates = own
      .map((run) => {
        const length = Math.hypot(run.to.x - run.from.x, run.to.y - run.from.y);
        const horizontal = Math.abs(run.to.x - run.from.x) >= Math.abs(run.to.y - run.from.y);
        const along = horizontal ? size.w : size.h;
        const fits = length >= along + 2 * LABEL_CLEARANCE;
        return {
          run,
          length,
          along,
          preference: fits ? (horizontal === leftRight ? 0 : 1) : 2,
        };
      })
      .sort((a, b) => a.preference - b.preference || b.length - a.length);
    let best: { hard: number; soft: number; point: DiagramPoint } | undefined;
    search: for (const { run, length, along } of candidates) {
      const direction = {
        x: (run.to.x - run.from.x) / length,
        y: (run.to.y - run.from.y) / length,
      };
      const middle = { x: (run.from.x + run.to.x) / 2, y: (run.from.y + run.to.y) / 2 };
      const tries = Math.floor(Math.max(0, (length - along) / 2 - LABEL_CLEARANCE) / LABEL_STEP);
      // Only what the label can reach while sliding along this run.
      const reach = rectUnion(
        rectAround(moveAlong(middle, direction, tries * LABEL_STEP), size.w, size.h),
        rectAround(moveAlong(middle, direction, -tries * LABEL_STEP), size.w, size.h),
      );
      const solid = [...placed, ...nodes].filter((rect) => rectsIntersect(rect, reach));
      const passing = everyRun.filter((other) => other.id !== id && runsUnder(other.run, reach));
      for (let attempt = 0; attempt <= 2 * tries; attempt += 1) {
        const step = Math.ceil(attempt / 2) * LABEL_STEP;
        const point = moveAlong(middle, direction, attempt % 2 === 1 ? step : -step);
        const box = rectAround(point, size.w, size.h);
        const hard = solid.filter((rect) => rectsIntersect(rect, box)).length;
        const soft = hard > 0 ? 0 : passing.filter((other) => runsUnder(other.run, box)).length;
        if (best === undefined || hard < best.hard || (hard === best.hard && soft < best.soft)) {
          best = { hard, soft, point };
        }
        if (hard === 0 && soft === 0) break search;
      }
    }
    const point = best?.point ?? pathLabelPoint(path);
    placed.push(rectAround(point, size.w, size.h));
    labels.set(id, point);
  }
  return labels;
}

/**
 * Lays out a diagram. Every node is placed as if none were pinned and pinned ones (`x` and `y` set)
 * are moved afterwards, so dragging one node never moves the others.
 */
export function layoutDiagram(spec: DiagramSpec): DiagramLayout {
  const leftRight = spec.direction === "LR";
  const nodeSize = leftRight ? DIAGRAM_NODE_HEIGHT : DIAGRAM_NODE_WIDTH;
  const mainSize = leftRight ? DIAGRAM_NODE_WIDTH : DIAGRAM_NODE_HEIGHT;
  const groupIds = spec.groups.map((group) => group.id);
  const knownGroups = new Set(groupIds);
  const vertices = new Map<string, NodeVertex>(
    spec.nodes.map((node) => [
      node.id,
      {
        id: node.id,
        group: node.group !== undefined && knownGroups.has(node.group) ? node.group : null,
        rank: 0,
        size: nodeSize,
        cross: 0,
        up: [],
        down: [],
        pinned: node.x === undefined || node.y === undefined ? undefined : { x: node.x, y: node.y },
      },
    ]),
  );

  const labelSizes = new Map(
    spec.edges.flatMap((edge) =>
      edge.label === undefined || edge.label === ""
        ? []
        : [[edge.id, diagramLabelSize(edge.label, isDiagramStyleNamed(edge.style))] as const],
    ),
  );
  const ends = spec.edges.flatMap((edge) => {
    const from = vertices.get(edge.from);
    const to = vertices.get(edge.to);
    return from === undefined || to === undefined || from === to
      ? []
      : [{ edgeId: edge.id, from, to }];
  });
  const back = backEdges(vertices.values(), ends);
  const links = ends.map((end): Link => {
    const reversed = back.has(end);
    return {
      edgeId: end.edgeId,
      low: reversed ? end.to : end.from,
      high: reversed ? end.from : end.to,
      reversed,
      dummies: [],
      label: labelSizes.get(end.edgeId),
    };
  });
  const forward = links.filter((link) => !link.reversed);
  tightenRanks(rankByLongestPath(vertices.values(), forward), forward);
  const linked = new Set(links.flatMap((link) => [link.low, link.high]));
  rankLoose([...vertices.values()], linked);

  const rankCount = Math.max(-1, ...Array.from(vertices.values(), (vertex) => vertex.rank)) + 1;
  const everyBlock = blocksOf(groupIds, [...vertices.values()]);
  // Nodes with neither a group nor links get a row of their own, beside the flow and not in it.
  const isAside = (block: Block) =>
    block.group === null && block.members.every((vertex) => !linked.has(vertex));
  const aside = everyBlock.filter(isAside);
  const stacks = [
    ...stackBlocks(
      everyBlock.filter((block) => !isAside(block)),
      links,
    ),
    ...(aside.length === 0 ? [] : [aside]),
  ];
  const bandOf = new Map(
    stacks.flatMap((blocks, index) =>
      blocks.flatMap((block) => block.members.map((vertex) => [vertex, index] as const)),
    ),
  );
  const rows = stacks.map(() => Array.from({ length: rankCount }, (): Vertex[] => []));
  for (const [vertex, band] of bandOf) rows[band]?.[vertex.rank]?.push(vertex);

  // A link skipping ranks keeps to one band: near both ends, its higher-rank one first, and out of
  // the boxes of other groups.
  for (const link of links) {
    const { low, high } = link;
    const skipped = Array.from({ length: high.rank - low.rank - 1 }, (_, i) => low.rank + 1 + i);
    const from = bandOf.get(low) ?? 0;
    const to = bandOf.get(high) ?? 0;
    let band = to;
    let least = Infinity;
    if (skipped.length > 0) {
      for (const index of stacks.keys()) {
        const foreign = (stacks[index] ?? []).filter(
          ({ group }) => group !== null && group !== low.group && group !== high.group,
        );
        const boxed = skipped.filter((rank) =>
          foreign.some((block) => block.first <= rank && rank <= block.last),
        );
        const cost = boxed.length * BOX_COST + Math.abs(index - from) + Math.abs(index - to) * 1.01;
        if (cost < least) [band, least] = [index, cost];
      }
    }
    let previous: Vertex = low;
    for (const rank of skipped) {
      const dummy: Vertex = { rank, size: DUMMY_SIZE, cross: 0, up: [previous], down: [] };
      previous.down.push(dummy);
      link.dummies.push(dummy);
      rows[band]?.[rank]?.push(dummy);
      previous = dummy;
    }
    previous.down.push(high);
    high.up.push(previous);
  }

  let cursor = 0;
  const bands = rows.map((row, index): Band => {
    // Without links there is no neighbor to center on: fillers keep the rows of the grid level.
    const loose = row.flat().every(({ up, down }) => up.length === 0 && down.length === 0);
    const tallest = loose ? Math.max(0, ...row.map((items) => items.length)) : 0;
    const cells = row.map((items, rank) => ({
      items: [
        ...items,
        ...Array.from({ length: Math.max(0, tallest - items.length) }, (): Vertex => ({
          rank,
          size: nodeSize,
          cross: 0,
          up: [],
          down: [],
        })),
      ],
    }));
    const extent = Math.max(0, ...cells.map(cellExtent));
    const grouped = stacks[index]?.some((block) => block.group !== null) ?? false;
    const lead = grouped ? DIAGRAM_GROUP_PADDING + (leftRight ? DIAGRAM_GROUP_HEADER : 0) : 0;
    const start = cursor + lead;
    cursor = start + extent + (grouped ? DIAGRAM_GROUP_PADDING : 0) + GROUP_GAP;
    return { cells, extent, start };
  });
  orderCells(bands, rankCount);

  let main = 0;
  const starts = rankGaps(rankCount, links, leftRight).map((gap) => {
    const start = main;
    main += mainSize + gap;
    return start;
  });
  const rects = new Map<NodeVertex, DiagramRect>();
  const nodes = new Map<string, DiagramRect>();
  for (const vertex of vertices.values()) {
    const along = starts[vertex.rank] ?? 0;
    const across = vertex.cross - nodeSize / 2;
    const place = vertex.pinned ?? (leftRight ? { x: along, y: across } : { x: across, y: along });
    const rect = { ...place, w: DIAGRAM_NODE_WIDTH, h: DIAGRAM_NODE_HEIGHT };
    rects.set(vertex, rect);
    nodes.set(vertex.id, rect);
  }

  const groups = new Map<string, DiagramRect>();
  for (const id of groupIds) {
    const box = groupBox(
      Array.from(rects)
        .filter(([vertex]) => vertex.group === id)
        .map(([, rect]) => rect),
    );
    if (box !== undefined) groups.set(id, box);
  }

  // Edges touching a pinned node connect directly.
  const routed = routeLinks(
    links.filter((link) => link.low.pinned === undefined && link.high.pinned === undefined),
    rects,
    starts,
    leftRight,
  );
  const edges = new Map<string, DiagramPath>();
  for (const edge of spec.edges) {
    const from = nodes.get(edge.from);
    const to = nodes.get(edge.to);
    if (from === undefined || to === undefined) continue;
    edges.set(edge.id, routed.get(edge.id) ?? directPath(from, to, leftRight));
  }
  const labels = placeLabels(edges, labelSizes, [...nodes.values()], leftRight);

  const bounds = rectsBounds([
    ...nodes.values(),
    ...groups.values(),
    ...Array.from(edges.values(), pathBounds),
    ...Array.from(labels).flatMap(([id, point]) => {
      const size = labelSizes.get(id);
      return size === undefined ? [] : [rectAround(point, size.w, size.h)];
    }),
  ]);
  return { nodes, groups, edges, labels, bounds: bounds ?? { x: 0, y: 0, w: 0, h: 0 } };
}

/**
 * `layout` with the nodes `ids`, which it already has pinned, moved by `by`: one frame of a drag.
 * What they don't touch stays the same object, so a canvas redraws only the rest. Labels on their
 * edges sit midway; finding them free spots waits for the full layout on drop.
 */
export function moveDiagramNodes(
  spec: DiagramSpec,
  layout: DiagramLayout,
  ids: ReadonlyArray<string>,
  by: DiagramPoint,
): DiagramLayout {
  const moving = new Set(ids);
  const nodes = new Map(layout.nodes);
  for (const id of moving) {
    const rect = nodes.get(id);
    if (rect !== undefined) nodes.set(id, { ...rect, x: rect.x + by.x, y: rect.y + by.y });
  }
  const groups = new Map(layout.groups);
  const touched = new Set(spec.nodes.flatMap((node) => (moving.has(node.id) ? node.group : [])));
  for (const id of groups.keys()) {
    if (!touched.has(id)) continue;
    const box = groupBox(
      spec.nodes.flatMap((node) => (node.group === id ? (nodes.get(node.id) ?? []) : [])),
    );
    if (box !== undefined) groups.set(id, box);
  }
  const edges = new Map(layout.edges);
  const labels = new Map(layout.labels);
  for (const edge of spec.edges) {
    if (!moving.has(edge.from) && !moving.has(edge.to)) continue;
    const from = nodes.get(edge.from);
    const to = nodes.get(edge.to);
    if (from === undefined || to === undefined) continue;
    const path = directPath(from, to, spec.direction === "LR");
    edges.set(edge.id, path);
    if (labels.has(edge.id)) labels.set(edge.id, pathLabelPoint(path));
  }
  return { ...layout, nodes, groups, edges, labels };
}

/** The topmost node containing `point`. */
export function diagramNodeAt(layout: DiagramLayout, point: DiagramPoint): string | undefined {
  let found: string | undefined;
  for (const [id, rect] of layout.nodes) if (rectContains(rect, point)) found = id;
  return found;
}

/** The nearest edge within `tolerance`. */
export function diagramEdgeAt(
  layout: DiagramLayout,
  point: DiagramPoint,
  tolerance: number,
): string | undefined {
  const near = Array.from(layout.edges)
    .filter(([, path]) => rectContains(rectInflate(pathBounds(path), tolerance), point))
    .map(([id, path]) => ({ id, distance: pathDistance(path, point) }))
    .filter(({ distance }) => distance <= tolerance)
    .sort((a, b) => a.distance - b.distance);
  return near[0]?.id;
}
