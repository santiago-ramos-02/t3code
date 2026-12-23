import { DIAGRAM_LIMITS, type DiagramCodeRef } from "@t3tools/contracts/diagram";

export type DiagramCodeRefResult =
  | { readonly ok: true; readonly ref: DiagramCodeRef }
  | { readonly ok: false; readonly error: string };

const SHORTHAND = /^(.+):([1-9]\d*)(?:-(\d+))?$/;

function lineNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : undefined;
}

/**
 * A workspace path with `/` separators and `.`/`..` folded. The path only names a file inside the
 * workspace: an absolute one must sit under `root`, and a relative one may not climb out.
 */
function workspacePath(raw: string, root: string | undefined): string | { error: string } {
  let path = raw
    .trim()
    .replaceAll("\\", "/")
    .replace(/^file:\/\//, "");
  if (path === "") return { error: "has an empty path" };
  if (path.length > DIAGRAM_LIMITS.path) {
    return { error: `path is longer than ${DIAGRAM_LIMITS.path} characters` };
  }
  const folder = root?.replaceAll("\\", "/").replace(/\/+$/, "");
  // Windows paths differ in case between tools that name the same folder.
  const inside =
    folder !== undefined &&
    folder !== "" &&
    (/^[A-Za-z]:/.test(folder)
      ? path.toLowerCase().startsWith(`${folder.toLowerCase()}/`)
      : path.startsWith(`${folder}/`));
  if (inside) path = path.slice(folder.length + 1);
  else if (path.startsWith("/") || /^[A-Za-z]:/.test(path)) {
    return { error: `path "${path}" is outside the workspace` };
  }
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part !== "..") parts.push(part);
    else if (parts.pop() === undefined) return { error: `path "${path}" escapes the workspace` };
  }
  return parts.length === 0 ? { error: `path "${path}" names no file` } : parts.join("/");
}

/** Reads `{path, line?, endLine?}`, `"path"`, `"path:42"` or `"path:42-50"`. */
export function parseDiagramCodeRef(value: unknown, root?: string): DiagramCodeRefResult {
  let path: unknown;
  let line: unknown;
  let endLine: unknown;
  if (typeof value === "string") {
    const match = SHORTHAND.exec(value.trim());
    if (match === null) path = value;
    else {
      path = match[1];
      line = Number(match[2]);
      endLine = match[3] === undefined ? undefined : Number(match[3]);
    }
  } else if (typeof value === "object" && value !== null && "path" in value) {
    path = value.path;
    line = "line" in value ? value.line : undefined;
    endLine = "endLine" in value ? value.endLine : undefined;
  } else {
    return { ok: false, error: 'must be an object {path, line?, endLine?} or "path:line"' };
  }
  if (typeof path !== "string") return { ok: false, error: 'needs a "path"' };
  const clean = workspacePath(path, root);
  if (typeof clean !== "string") return { ok: false, error: clean.error };
  const first = lineNumber(line);
  const last = lineNumber(endLine);
  return {
    ok: true,
    ref: {
      path: clean,
      ...(first === undefined ? {} : { line: first }),
      ...(first === undefined || last === undefined || last <= first ? {} : { endLine: last }),
    },
  };
}

function lines(ref: DiagramCodeRef): string {
  if (ref.line === undefined) return "";
  return ref.endLine === undefined ? `:${ref.line}` : `:${ref.line}-${ref.endLine}`;
}

/** The file name and lines, `viewer.rs:42-50`. */
export function diagramCodeRefLabel(ref: DiagramCodeRef): string {
  return `${ref.path.slice(ref.path.lastIndexOf("/") + 1)}${lines(ref)}`;
}

/** The whole path and lines, `src/viewer.rs:42-50`. */
export function diagramCodeRefText(ref: DiagramCodeRef): string {
  return `${ref.path}${lines(ref)}`;
}
