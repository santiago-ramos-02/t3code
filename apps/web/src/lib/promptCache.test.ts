import { ProviderThreadId, RunAttemptId, RunId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { TurnTokenUsage } from "@t3tools/contracts/providerRuntime";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  derivePromptCache,
  formatPromptCacheCountdown,
  formatPromptCacheDuration,
  type PromptCacheSnapshot,
  type PromptCacheTurn,
  msUntilPromptCacheLabelChanges,
  promptCacheClockLabel,
  promptCacheHitTone,
  promptCacheLifeLeft,
  promptCacheMissReason,
  promptCacheNextMessage,
  promptCacheState,
  promptCacheTone,
} from "./promptCache";

const PROVIDER_THREAD = ProviderThreadId.make("provider-thread-1");
const at = (minutes: number) => DateTime.makeUnsafe(Date.UTC(2026, 9, 3, 12, minutes));
const iso = (minutes: number) => DateTime.formatIso(at(minutes));

const selection = (model: string): ModelSelection => ({
  instanceId: ProviderInstanceId.make("claude"),
  model,
});

const turnUsage = (read: number, written: number | undefined, fresh: number): TurnTokenUsage => ({
  usageStatus: "complete",
  usageScope: "main_agent",
  hasSubagents: false,
  inputTokens: read + (written ?? 0) + fresh,
  outputTokens: 100,
  cachedInputTokens: read,
  ...(written === undefined ? {} : { cacheCreationTokens: written }),
});

/** A turn from `start` to `end` minutes, its last request sending `context` tokens at `end`. */
const turn = (input: {
  readonly ordinal: number;
  readonly start: number;
  readonly end: number;
  readonly context: number;
  readonly usage?: TurnTokenUsage;
  readonly ttl?: number;
  /** When that request started, if the provider says. */
  readonly requested?: number;
  readonly running?: boolean;
}): PromptCacheTurn => ({
  providerThreadId: PROVIDER_THREAD,
  runAttemptId: RunAttemptId.make(`attempt-${input.ordinal}`),
  ordinal: input.ordinal,
  status: input.running ? "running" : "completed",
  startedAt: at(input.start),
  completedAt: input.running ? null : at(input.end),
  tokenUsage: {
    usedTokens: input.context,
    inputTokens: input.context,
    ...(input.ttl === undefined ? {} : { promptCacheTtlMs: input.ttl * 1000 }),
    ...(input.ttl === undefined || input.requested === undefined
      ? {}
      : {
          promptCacheExpiresAt: DateTime.formatIso(
            DateTime.add(at(input.requested), { seconds: input.ttl }),
          ),
        }),
    updatedAt: iso(input.end),
  },
  ...(input.usage === undefined ? {} : { turnTokenUsage: input.usage }),
});

const runsFor = (models: ReadonlyArray<string>) => ({
  attempts: models.map((_, index) => ({
    id: RunAttemptId.make(`attempt-${index + 1}`),
    runId: RunId.make(`run-${index + 1}`),
  })),
  runs: models.map((model, index) => ({
    id: RunId.make(`run-${index + 1}`),
    modelSelection: selection(model),
  })),
});

const derive = (turns: ReadonlyArray<PromptCacheTurn>, models: ReadonlyArray<string>) =>
  derivePromptCache({
    providerTurns: turns,
    providerThreadId: PROVIDER_THREAD,
    ...runsFor(models),
  });

