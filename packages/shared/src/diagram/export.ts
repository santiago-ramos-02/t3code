import type {
  DiagramColor,
  DiagramEdge,
  DiagramNodeKind,
  DiagramSpec,
  DiagramStatus,
} from "@t3tools/contracts/diagram";

import { diagramCodeRefText } from "./codeRef.ts";
import { pathArrow, pathLabelPoint, pathToSvg, rectAround, rectInflate } from "./geometry.ts";
import { DIAGRAM_GROUP_HEADER, layoutDiagram } from "./layout.ts";
import { diagramEdgeLook, diagramNodeLook, isDiagramFlowKind, isDiagramNameOnly } from "./style.ts";
import { diagramTitleLines, oneLine, wrapped } from "./text.ts";

export interface TitledDiagram {
  readonly title: string;
  readonly spec: DiagramSpec;
}

const FILE_NAME_LENGTH = 60;

/** "Orders & stock" → "orders-stock.svg". */
export function diagramFileName(title: string, extension: "mmd" | "svg"): string {
  const slug = Array.from(title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-"))
    .slice(0, FILE_NAME_LENGTH)
    .join("")
    .replace(/^-+|-+$/g, "");
  return `${slug === "" ? "diagram" : slug}.${extension}`;
}

const MERMAID_SHAPES: Readonly<Record<DiagramNodeKind, readonly [string, string]>> = {
  service: ["[", "]"],
  database: ["[(", ")]"],
  storage: ["[(", ")]"],
  queue: ["[[", "]]"],
  cache: ["{{", "}}"],
  client: ["([", "])"],
  external: [">", "]"],
  function: ["(", ")"],
  step: ["[", "]"],
  decision: ["{", "}"],
  state: ["([", "])"],
  topic: ["(", ")"],
  note: ["[", "]"],
};

const MERMAID_ARROWS: Readonly<Record<DiagramEdge["style"], string>> = {
  sync: "-->",
  async: "-.->",
  data: "==>",
  dependency: "--o",
  line: "---",
};

const MERMAID_STATUS: Readonly<Partial<Record<DiagramStatus, string>>> = {
  planned: "stroke-dasharray:5 4",
  deprecated: "opacity:0.55",
  risk: "stroke:#ef4444,stroke-width:2px",
};

const MERMAID_ENTITIES: Readonly<Record<string, string>> = {
  "#": "#35;",
  '"': "#quot;",
  "&": "#amp;",
  "<": "#lt;",
  ">": "#gt;",
  "`": "#96;",
};

/** Labels render as HTML between quotes, so what either would read as syntax becomes an entity. */
const mermaidText = (text: string) =>
  text
    .replace(/["#&<>`]/g, (character) => MERMAID_ENTITIES[character] ?? character)
    .replace(/\r?\n/g, "<br/>");

/** Mermaid names for ids: only word characters, prefixed so none is a keyword like `end`. */
function mermaidNames(prefix: string, items: ReadonlyArray<{ readonly id: string }>) {
  const names = new Map<string, string>();
  const taken = new Set<string>();
  for (const { id } of items) {
    const base = prefix + id.replace(/[^A-Za-z0-9]/g, "_");
    let name = base;
    for (let suffix = 2; taken.has(name); suffix += 1) name = `${base}_${suffix}`;
    taken.add(name);
    names.set(id, name);
  }
  return names;
}

export function diagramToMermaid({ title, spec }: TitledDiagram): string {
  const nodes = mermaidNames("n_", spec.nodes);
  const groups = mermaidNames("g_", spec.groups);
  const nodeLines = (group: string | undefined, indent: string) =>
    spec.nodes
      .filter((node) => node.group === group)
      .map((node) => {
        const [open, close] = MERMAID_SHAPES[node.kind];
        const tech = node.tech === undefined ? "" : `<br/><small>${mermaidText(node.tech)}</small>`;
        return `${indent}${nodes.get(node.id)}${open}"${mermaidText(node.label)}${tech}"${close}`;
      });
  return [
    "---",
    `title: ${JSON.stringify(oneLine(title))}`,
    "---",
    `flowchart ${spec.direction}`,
    ...spec.groups.flatMap((group) => [
      `  subgraph ${groups.get(group.id)}["${mermaidText(group.label)}"]`,
      ...nodeLines(group.id, "    "),
      "  end",
    ]),
    ...nodeLines(undefined, "  "),
    ...spec.edges.map((edge) => {
      const label = edge.label === undefined ? "" : `|"${mermaidText(edge.label)}"|`;
      return `  ${nodes.get(edge.from)} ${MERMAID_ARROWS[edge.style]}${label} ${nodes.get(edge.to)}`;
    }),
    ...Object.entries(MERMAID_STATUS).flatMap(([status, style]) => {
      const members = spec.nodes.filter((node) => node.status === status);
      return members.length === 0
        ? []
        : [
            `  classDef ${status} ${style}`,
            `  class ${members.map((node) => nodes.get(node.id)).join(",")} ${status}`,
          ];
    }),
    ...spec.nodes.flatMap((node) =>
      node.ref === undefined
        ? []
        : [`  %% ${nodes.get(node.id)}: ${oneLine(diagramCodeRefText(node.ref))}`],
    ),
    "",
  ].join("\n");
}

/** The file lands in docs and other tools, so it keeps one light look whatever the app's theme. */
const SVG_TONES: Readonly<Record<DiagramColor, string>> = {
  blue: "#3b82f6",
  green: "#10b981",
  yellow: "#f59e0b",
  red: "#ef4444",
  purple: "#8b5cf6",
  teal: "#14b8a6",
  pink: "#ec4899",
  gold: "#eab308",
  gray: "#71717a",
};
const SVG_STATUS: Readonly<Record<DiagramStatus, string>> = {
  planned: "#3b82f6",
  existing: "#10b981",
  deprecated: "#a1a1aa",
  risk: "#ef4444",
};
const INK = "#18181b";
const QUIET = "#71717a";
const PAPER = "#ffffff";
const MARGIN = 24;
const MONOSPACE = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";

const XML_ENTITIES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&apos;",
};

const xml = (text: string) =>
  text
    // XML 1.0 cannot write other characters, and one of them would make the whole file unreadable.
    .replace(/[^\t\n\r\u{20}-\u{D7FF}\u{E000}-\u{FFFD}\u{10000}-\u{10FFFF}]/gu, "")
    .replace(/[&<>"']/g, (character) => XML_ENTITIES[character] ?? character);

/** An absent value leaves its attribute out. */
function tag(
  name: string,
  attributes: Readonly<Record<string, string | number | undefined>>,
  content = "",
): string {
  const written = Object.entries(attributes)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => ` ${key}="${typeof value === "string" ? xml(value) : value}"`)
    .join("");
  return content === "" ? `<${name}${written}/>` : `<${name}${written}>${content}</${name}>`;
}

/** One self-contained picture of the whole diagram, on white. */
export function diagramToSvg({ title, spec }: TitledDiagram): string {
  const layout = layoutDiagram(spec);
  const { x, y, w, h } = rectInflate(layout.bounds, MARGIN);

  const groups = spec.groups.map((group) => {
    const rect = layout.groups.get(group.id);
    if (rect === undefined) return "";
    const tone = SVG_TONES[group.color ?? "gray"];
    return (
      tag("rect", {
        x: rect.x,
        y: rect.y,
        width: rect.w,
        height: rect.h,
        rx: 16,
        fill: tone,
        "fill-opacity": 0.06,
        stroke: tone,
        "stroke-opacity": 0.42,
      }) +
      tag(
        "text",
        {
          x: rect.x + 14,
          y: rect.y + DIAGRAM_GROUP_HEADER - 7,
          "font-size": 10,
          "font-weight": 600,
          "letter-spacing": 0.4,
          fill: QUIET,
        },
        xml(oneLine(group.label).toUpperCase()),
      )
    );
  });

  const lines = spec.edges.map((edge) => {
    const path = layout.edges.get(edge.id);
    if (path === undefined) return "";
    const look = diagramEdgeLook(edge);
    return tag(
      "g",
      {
        fill: "none",
        stroke: look.color === undefined ? QUIET : SVG_TONES[look.color],
        "stroke-width": look.width,
        "stroke-linejoin": "round",
      },
      tag("path", { d: pathToSvg(path), "stroke-dasharray": look.dash?.join(" ") }) +
        (look.arrow ? tag("path", { d: pathArrow(path) }) : ""),
    );
  });

  const labels = spec.edges.map((edge) => {
    const path = layout.edges.get(edge.id);
    if (path === undefined || edge.label === undefined) return "";
    const at = layout.labels.get(edge.id) ?? pathLabelPoint(path);
    const text = wrapped(edge.label, 32, 2);
    const longest = Math.max(...text.map((line) => Array.from(line).length));
    const box = rectAround(at, longest * 5.8 + 12, text.length * 14 + 4);
    return (
      tag("rect", {
        x: box.x,
        y: box.y,
        width: box.w,
        height: box.h,
        rx: 5,
        fill: PAPER,
        stroke: "#e4e4e7",
      }) +
      text
        .map((line, index) =>
          tag(
            "text",
            {
              x: at.x,
              y: box.y + 13 + index * 14,
              "font-size": 10.5,
              "text-anchor": "middle",
              fill: "#3f3f46",
            },
            xml(line),
          ),
        )
        .join("")
    );
  });

  const cards = spec.nodes.map((node) => {
    const rect = layout.nodes.get(node.id);
    if (rect === undefined) return "";
    const tone = SVG_TONES[diagramNodeLook(node).color];
    const left = rect.x + 12;
    const rx = node.kind === "state" ? 24 : 12;
    const card = { x: rect.x, y: rect.y, width: rect.w, height: rect.h, rx };
    const kind = isDiagramFlowKind(node.kind) ? [] : [node.kind.toUpperCase()];
    const meta = [...kind, ...(node.tech === undefined ? [] : [node.tech])].join(" · ");
    const dot =
      node.status === undefined
        ? ""
        : tag("circle", {
            cx: rect.x + rect.w - 16,
            cy: rect.y + 20,
            r: 4,
            fill: SVG_STATUS[node.status],
          });
    const title = diagramTitleLines(node);
    // A name alone sits in the middle of its card.
    const top = isDiagramNameOnly(node) ? rect.y + rect.h / 2 - title.length * 7.5 - 14 : rect.y;
    const badge = isDiagramNameOnly(node) ? rect.y + rect.h / 2 : rect.y + 20;
    const extra = title.length > 1 ? 1 : 0;
    const description = wrapped(node.description ?? "", 34, 2 - extra).map((line, index) =>
      tag(
        "text",
        {
          x: left,
          y: rect.y + 45 + (index + extra) * 13,
          "font-size": 10.5,
          "font-style": node.kind === "note" ? "italic" : undefined,
          fill: "#52525b",
        },
        xml(line),
      ),
    );
    return tag(
      "g",
      { opacity: node.status === "deprecated" ? 0.55 : undefined },
      [
        tag("rect", { ...card, fill: PAPER }),
        tag("rect", {
          ...card,
          fill: tone,
          "fill-opacity": 0.12,
          stroke: node.status === "risk" ? SVG_STATUS.risk : tone,
          "stroke-opacity": node.status === "risk" ? 0.8 : 0.55,
          "stroke-dasharray": node.status === "planned" ? "5 4" : undefined,
        }),
        tag("rect", {
          x: left,
          y: badge - 6,
          width: 12,
          height: 12,
          rx: node.kind === "decision" ? 2 : 4,
          fill: tone,
          transform: node.kind === "decision" ? `rotate(45 ${left + 6} ${badge})` : undefined,
        }),
        ...title.map((line, index) =>
          tag(
            "text",
            {
              x: left + 20,
              y: top + 25 + index * 15,
              "font-size": 13,
              "font-weight": 600,
              fill: INK,
            },
            xml(line),
          ),
        ),
        dot,
        ...description,
        tag(
          "text",
          {
            x: left,
            y: rect.y + rect.h - 10,
            "font-size": 9,
            "font-family": MONOSPACE,
            fill: QUIET,
          },
          xml(wrapped(meta, 33, 1).join("")),
        ),
      ].join(""),
    );
  });

  const svg = tag(
    "svg",
    {
      xmlns: "http://www.w3.org/2000/svg",
      width: w,
      height: h,
      viewBox: `${x} ${y} ${w} ${h}`,
      role: "img",
      "font-family": "Inter, ui-sans-serif, system-ui, sans-serif",
    },
    [
      tag("title", {}, xml(oneLine(title))),
      tag("rect", { x, y, width: w, height: h, fill: PAPER }),
      ...groups,
      ...lines,
      ...labels,
      ...cards,
    ].join(""),
  );
  return `${svg}\n`;
}
