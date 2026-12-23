import * as Digest from "effect/crypto/Digest";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import type { GentleAiJob } from "@t3tools/contracts/gentleAiApi";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as ServerSettings from "../serverSettings.ts";
import {
  GentleAi,
  gentleAiDrivers,
  gentleAiResourceNames,
  layer,
  NOT_INSTALLED,
  withGentleAi,
} from "./GentleAi.ts";
import { gentleAiReleaseAsset } from "./GentleAiBinary.ts";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const SYSTEM_ROOT = process.env.SystemRoot ?? "C:\\Windows";

const provider = (
  driver: string,
  extra: { readonly installed?: boolean; readonly gentleAi?: boolean } = {},
) => ({ driver: ProviderDriverKind.make(driver), installed: true, ...extra });

it("maps the agents gentle-ai set up to the providers that run them", () => {
  expect(gentleAiDrivers(["claude-code", "opencode", "kiro-ide"])).toEqual([
    "claudeAgent",
    "opencode",
  ]);
});

it("marks installed providers whose agent Gentle AI set up, keeping a driver's own answer", () => {
  const status = { ...NOT_INSTALLED, installed: true, drivers: gentleAiDrivers(["codex", "pi"]) };
  const marked = withGentleAi(
    [
      provider("codex"),
      provider("claudeAgent"),
      provider("codex", { installed: false }),
      // Pi decides through its own packages, so gentle-ai's record never overrides it.
      provider("pi", { gentleAi: false }),
    ],
    status,
  );
  expect(marked.map((entry) => entry.gentleAi)).toEqual([true, undefined, undefined, false]);
});