describe("derivePromptCache", () => {
  it("reads the last turn's cache use and when the cache was last used", () => {
    const cache = derive(
      [
        turn({ ordinal: 1, start: 0, end: 1, context: 40_000, usage: turnUsage(0, 40_000, 10) }),
        turn({
          ordinal: 2,
          start: 2,
          end: 3,
          context: 42_000,
          usage: turnUsage(120_000, 2_000, 30),
          ttl: 3_600,
        }),
      ],
      ["opus", "opus"],
    );
    expect(cache).toMatchObject({
      readTokens: 120_000,
      writtenTokens: 2_000,
      uncachedTokens: 30,
      ttlSeconds: 3_600,
      lastUsedAt: Date.parse(iso(3)),
      working: false,
      miss: null,
    });
    expect(cache?.hitRate).toBeCloseTo(120_000 / 122_030);
    expect(cache?.turns.map((row) => [row.number, row.readTokens, row.writtenTokens])).toEqual([
      [1, 0, 40_000],
      [2, 120_000, 2_000],
    ]);
  });

  it("says the cache had expired when the turn came after its lifetime", () => {
    const cache = derive(
      [
        turn({
          ordinal: 1,
          start: 0,
          end: 1,
          context: 40_000,
          usage: turnUsage(0, 40_000, 10),
          ttl: 300,
        }),
        turn({ ordinal: 2, start: 11, end: 12, context: 41_000, usage: turnUsage(0, 41_000, 5) }),
      ],
      ["opus", "opus"],
    );
    expect(cache?.miss).toEqual({ kind: "expired", idleSeconds: 600 });
    // A request that reported no lifetime keeps the one an earlier request reported.
    expect(cache?.ttlSeconds).toBe(300);
  });

  it("blames a model change when the cache was still alive", () => {
    const cache = derive(
      [
        turn({ ordinal: 1, start: 0, end: 1, context: 40_000, usage: turnUsage(0, 40_000, 10) }),
        turn({
          ordinal: 2,
          start: 2,
          end: 3,
          context: 41_000,
          usage: turnUsage(0, 41_000, 5),
          ttl: 3_600,
        }),
      ],
      ["opus", "sonnet"],
    );
    expect(cache?.miss).toEqual({ kind: "model" });
  });

  it("blames a changed context otherwise", () => {
    const rewritten = derive(
      [
        turn({ ordinal: 1, start: 0, end: 1, context: 40_000, usage: turnUsage(0, 40_000, 10) }),
        turn({ ordinal: 2, start: 2, end: 3, context: 41_000, usage: turnUsage(0, 30_000, 5) }),
      ],
      ["opus", "opus"],
    );
    expect(rewritten?.miss).toEqual({ kind: "context" });
  });

  it("reports reads alone for a provider that does not report writes", () => {
    const cache = derive(
      [
        turn({
          ordinal: 1,
          start: 0,
          end: 1,
          context: 40_000,
          usage: turnUsage(30_000, undefined, 10_000),
        }),
      ],
      ["gpt"],
    );
    expect(cache).toMatchObject({
      readTokens: 30_000,
      writtenTokens: null,
      uncachedTokens: 10_000,
      ttlSeconds: null,
      miss: null,
    });
  });

  it("counts from the latest request, even one of a turn that reported no cache use", () => {
    // As a compaction does: its requests leave a cache the next message reads.
    const cache = derive(
      [
        turn({
          ordinal: 1,
          start: 0,
          end: 1,
          context: 40_000,
          usage: turnUsage(0, 40_000, 10),
          ttl: 3_600,
        }),
        turn({ ordinal: 2, start: 120, end: 122, context: 9_000 }),
      ],
      ["opus", "opus"],
    );
    expect(cache?.lastUsedAt).toBe(Date.parse(iso(122)));
    // The cache use shown is still the last turn that reported it.
    expect(cache?.writtenTokens).toBe(40_000);
  });

  it("counts from when the latest request started, when the provider says", () => {
    const cache = derive(
      [
        turn({
          ordinal: 1,
          start: 0,
          end: 9,
          context: 40_000,
          usage: turnUsage(0, 40_000, 10),
          ttl: 300,
          requested: 4,
        }),
      ],
      ["opus"],
    );
    expect(cache?.lastUsedAt).toBe(Date.parse(iso(4)));
  });

  it("keeps counting down while a turn runs, as its requests are all that keep the cache", () => {
    const cache = derive(
      [
        turn({ ordinal: 1, start: 0, end: 1, context: 40_000, usage: turnUsage(0, 40_000, 10) }),
        turn({ ordinal: 2, start: 5, end: 6, context: 41_000, running: true, ttl: 300 }),
      ],
      ["opus", "opus"],
    );
    expect(cache).toMatchObject({ working: true, lastUsedAt: Date.parse(iso(6)) });
    if (cache === null) return;
    // A tool call that runs past the lifetime lets the cache expire before the agent's next request.
    const during = promptCacheState(cache, Date.parse(iso(8)));
    expect(during).toEqual({ kind: "expiresIn", seconds: 180 });
    expect(promptCacheClockLabel(during)).toBe("3:00");
    expect(promptCacheNextMessage(cache, during, 41_000)).toBe(
      "The agent's next request reuses 41k tokens",
    );
    const after = promptCacheState(cache, Date.parse(iso(2 * 24 * 60)));
    expect(after.kind).toBe("expired");
    expect(promptCacheTone(cache, after)).toBe("critical");
    expect(promptCacheNextMessage(cache, after, 41_000)).toBe(
      "The agent's next request rebuilds 41k tokens",
    );
  });

  it("has nothing to say for providers that report no cache use, or another provider thread", () => {
    expect(derive([turn({ ordinal: 1, start: 0, end: 1, context: 40_000 })], ["opus"])).toBeNull();
    expect(
      derivePromptCache({
        providerTurns: [
          turn({ ordinal: 1, start: 0, end: 1, context: 4, usage: turnUsage(0, 4, 0) }),
        ],
        providerThreadId: ProviderThreadId.make("another"),
        ...runsFor(["opus"]),
      }),
    ).toBeNull();
  });
});

