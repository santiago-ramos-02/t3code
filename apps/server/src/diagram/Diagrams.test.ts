import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { DiagramSpec } from "@t3tools/contracts/diagram";
import { parseDiagram, patchDiagram } from "@t3tools/shared/diagram/model";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as Diagrams from "./Diagrams.ts";

const layerTest = Diagrams.layer.pipe(
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-diagrams-" })),
  Layer.provideMerge(NodeServices.layer),
);

const threadId = ThreadId.make("thread:shop");

const spec = (raw: unknown): DiagramSpec => {
  const parsed = parseDiagram(raw);
  if (!parsed.ok) throw new Error(parsed.errors.join("\n"));
  return parsed.spec;
};

const shop = spec({
  nodes: [
    { id: "api", label: "API" },
    { id: "cache", label: "Cache", kind: "cache" },
  ],
});

const connect = {
  op: "add_edge",
  edge: { id: "api->cache", from: "api", to: "cache", style: "sync" },
} as const;

describe("Diagrams", () => {
  it.effect("keeps one diagram per id, versioned by whoever changes it", () =>
    Effect.gen(function* () {
      const diagrams = yield* Diagrams.Diagrams;
      const first = yield* diagrams.show({ threadId, title: "Shop system", spec: shop });
      assert.deepInclude(first, { id: "shop-system", version: 1, updatedBy: "agent" });

      const updated = yield* diagrams.update({
        threadId,
        id: "shop-system",
        version: 1,
        change: (current) => patchDiagram(current, { nodes: [{ id: "db", label: "DB" }] }),
      });
      assert.strictEqual(updated.version, 2);
      const again = yield* Effect.flip(diagrams.show({ threadId, id: "shop-system", spec: shop }));
      assert.include(again.message, 'already has the diagram "shop-system" (v2)');
      assert.deepEqual(yield* diagrams.list(threadId), [updated]);

      const same = yield* diagrams.update({
        threadId,
        id: "shop-system",
        version: 2,
        change: (current) => patchDiagram(current, { nodes: [{ id: "db", label: "DB" }] }),
      });
      assert.deepEqual(same, updated);

      const bad = yield* Effect.flip(
        diagrams.update({
          threadId,
          id: "shop-system",
          version: 2,
          change: (current) => patchDiagram(current, { edges: [{ from: "api", to: "ghost" }] }),
        }),
      );
      assert.include(bad.message, 'node "ghost" does not exist');
      const unknown = yield* Effect.flip(diagrams.remove(threadId, "other"));
      assert.include(unknown.message, "This thread has: shop-system.");
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("tells the agent what the user edited, and refuses edits of an older version", () =>
    Effect.gen(function* () {
      const diagrams = yield* Diagrams.Diagrams;
      yield* diagrams.show({ threadId, id: "shop", title: "Shop", spec: shop });
      const messages: string[] = [];
      const deliver = (message: string) => Effect.sync(() => void messages.push(message));
      const edits = { threadId, id: "shop", version: 1, changes: [connect], note: " Why? " };

      const sent = yield* diagrams.send(edits, deliver);
      assert.deepInclude(sent, { version: 2, updatedBy: "user" });
      assert.deepEqual(messages, [
        "I edited the diagram “Shop” (`shop`, now v2):\n\n- connected API → Cache\n\nWhy?",
      ]);

      const stale = yield* Effect.flip(diagrams.send(edits, deliver));
      assert.strictEqual(stale.code, "stale");
      assert.include(stale.message, "now v2");
      assert.lengthOf(messages, 1);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("refuses an agent's update of a version the user has changed since", () =>
    Effect.gen(function* () {
      const diagrams = yield* Diagrams.Diagrams;
      yield* diagrams.show({ threadId, id: "shop", title: "Shop", spec: shop });
      const edited = yield* diagrams.send(
        { threadId, id: "shop", version: 1, changes: [connect] },
        () => Effect.void,
      );
      const drop = (version: number) =>
        diagrams.update({
          threadId,
          id: "shop",
          version,
          change: (current) => patchDiagram(current, { remove: { nodes: ["cache"] } }),
        });
      const stale = yield* Effect.flip(drop(1));
      assert.strictEqual(stale.code, "stale");
      assert.include(stale.message, "now v2, last changed by the user");
      assert.deepEqual(yield* diagrams.list(threadId), [edited]);
      assert.strictEqual((yield* drop(2)).version, 3);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("keeps one diagram inside a part, which outlives the diagram around it", () =>
    Effect.gen(function* () {
      const diagrams = yield* Diagrams.Diagrams;
      yield* diagrams.show({ threadId, id: "shop", title: "Shop", spec: shop });
      const inside = { diagram: "shop", node: "api" };
      const draw = (at: typeof inside) =>
        Effect.flip(diagrams.show({ threadId, title: "API", spec: shop, inside: at }));
      assert.include((yield* draw({ ...inside, diagram: "bank" })).message, 'no diagram "bank"');
      assert.include((yield* draw({ ...inside, node: "db" })).message, 'has no part "db"');

      const added = yield* diagrams.add({ threadId, title: "API", spec: shop, inside });
      assert.deepEqual(added.inside, inside);
      assert.include((yield* draw(inside)).message, 'already has "api" (v1) inside');

      const messages: string[] = [];
      const known = yield* diagrams.send({ threadId, id: "api", version: 1, changes: [] }, (text) =>
        Effect.sync(() => void messages.push(text)),
      );
      assert.deepEqual(messages, [
        "I added the diagram “API” (`api`, now v2) inside the part `api` of `shop`.",
      ]);
      yield* diagrams.remove(threadId, "shop");
      assert.deepEqual(yield* diagrams.list(threadId), [known]);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("asks the agent to document the diagram, with any edits still to send", () =>
    Effect.gen(function* () {
      const diagrams = yield* Diagrams.Diagrams;
      const shown = yield* diagrams.show({ threadId, id: "shop", title: "Shop", spec: shop });
      const messages: string[] = [];
      const deliver = (message: string) => Effect.sync(() => void messages.push(message));
      const ask = { threadId, id: "shop", document: true };

      // Nothing changed, so the version the agent knows stays.
      assert.deepEqual(yield* diagrams.send({ ...ask, version: 1, changes: [] }, deliver), shown);
      const edited = yield* diagrams.send({ ...ask, version: 1, changes: [connect] }, deliver);
      assert.strictEqual(edited.version, 2);
      const [plain, withEdits] = messages;
      assert.match(plain ?? "", /^Add the diagram “Shop” \(`shop`, v1\) to the project's doc/);
      assert.include(plain, '```mermaid\n---\ntitle: "Shop"\n---\nflowchart LR\n');
      assert.match(
        withEdits ?? "",
        /^I edited the diagram .*\n\n- connected API → Cache\n\nAdd it to/,
      );
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("puts the diagram back when the agent could not be told", () =>
    Effect.gen(function* () {
      const diagrams = yield* Diagrams.Diagrams;
      const before = yield* diagrams.show({ threadId, id: "shop", spec: shop });
      const error = yield* Effect.flip(
        diagrams.send({ threadId, id: "shop", version: 1, changes: [connect] }, () =>
          Effect.fail("offline" as const),
        ),
      );
      assert.strictEqual(error, "offline");
      assert.deepEqual(yield* diagrams.list(threadId), [before]);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("follows changes, copies diagrams into a fork and forgets a deleted thread's", () =>
    Effect.gen(function* () {
      const diagrams = yield* Diagrams.Diagrams;
      const fork = ThreadId.make("thread:fork");
      const seen = yield* diagrams.subscribe(threadId).pipe(
        Stream.map((state) => state.diagrams.map((diagram) => diagram.version)),
        Stream.take(3),
        Stream.runCollect,
        Effect.forkChild({ startImmediately: true }),
      );
      yield* Effect.yieldNow;
      yield* diagrams.show({ threadId, id: "shop", spec: shop });
      yield* diagrams.copy(threadId, fork);
      yield* diagrams.update({
        threadId,
        id: "shop",
        version: 1,
        title: "Shop",
        change: (current) => ({ ok: true, spec: current }),
      });
      const versions = yield* Fiber.join(seen);
      assert.deepEqual(versions.at(-1), [2]);
      yield* diagrams.forget(threadId);
      assert.deepEqual(yield* diagrams.list(threadId), []);
      assert.lengthOf(yield* diagrams.list(fork), 1);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("saves templates under one name whatever its case", () =>
    Effect.gen(function* () {
      const diagrams = yield* Diagrams.Diagrams;
      yield* diagrams.saveTemplate("Web app", shop);
      yield* diagrams.saveTemplate(" web  APP ", shop);
      const names = diagrams.subscribeTemplates.pipe(
        Stream.map(({ templates }) => templates.map((template) => template.name)),
        Stream.take(1),
        Stream.runCollect,
      );
      assert.deepEqual(yield* names, [["web APP"]]);
      yield* diagrams.saveTemplate("Shop", shop, "web app");
      assert.deepEqual(yield* names, [["Shop"]]);
      yield* diagrams.deleteTemplate("SHOP");
      assert.deepEqual(yield* names, [[]]);
    }).pipe(Effect.provide(layerTest)),
  );
});