it("tags the skills and commands gentle-ai installed, so threads with it off can hide them", () => {
  const status = { ...NOT_INSTALLED, installed: true, drivers: gentleAiDrivers(["claude-code"]) };
  const skills: ServerProvider["skills"] = [
    { name: "judgment-day", path: "/s/judgment-day", enabled: true },
    { name: "mine", path: "/s/mine", enabled: true },
  ];
  const slashCommands: ServerProvider["slashCommands"] = [
    { name: "gentle-sdd-new" },
    { name: "ship" },
  ];
  const [claude] = withGentleAi([{ ...provider("claudeAgent"), skills, slashCommands }], status);
  expect(claude?.skills?.map((skill) => skill.package)).toEqual(["gentle-ai", undefined]);
  expect(claude?.slashCommands?.map((command) => command.package)).toEqual([
    "gentle-ai",
    undefined,
  ]);
});

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, FetchHttpClient.layer))(
  "GentleAi service",
  (it) => {
    it.effect("reads the binary's version and what gentle-ai recorded", () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const platform = yield* HostProcess.Platform;
          const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-gentle-ai-" });
          const script = path.join(home, "fake-gentle-ai.cjs");
          yield* fileSystem.writeFileString(
            script,
            `const command = process.argv[2];
if (command === "version") process.stdout.write("gentle-ai 3.7.0\\n");
else if (command === "doctor") { process.stdout.write("Summary: 7 passed, 0 failed\\n"); process.exit(1); }
else if (command === "sync") process.stdout.write("synced\\n");
else process.exit(3);
`,
          );
          const binary = path.join(home, platform === "win32" ? "gentle-ai.cmd" : "gentle-ai");
          yield* fileSystem.writeFileString(
            binary,
            platform === "win32"
              ? `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`
              : `#!/bin/sh\nexec '${process.execPath}' '${script}' "$@"\n`,
          );
          if (platform !== "win32") yield* fileSystem.chmod(binary, 0o755);
          yield* fileSystem.makeDirectory(path.join(home, ".gentle-ai"));
          yield* fileSystem.writeFileString(
            path.join(home, ".gentle-ai", "state.json"),
            encodeJson({
              installed_agents: ["claude-code", "codex"],
              installed_binary_version: "3.4.0",
              components: ["sdd", "engram"],
              preset: "full-gentleman",
              persona: "neutral",
            }),
          );

          const service = yield* Effect.gen(function* () {
            const gentleAi = yield* GentleAi;
            yield* gentleAi.refresh;
            return gentleAi;
          }).pipe(
            Effect.provide(
              layer.pipe(Layer.provide(ServerSettings.layerTest({ gentleAiBinaryPath: binary }))),
            ),
            Effect.provideService(HostProcess.Environment, {
              ...process.env,
              HOME: home,
              USERPROFILE: home,
            }),
          );

          expect(yield* service.current).toEqual({
            // This gentle-ai predates the headless API.
            apiVersion: null,
            oddFeatures: false,
            installed: true,
            version: "3.7.0",
            binaryPath: binary,
            agents: ["claude-code", "codex"],
            drivers: ["claudeAgent", "codex"],
            preset: "full-gentleman",
            persona: "neutral",
            components: ["sdd", "engram"],
            // Assets were last synced by 3.4.0, so the running 3.7.0 needs a sync.
            syncNeeded: true,
          });
          // doctor reports problems through its exit code; its report is the result either way.
          expect((yield* service.action({ action: "doctor" })).output).toContain("7 passed");
          expect((yield* Effect.flip(service.action({ action: "upgrade" }))).detail).toContain(
            "gentle-ai upgrade failed.",
          );
        }),
      ),
    );

    it.effect("answers API queries and runs one job at a time, streaming its progress", () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const platform = yield* HostProcess.Platform;
          const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-gentle-ai-api-" });
          const release = path.join(home, "release-sync");
          const releaseEngines = path.join(home, "release-engines");
          const calls = path.join(home, "calls.log");
          const script = path.join(home, "fake-gentle-ai.cjs");
          // Speaks the headless API: JSON params on stdin, NDJSON events and one final line out.
          yield* fileSystem.writeFileString(
            script,
            `const fs = require("node:fs");
const [command, method] = process.argv.slice(2);
if (command === "version") { process.stdout.write("gentle-ai 3.8.0\\n"); process.exit(0); }
if (command !== "api") process.exit(3);
const params = JSON.parse(fs.readFileSync(0, "utf8") || "{}");
fs.appendFileSync(${encodeJson(calls)}, method + "\\n");
const line = (value) => process.stdout.write(JSON.stringify({ schema: "gentle-ai.api/v1", ...value }) + "\\n");
if (method === "describe") line({ type: "result", data: { version: "3.8.0", apiVersion: 1, methods: ["describe", "status"], features: ["odd"] } });
else if (method === "status") line({ type: "result", data: { version: "3.8.0", system: { os: "linux", arch: "amd64", shell: "bash", supported: true }, agents: [{ id: "codex", name: "Codex", detected: true, installed: true, supported: true, configPath: "" }, { id: "claude-code", name: "Claude Code", detected: true, installed: false, supported: true, configPath: "" }], components: [{ id: "engram", name: "Engram", description: "", installed: true, requires: [] }], presets: [], personas: [], skills: [], state: { preset: "full-gentleman", pendingSync: false, syncNeeded: true, background: {} }, openCodeDetected: false, builderEngines: [] } });
else if (method === "backups.list") line({ type: "result", data: { backups: [{ id: "b1", createdAt: "2026-09-01T00:00:00Z", source: "install", description: params.note ?? "Before install", fileCount: 3, createdByVersion: "3.8.0", pinned: false }] } });
else if (method === "updates") line({ type: "result", data: params.force === true ? { checked: true, tools: [{ id: "gentle-ai", name: "gentle-ai", status: "update-available", installed: "3.8.0", latest: "3.9.0", updateAvailable: true }] } : { checked: false, tools: [] } });
else if (method === "doctor") line({ type: "result", data: { checks: "not a list" } });
else if (method === "builder.engines") {
  // Still running when the test cancels the read that started it.
  const wait = () => fs.existsSync(${encodeJson(releaseEngines)}) ? line({ type: "result", data: { engines: [] } }) : setTimeout(wait, 20);
  wait();
}
else if (method === "sync") {
  line({ type: "progress", step: "agent:codex", stage: "apply", status: "running" });
  line({ type: "log", message: "writing AGENTS.md" });
  // Waits for the test to observe the running job before finishing.
  const wait = () => fs.existsSync(${encodeJson(release)}) ? finish() : setTimeout(wait, 20);
  const finish = () => {
    line({ type: "progress", step: "agent:codex", stage: "apply", status: "succeeded" });
    line({ type: "result", data: { files: ["AGENTS.md"] } });
  };
  wait();
}
else if (method === "backups.delete") line({ type: "error", error: { code: "not_found", message: "No backup b9." } });
else line({ type: "error", error: { code: "unsupported", message: "unknown method" } });
`,
          );
          const binary = path.join(home, platform === "win32" ? "gentle-ai.cmd" : "gentle-ai");
          yield* fileSystem.writeFileString(
            binary,
            platform === "win32"
              ? `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`
              : `#!/bin/sh\nexec '${process.execPath}' '${script}' "$@"\n`,
          );
          if (platform !== "win32") yield* fileSystem.chmod(binary, 0o755);

          // Built into the test's scope: jobs run in the service's scope, which must stay open.
          const context = yield* Layer.build(
            layer.pipe(Layer.provide(ServerSettings.layerTest({ gentleAiBinaryPath: binary }))),
          ).pipe(
            Effect.provideService(HostProcess.Environment, {
              ...process.env,
              HOME: home,
              USERPROFILE: home,
            }),
          );
          const service = Context.get(context, GentleAi);
          yield* service.refresh;
          // Everything comes from the API: there is no state file here.
          expect(yield* service.current).toMatchObject({
            apiVersion: 1,
            agents: ["codex"],
            components: ["engram"],
            preset: "full-gentleman",
            syncNeeded: true,
          });

          const runs = (method: string) =>
            fileSystem
              .readFileString(calls)
              .pipe(
                Effect.map((log) => log.split(/\r?\n/).filter((line) => line === method).length),
              );
          // The page's first read reuses what the status refresh already asked.
          yield* service.query("status", {});
          expect(yield* runs("status")).toBe(1);
          // Identical reads, at once or soon after, share one gentle-ai run.
          yield* Effect.all(
            [service.query("backups.list", {}), service.query("backups.list", {})],
            {
              concurrency: "unbounded",
            },
          );
          expect(yield* service.query("backups.list", {})).toEqual({
            backups: [
              {
                id: "b1",
                createdAt: "2026-09-01T00:00:00Z",
                source: "install",
                description: "Before install",
                fileCount: 3,
                createdByVersion: "3.8.0",
                pinned: false,
              },
            ],
          });
          // gentle-ai answers nothing for hours after any check it ran, its CLI's included, so
          // opening the page always checks, and T3's own window keeps the answer for a while.
          expect(yield* service.query("updates", {})).toMatchObject({
            checked: true,
            tools: [{ id: "gentle-ai", latest: "3.9.0", updateAvailable: true }],
          });
          yield* service.query("updates", {});
          expect(yield* runs("updates")).toBe(1);
          // An answer that breaks the contract fails instead of reaching clients.
          expect(
            (yield* service.query("doctor", {}).pipe(Effect.asVoid, Effect.flip)).detail,
          ).toContain("does not understand");
          // Params are checked before gentle-ai runs.
          expect(
            (yield* service.query("models.get", {}).pipe(Effect.asVoid, Effect.flip)).detail,
          ).toBe("Invalid parameters for models.get.");

          // A page re-asks a read it just cancelled, as when it hears the last job on opening. The
          // repeat gets an answer, not the cancelled read's interruption.
          const leaving = yield* service.query("builder.engines", {}).pipe(Effect.forkScoped);
          // Until gentle-ai started; each check reads the log file, so it yields between them.
          yield* runs("builder.engines").pipe(Effect.repeat({ until: (count) => count === 1 }));
          leaving.interruptUnsafe();
          const joining = yield* service.query("builder.engines", {}).pipe(Effect.forkScoped);
          yield* fileSystem.writeFileString(releaseEngines, "");
          expect(yield* Fiber.join(joining)).toEqual({ engines: [] });

          const updates: Array<GentleAiJob | null> = [];
          const logged = yield* Deferred.make<void>();
          // What a client reads the moment it hears the job finished, as settings pages do.
          let readOnFinish: number | null = null;
          const watching = yield* service.streamJob.pipe(
            Stream.tap((job) =>
              Effect.gen(function* () {
                updates.push(job);
                if (job?.log.length === 1) yield* Deferred.succeed(logged, undefined);
                if (job?.phase === "succeeded") {
                  yield* service.query("backups.list", {});
                  readOnFinish = yield* runs("backups.list");
                }
              }),
            ),
            Stream.takeUntil((job) => job !== null && job.phase !== "running"),
            Stream.runDrain,
            Effect.forkScoped,
          );
          const started = yield* service.startJob("sync", {});
          expect(started.phase).toBe("running");
          // While it runs, a second job is refused.
          expect(
            (yield* Effect.flip(service.startJob("backups.delete", { id: "b9" }))).detail,
          ).toContain("Another Gentle AI task is running");
          // Progress reaches subscribers while the job runs.
          yield* Deferred.await(logged);
          expect(updates.at(-1)).toMatchObject({
            phase: "running",
            steps: [{ id: "agent:codex", status: "running" }],
          });
          yield* fileSystem.writeFileString(release, "");
          yield* Fiber.join(watching);
          const finished = updates.at(-1);
          expect(finished).toMatchObject({
            phase: "succeeded",
            steps: [{ id: "agent:codex", status: "succeeded" }],
            log: ["writing AGENTS.md"],
            result: { files: ["AGENTS.md"] },
          });
          // A finished job can change any answer, so even a read made the moment it finishes runs
          // gentle-ai again instead of answering from before the job.
          expect(readOnFinish).toBe(2);

          // A failed job carries gentle-ai's own message, and the next one can start.
          const failures: Array<GentleAiJob | null> = [];
          const watchingFailure = yield* service.streamJob.pipe(
            Stream.tap((job) => Effect.sync(() => failures.push(job))),
            Stream.takeUntil(
              (job) => job !== null && job.method === "backups.delete" && job.phase !== "running",
            ),
            Stream.runDrain,
            Effect.forkScoped,
          );
          yield* service.startJob("backups.delete", { id: "b9" });
          yield* Fiber.join(watchingFailure);
          expect(failures.at(-1)).toMatchObject({ phase: "failed", error: "No backup b9." });
        }),
      ),
    );

    it.effect(
      "installs gentle-ai from its release where its install scripts do, checksum first",
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const fileSystem = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            const platform = yield* HostProcess.Platform;
            const home = yield* fileSystem.makeTempDirectoryScoped({
              prefix: "t3-gentle-install-",
            });
            const asset = gentleAiReleaseAsset("9.9.9", platform, yield* HostProcess.Architecture);
            if (asset === null) return;
            const program = platform === "win32" ? "gentle-ai.exe" : "gentle-ai";
            const folder = asset.replace(/\.tar\.gz$/, "");
            yield* fileSystem.makeDirectory(path.join(home, "build", folder), { recursive: true });
            yield* fileSystem.writeFileString(path.join(home, "build", folder, program), "program");
            const tar =
              platform === "win32" ? path.join(SYSTEM_ROOT, "System32", "tar.exe") : "tar";
            const archive = path.join(home, asset);
            const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
            yield* spawner.string(
              ChildProcess.make(tar, ["-czf", archive, "-C", path.join(home, "build"), folder]),
            );
            const bytes = yield* fileSystem.readFile(archive);
            const digests = yield* Digest.Digest;
            const digest = Buffer.from(yield* digests.digest(Digest.sha256, bytes)).toString("hex");

            // A release server: the latest tag, its checksums, and the archive.
            const release = (checksum: string) =>
              HttpClient.make((request) => {
                const url = request.url;
                const body = url.endsWith("/releases/latest")
                  ? '{"tag_name":"v9.9.9"}'
                  : url.endsWith("/checksums.txt")
                    ? `${checksum}  ${asset}\n`
                    : url.endsWith(`/${asset}`)
                      ? bytes
                      : null;
                return Effect.succeed(
                  HttpClientResponse.fromWeb(
                    request,
                    new Response(body, { status: body === null ? 404 : 200 }),
                  ),
                );
              });
            const environment = {
              ...process.env,
              PATH: home,
              Path: home,
              HOME: home,
              USERPROFILE: home,
              LOCALAPPDATA: path.join(home, "local"),
            };
            const target =
              platform === "win32"
                ? path.join(home, "local", "Programs", "gentle-ai", program)
                : path.join(home, ".local", "bin", program);
            const installWith = (checksum: string) =>
              Effect.gen(function* () {
                const gentleAi = yield* GentleAi;
                return yield* gentleAi.action({ action: "install" });
              }).pipe(
                Effect.provide(
                  layer.pipe(Layer.provide(ServerSettings.layerTest({ gentleAiBinaryPath: "" }))),
                ),
                Effect.provideService(HttpClient.HttpClient, release(checksum)),
                Effect.provideService(HostProcess.Environment, environment),
              );

            const tampered = yield* Effect.flip(installWith("0".repeat(64)));
            expect(tampered).toMatchObject({
              detail: expect.stringContaining("does not match its checksum"),
            });
            expect(yield* fileSystem.exists(target)).toBe(false);

            yield* installWith(digest);
            expect(yield* fileSystem.readFileString(target)).toBe("program");
          }),
        ),
    );

    it.effect(
      "offers the fork's release to a fork build that cannot update itself, and installs it in place",
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const fileSystem = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            const platform = yield* HostProcess.Platform;
            const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-gentle-fork-" });
            const latest = "5.3.0-t3.bbbbbbb";
            const asset = gentleAiReleaseAsset(latest, platform, yield* HostProcess.Architecture);
            if (asset === null) return;
            const calls = path.join(home, "calls.log");
            // A gentle-ai that speaks the API; `checks` is what its update check says of itself.
            const fake = (version: string, status: string) => {
              const script = path.join(home, `gentle-ai-${version}.cjs`);
              const source = `const fs = require("node:fs");
const [command, method] = process.argv.slice(2);
if (command === "version") { process.stdout.write("gentle-ai ${version}\\n"); process.exit(0); }
const line = (value) => process.stdout.write(JSON.stringify({ schema: "gentle-ai.api/v1", ...value }) + "\\n");
fs.appendFileSync(${encodeJson(calls)}, "${version} " + method + "\\n");
if (method === "describe") line({ type: "result", data: { version: "${version}", apiVersion: 1, methods: ["describe", "status"], features: [] } });
else if (method === "status") line({ type: "result", data: { version: "${version}", system: { os: "linux", arch: "amd64", shell: "bash", supported: true }, agents: [], components: [], presets: [], personas: [], skills: [], state: { pendingSync: false, background: {} }, openCodeDetected: false, builderEngines: [] } });
else if (method === "updates") line({ type: "result", data: { checked: true, tools: [{ id: "gentle-ai", name: "gentle-ai", status: "${status}", installed: "${version}", latest: "5.3.0", updateAvailable: false }, { id: "engram", name: "engram", status: "up-to-date", installed: "3.7.2", latest: "3.7.2", updateAvailable: false }] } });
else if (method === "upgrade") line({ type: "result", data: { upgraded: [], failed: [], skipped: [], files: [], restartRequired: false, syncPending: false } });
else line({ type: "error", error: { code: "unsupported", message: "unknown method" } });
`;
              const launcher =
                platform === "win32"
                  ? `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`
                  : `#!/bin/sh\nexec '${process.execPath}' '${script}' "$@"\n`;
              return fileSystem.writeFileString(script, source).pipe(Effect.as(launcher));
            };
            // The fork build T3 Code runs, made before fork releases knew where to update from.
            const binary = path.join(home, platform === "win32" ? "gentle-ai.cmd" : "gentle-ai");
            yield* fileSystem.writeFileString(binary, yield* fake("5.1.0-t3.aaaaaaa", "dev-build"));
            if (platform !== "win32") yield* fileSystem.chmod(binary, 0o755);

            // The fork's latest release carries a gentle-ai that knows its update source.
            const folder = asset.replace(/\.tar\.gz$/, "");
            const program = platform === "win32" ? "gentle-ai.exe" : "gentle-ai";
            yield* fileSystem.makeDirectory(path.join(home, "build", folder), { recursive: true });
            yield* fileSystem.writeFileString(
              path.join(home, "build", folder, program),
              yield* fake(latest, "up-to-date"),
            );
            const tar =
              platform === "win32" ? path.join(SYSTEM_ROOT, "System32", "tar.exe") : "tar";
            const archive = path.join(home, asset);
            const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
            yield* spawner.string(
              ChildProcess.make(tar, ["-czf", archive, "-C", path.join(home, "build"), folder]),
            );
            const bytes = yield* fileSystem.readFile(archive);
            const digests = yield* Digest.Digest;
            const digest = Buffer.from(yield* digests.digest(Digest.sha256, bytes)).toString("hex");
            const releaseServer = HttpClient.make((request) => {
              const url = request.url;
              const body = url.endsWith("/releases/latest")
                ? `{"tag_name":"v${latest}"}`
                : url.endsWith("/checksums.txt")
                  ? `${digest}  ${asset}\n`
                  : url.endsWith(`/${asset}`)
                    ? bytes
                    : null;
              return Effect.succeed(
                HttpClientResponse.fromWeb(
                  request,
                  new Response(body, { status: body === null ? 404 : 200 }),
                ),
              );
            });

            const context = yield* Layer.build(
              layer.pipe(Layer.provide(ServerSettings.layerTest({ gentleAiBinaryPath: binary }))),
            ).pipe(
              Effect.provideService(HttpClient.HttpClient, releaseServer),
              Effect.provideService(HostProcess.Environment, {
                ...process.env,
                HOME: home,
                USERPROFILE: home,
              }),
            );
            const service = Context.get(context, GentleAi);
            yield* service.refresh;

            // gentle-ai calls itself a dev build and offers nothing; T3 Code offers the fork's
            // release instead, and leaves the other tools as gentle-ai answered.
            expect(yield* service.query("updates", {})).toMatchObject({
              tools: [
                {
                  id: "gentle-ai",
                  status: "update-available",
                  installed: "5.1.0-t3.aaaaaaa",
                  latest,
                  updateAvailable: true,
                },
                { id: "engram", updateAvailable: false },
              ],
            });

            // Updating installs the release over the binary T3 Code runs, then gentle-ai's own
            // upgrade runs from the new binary.
            const watching = yield* service.streamJob.pipe(
              Stream.takeUntil((job) => job !== null && job.phase !== "running"),
              Stream.runCollect,
              Effect.forkScoped,
            );
            yield* service.startJob("upgrade", { sync: true });
            const finished = Array.from(yield* Fiber.join(watching)).at(-1);
            expect(finished).toMatchObject({
              phase: "succeeded",
              steps: [{ id: "gentle-ai:fork-release", status: "succeeded" }],
            });
            expect((yield* service.current).version).toBe(latest);
            const log = (yield* fileSystem.readFileString(calls)).split(/\r?\n/);
            expect(log).toContain(`${latest} upgrade`);
            expect(log).not.toContain("5.1.0-t3.aaaaaaa upgrade");
            expect(yield* service.query("updates", {})).toMatchObject({
              tools: [{ id: "gentle-ai", updateAvailable: false }, { id: "engram" }],
            });
          }),
        ),
    );
  },
);