describe("promptCacheState", () => {
  const cache = (overrides: Partial<PromptCacheSnapshot>): PromptCacheSnapshot => ({
    readTokens: 1,
    writtenTokens: 0,
    uncachedTokens: 0,
    hitRate: 1,
    ttlSeconds: 300,
    lastUsedAt: 0,
    working: false,
    miss: null,
    turns: [],
    ...overrides,
  });

  it("counts down to expiry, then up from it", () => {
    expect(promptCacheState(cache({}), 60_000)).toEqual({ kind: "expiresIn", seconds: 240 });
    expect(promptCacheState(cache({}), 420_000)).toEqual({ kind: "expired", secondsAgo: 120 });
    expect(promptCacheState(cache({ ttlSeconds: null }), 90_000)).toEqual({
      kind: "unknown",
      idleSeconds: 90,
    });
  });

  it("colours whether the next message finds the cache, whatever the last turn did", () => {
    const hour = cache({ ttlSeconds: 3_600 });
    const left = (seconds: number) => promptCacheState(hour, (3_600 - seconds) * 1000);
    expect(promptCacheTone(hour, left(3_000))).toBe("good");
    expect(promptCacheTone(hour, left(1_200))).toBe("warning");
    expect(promptCacheTone(hour, left(45))).toBe("critical");
    expect(promptCacheTone(hour, left(0))).toBe("critical");
    expect(promptCacheLifeLeft(hour, left(1_800))).toBe(0.5);
    // A turn that rebuilt the cache left a fresh one for the next message.
    expect(promptCacheTone({ ...hour, miss: { kind: "model" } }, left(3_000))).toBe("good");
    expect(promptCacheTone(cache({ ttlSeconds: null }), { kind: "unknown", idleSeconds: 5 })).toBe(
      "neutral",
    );
    expect(promptCacheHitTone(0.9)).toBe("good");
    expect(promptCacheHitTone(0.5)).toBe("warning");
    expect(promptCacheHitTone(0.1)).toBe("critical");
  });

  it("says whether the next message reuses the cache or rebuilds it", () => {
    const idle = cache({});
    expect(promptCacheNextMessage(idle, { kind: "expiresIn", seconds: 600 }, 50_000)).toBe(
      "Next message reuses 50k tokens",
    );
    expect(promptCacheNextMessage(idle, { kind: "expired", secondsAgo: 5 }, 151_000)).toBe(
      "Next message rebuilds 151k tokens",
    );
    expect(promptCacheNextMessage(idle, { kind: "expired", secondsAgo: 5 }, null)).toBe(
      "Next message rebuilds the cache",
    );
  });

  it("says why the last turn rebuilt the cache", () => {
    expect(promptCacheMissReason({ kind: "expired", idleSeconds: 600 })).toBe(
      "Rebuilt the cache: it expired after 10 min idle",
    );
    expect(promptCacheMissReason({ kind: "model" })).toBe("Rebuilt the cache: the model changed");
    expect(promptCacheMissReason({ kind: "context" })).toBe("Rebuilt the cache");
  });

  it("formats countdowns and durations", () => {
    expect(formatPromptCacheCountdown(245)).toBe("4:05");
    expect(formatPromptCacheCountdown(3_600)).toBe("1:00:00");
    expect(formatPromptCacheDuration(45)).toBe("45 s");
    expect(formatPromptCacheDuration(600)).toBe("10 min");
    expect(formatPromptCacheDuration(7_500)).toBe("2 h 5 min");
  });

  it("shows minutes, then seconds in the last five minutes", () => {
    const counting = promptCacheState(cache({ ttlSeconds: 3_600 }), 5 * 60_000 + 4_000);
    expect(promptCacheClockLabel(counting)).toBe("55m");
    // 54:56 left reads 55m until 54:00, 56 seconds from now.
    expect(msUntilPromptCacheLabelChanges(counting)).toBe(56_000);
    // 5:30 left changes to the seconds count in 30 seconds, then every second.
    expect(msUntilPromptCacheLabelChanges({ kind: "expiresIn", seconds: 330 })).toBe(30_000);
    expect(promptCacheClockLabel({ kind: "expiresIn", seconds: 252 })).toBe("4:12");
    expect(msUntilPromptCacheLabelChanges({ kind: "expiresIn", seconds: 252 })).toBe(1_000);
    // Expired reads from the readout's colour.
    expect(promptCacheClockLabel({ kind: "expired", secondsAgo: 1 })).toBeNull();
  });

  it("shows no timer when the provider gives no lifetime", () => {
    expect(promptCacheClockLabel({ kind: "unknown", idleSeconds: 750 })).toBeNull();
    expect(msUntilPromptCacheLabelChanges({ kind: "unknown", idleSeconds: 750 })).toBeNull();
  });
});
