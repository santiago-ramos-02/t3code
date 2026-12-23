import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProviderSessionId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { GENTLE_AI_OPTION_ID } from "@t3tools/contracts/gentleAi";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import { GentleAiFootprints } from "./GentleAiFootprints.ts";
import { makeClaudeGentleSession, makePiGentleSession } from "./GentleAiSessions.ts";

const PI = ProviderDriverKind.make("pi");
const FORK_GENTLE_AI =
  HostProcess.Platform.defaultValue() === "win32" ? "C:\\bin\\gentle-ai.exe" : "/bin/gentle-ai";

const input = () => ({
  threadId: ThreadId.make("thread-pi-gentle"),
  providerSessionId: ProviderSessionId.make("session-pi-gentle"),
  modelSelection: {
    instanceId: ProviderInstanceId.make("pi"),
    model: "claude-opus",
  },
  runtimePolicy: {
    runtimeMode: "full-access" as const,
    interactionMode: "default" as const,
    cwd: null,
  },
});

const withBinary = (binary: string | null) =>
  Effect.provideService(GentleAiFootprints, {
    forAgents: () => Effect.succeed(null),
    binary: Effect.succeed(binary),
  });

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("makePiGentleSession", (it) => {
  it.effect("names T3 Code's gentle-ai for gentle-pi on Gentle AI threads", () =>
    Effect.gen(function* () {
      const prepare = yield* makePiGentleSession(PI).pipe(withBinary(FORK_GENTLE_AI));
      const launch = yield* prepare(input(), { args: [], environment: {}, cwd: "/repo" });
      expect(launch.environment.GENTLE_PI_T3_GENTLE_AI).toBe(FORK_GENTLE_AI);
      expect(launch.environment.GENTLE_SHELL_INTERACTIVE_HOST).toBe("1");
    }).pipe(Effect.scoped),
  );

  it.effect("keeps an explicit value and names nothing without an absolute gentle-ai", () =>
    Effect.gen(function* () {
      const explicit = yield* makePiGentleSession(PI).pipe(withBinary(FORK_GENTLE_AI));
      const kept = yield* explicit(input(), {
        args: [],
        environment: { GENTLE_PI_T3_GENTLE_AI: "/custom/gentle-ai" },
        cwd: "/repo",
      });
      expect(kept.environment.GENTLE_PI_T3_GENTLE_AI).toBe("/custom/gentle-ai");

      for (const binary of [null, "gentle-ai"]) {
        const prepare = yield* makePiGentleSession(PI).pipe(withBinary(binary));
        const launch = yield* prepare(input(), { args: [], environment: {}, cwd: "/repo" });
        expect(launch.environment.GENTLE_PI_T3_GENTLE_AI).toBeUndefined();
      }
    }).pipe(Effect.scoped),
  );
});

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("makeClaudeGentleSession", (it) => {
  it.effect("tells a thread that turned Gentle AI off that its earlier rules are over", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const homePath = yield* fileSystem.makeTempDirectoryScoped();
      const prepare = yield* makeClaudeGentleSession(ProviderDriverKind.make("claudeAgent"), {
        homePath,
      }).pipe(withBinary(null));
      const launch = (gentleAi: boolean) =>
        prepare(
          {
            ...input(),
            modelSelection: {
              instanceId: ProviderInstanceId.make("claudeAgent"),
              model: "claude-haiku-5-5",
              options: [{ id: GENTLE_AI_OPTION_ID, value: gentleAi }],
            },
          },
          { environment: { HOME: homePath, USERPROFILE: homePath }, query: {} },
        );
      yield* fileSystem.writeFileString(`${homePath}/CLAUDE.md`, "Be brief.");
      const off = (yield* launch(false)).query;
      expect(off.resumeContext).toContain("no longer apply");
      expect(off.resumeContext).toContain("# User instructions\n\nBe brief.");
      expect(off.appendSystemPrompt).toBe("# User instructions\n\nBe brief.");
      expect((yield* launch(true)).query.resumeContext).toBeUndefined();
    }).pipe(Effect.scoped),
  );
});
