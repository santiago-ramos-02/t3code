import {
  DiagramColor,
  type DiagramEdge,
  type DiagramNode,
  type DiagramNodeKind,
} from "@t3tools/contracts";

const COLOR_SYNONYMS: Readonly<Record<string, DiagramColor>> = {
  orange: "yellow",
  amber: "yellow",
  violet: "purple",
  indigo: "purple",
  cyan: "teal",
  aqua: "teal",
  magenta: "pink",
  rose: "pink",
  grey: "gray",
  slate: "gray",
  neutral: "gray",
};

/** The Lucide icons a node may name. The web app bundles exactly these. */
export const DIAGRAM_ICONS = [
  "activity",
  "archive",
  "book-open",
  "bot",
  "box",
  "boxes",
  "brain",
  "bug",
  "building",
  "cable",
  "calendar",
  "chart-column",
  "circle-check",
  "circle-x",
  "clock",
  "cloud",
  "cloud-cog",
  "cloud-download",
  "cloud-upload",
  "code",
  "container",
  "cookie",
  "cpu",
  "credit-card",
  "database",
  "database-zap",
  "download",
  "eye",
  "file",
  "file-text",
  "fingerprint-pattern",
  "flag",
  "folder",
  "gauge",
  "git-branch",
  "globe",
  "graduation-cap",
  "hammer",
  "hard-drive",
  "heart",
  "hourglass",
  "image",
  "inbox",
  "key-round",
  "laptop",
  "layers",
  "lightbulb",
  "list-todo",
  "lock",
  "log-in",
  "log-out",
  "mail",
  "map-pin",
  "memory-stick",
  "merge",
  "message-square",
  "monitor",
  "network",
  "package",
  "pause",
  "play",
  "plug",
  "puzzle",
  "radio",
  "receipt",
  "refresh-cw",
  "repeat",
  "rocket",
  "router",
  "satellite",
  "scale",
  "scan-face",
  "search",
  "send",
  "server",
  "server-cog",
  "settings",
  "shield",
  "shield-check",
  "shopping-cart",
  "smartphone",
  "split",
  "square-function",
  "star",
  "store",
  "table",
  "terminal",
  "timer",
  "trash",
  "triangle-alert",
  "truck",
  "unplug",
  "upload",
  "user",
  "users",
  "wallet",
  "warehouse",
  "webhook",
  "wifi",
  "workflow",
  "wrench",
  "zap",
] as const;
export type DiagramIcon = (typeof DIAGRAM_ICONS)[number];

const ICON_ALIASES: Readonly<Record<string, DiagramIcon>> = {
  lambda: "square-function",
  function: "square-function",
  fn: "square-function",
  queue: "layers",
  stream: "layers",
  kafka: "layers",
  api: "server",
  service: "server",
  cache: "zap",
  redis: "zap",
  db: "database",
  postgres: "database",
  sql: "database",
  "user-group": "users",
  team: "users",
  people: "users",
  person: "user",
  actor: "user",
  fingerprint: "fingerprint-pattern",
  auth: "fingerprint-pattern",
  phone: "smartphone",
  mobile: "smartphone",
  web: "globe",
  browser: "globe",
  internet: "globe",
  storage: "archive",
  bucket: "archive",
  s3: "archive",
  email: "mail",
  chat: "message-square",
  message: "message-square",
  payment: "credit-card",
  payments: "credit-card",
  card: "credit-card",
  cart: "shopping-cart",
  k8s: "container",
  kubernetes: "container",
  docker: "container",
  ai: "brain",
  llm: "brain",
  model: "brain",
  sparkles: "brain",
  "git-merge": "git-branch",
  "git-pull-request": "git-branch",
  worker: "timer",
  job: "timer",
  cron: "timer",
  alert: "triangle-alert",
  warning: "triangle-alert",
  ok: "circle-check",
  done: "circle-check",
  check: "circle-check",
  error: "circle-x",
  fail: "circle-x",
  failed: "circle-x",
};

/** A palette color from what an agent wrote; unknown names are dropped, not errors. */
export function diagramColor(value: unknown): DiagramColor | undefined {
  if (typeof value !== "string") return undefined;
  const name = value.trim().toLowerCase();
  return (
    DiagramColor.literals.find((color) => color === name) ??
    (Object.hasOwn(COLOR_SYNONYMS, name) ? COLOR_SYNONYMS[name] : undefined)
  );
}

/** A bundled icon from what an agent wrote; unknown names are dropped, not errors. */
export function diagramIcon(value: unknown): DiagramIcon | undefined {
  if (typeof value !== "string") return undefined;
  const name = value.trim().toLowerCase().replace(/[ _]/g, "-");
  const alias = Object.hasOwn(ICON_ALIASES, name) ? ICON_ALIASES[name] : undefined;
  return alias ?? DIAGRAM_ICONS.find((icon) => icon === name);
}

interface NodeLook {
  readonly color: DiagramColor;
  readonly icon: DiagramIcon | "sticky-note";
}

const KIND_LOOK: Readonly<Record<DiagramNodeKind, NodeLook>> = {
  service: { color: "blue", icon: "server" },
  database: { color: "green", icon: "database" },
  queue: { color: "yellow", icon: "layers" },
  cache: { color: "red", icon: "zap" },
  client: { color: "pink", icon: "monitor" },
  external: { color: "gray", icon: "globe" },
  storage: { color: "teal", icon: "hard-drive" },
  function: { color: "purple", icon: "square-function" },
  note: { color: "gold", icon: "sticky-note" },
};

/** A node's own color and icon, else its kind's. */
export function diagramNodeLook(node: Pick<DiagramNode, "kind" | "color" | "icon">): NodeLook {
  const look = KIND_LOOK[node.kind];
  return { color: node.color ?? look.color, icon: diagramIcon(node.icon) ?? look.icon };
}

export interface DiagramEdgeLook {
  /** Unset, the edge takes the canvas's quiet line color. */
  readonly color: DiagramColor | undefined;
  readonly width: number;
  /** Lengths of a dash and the gap after it. */
  readonly dash: readonly [number, number] | undefined;
}

const EDGE_LOOK: Readonly<Record<DiagramEdge["style"], DiagramEdgeLook>> = {
  sync: { color: undefined, width: 1.5, dash: undefined },
  async: { color: "yellow", width: 1.5, dash: [6, 4] },
  data: { color: "blue", width: 2.25, dash: [10, 5] },
  dependency: { color: undefined, width: 1.5, dash: [2, 4] },
};

export function diagramEdgeLook(edge: Pick<DiagramEdge, "style" | "color">): DiagramEdgeLook {
  const look = EDGE_LOOK[edge.style];
  return { ...look, color: edge.color ?? look.color };
}