it("names the skills and commands in a footprint", () => {
  expect(
    gentleAiResourceNames([
      "C:\\Users\\me\\.claude\\skills\\judgment-day",
      "/home/me/.config/opencode/commands/skill-registry.md",
      "/home/me/.config/opencode/skills/_shared/README.md",
      "/home/me/.claude/settings.json",
    ]),
  ).toEqual(["judgment-day", "skill-registry"]);
});

it("tags only what gentle-ai's footprint names, when it has one", () => {
  const skills: ServerProvider["skills"] = ["judgment-day", "sdd-apply", "mine"].map((name) => ({
    name,
    path: name,
    enabled: true,
  }));
  const status = { ...NOT_INSTALLED, installed: true, drivers: gentleAiDrivers(["claude-code"]) };
  const claude = {
    ...provider("claudeAgent"),
    skills,
  };
  // Without a footprint the built-in list decides; with one, only its names count.
  const [fromList] = withGentleAi([claude], status);
  const [fromFootprint] = withGentleAi([claude], { ...status, resources: ["judgment-day"] });
  expect(fromList?.skills?.filter((skill) => skill.package).map((skill) => skill.name)).toEqual([
    "judgment-day",
    "sdd-apply",
  ]);
  expect(
    fromFootprint?.skills?.filter((skill) => skill.package).map((skill) => skill.name),
  ).toEqual(["judgment-day"]);
});
