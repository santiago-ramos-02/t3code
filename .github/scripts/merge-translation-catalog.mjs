// Git merge driver for the GT translation catalogs: `%O %A %B`, result in %A.
// A catalog is a flat map, so entries only conflict when both sides changed the
// same one. Entries are compared by value and written back as their original
// text, which keeps oxfmt's formatting without needing it installed.
import * as NodeFS from "node:fs";

const ENTRY_START = /^ {2}("(?:[^"\\]|\\.)*"): /;

function readCatalog(path) {
  const text = NodeFS.readFileSync(path, "utf8");
  const lines = text.trimEnd().split("\n");
  if (lines.shift() !== "{" || lines.pop() !== "}") throw new Error(`${path} is not a catalog`);
  const blocks = [];
  for (const line of lines) {
    if (ENTRY_START.test(line)) blocks.push(line);
    else if (blocks.length > 0) blocks.push(`${blocks.pop()}\n${line}`);
    else throw new Error(`unexpected line: ${line}`);
  }
  // Earlier text merges left some keys twice; the last one wins, as in JSON.parse.
  const entries = new Map(
    blocks.map((block) => {
      const entry = block.replace(/,$/, "");
      return [ENTRY_START.exec(entry)[1], { text: entry, value: JSON.stringify(parse(entry)) }];
    }),
  );
  // Rejects anything the line scan misread, so it conflicts instead of losing strings.
  if (JSON.stringify(JSON.parse(print(entries))) !== JSON.stringify(JSON.parse(text))) {
    throw new Error(`${path} is not a flat catalog`);
  }
  return entries;
}

const parse = (entry) => JSON.parse(`{${entry}}`);

const print = (entries) =>
  entries.size === 0
    ? "{}\n"
    : `{\n${[...entries.values()].map((entry) => entry.text).join(",\n")}\n}\n`;

function mergeCatalogs(base, ours, theirs) {
  const merged = new Map();
  const add = (key) => {
    const [before, our, their] = [base, ours, theirs].map((catalog) => catalog.get(key)?.value);
    if (our !== their && before !== our && before !== their) {
      throw new Error(`both sides changed ${key}`);
    }
    const entry = (our === their || before === our ? theirs : ours).get(key);
    if (entry !== undefined) merged.set(key, entry);
  };

  // Upstream's order, with each entry only the fork has after the one it follows there.
  const following = new Map();
  let anchor;
  for (const key of ours.keys()) {
    if (theirs.has(key)) anchor = key;
    else following.set(anchor, [...(following.get(anchor) ?? []), key]);
  }
  for (const key of [undefined, ...theirs.keys()]) {
    if (key !== undefined) add(key);
    following.get(key)?.forEach(add);
  }
  return merged;
}

const [basePath, oursPath, theirsPath] = process.argv.slice(2);
try {
  const merged = mergeCatalogs(...[basePath, oursPath, theirsPath].map(readCatalog));
  NodeFS.writeFileSync(oursPath, print(merged));
} catch (error) {
  console.error(`translation catalog merge: ${error.message}`);
  process.exitCode = 1;
}
