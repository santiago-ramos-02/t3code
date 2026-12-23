import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  EnvironmentAuthorizationError,
} from "@t3tools/contracts/auth";
import { DEFAULT_BOAT_SETTINGS } from "@t3tools/contracts/boat";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";
import * as Socket from "effect/socket/Socket";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as GitHubCredentials from "@t3tools/source-control-github/server/GitHubCredentials";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as Settings from "../serverSettings.ts";
import * as BoatMachines from "./BoatMachines.ts";
import { HostVersion } from "./forkRuntime.ts";

const SANDBOX_ID = "bx_test0001";
const HOST_VERSION = "0.9.0-nightly.20261026.1";
const MACHINE_URL = "https://box-node-test-3773.on.boat.dev";
// A second machine, which Boat gives its own address.
const OTHER_ID = "bx_test0004";
const OTHER_URL = "https://box-node-other-3773.on.boat.dev";
// Load per core and memory in use both at 10%, and both at 30%.
const IDLE_USAGE = "0.40 4 8000 7200\n";
const BUSIER_USAGE = "1.20 4 8000 5600\n";
// Exactly at the limit a machine no longer takes a thread.
const HALF_USAGE = "2.00 4 8000 4000\n";
// The machine Boat creates from a named snapshot after the stopped disk expired.
const RESTORED_ID = "bx_test0002";
const BUILD_ID = "bx_build0003";
// The token this server holds for GitHub, and the short-lived one the machine issues for itself.
const HOST_GITHUB_TOKEN = "ghp_hosttoken";
const MACHINE_ACCESS_TOKEN = "MACHINE-ACCESS-TOKEN";

type MachineReply = { readonly value: unknown } | { readonly stream: ReadonlyArray<unknown> };

interface BoatCall {
  readonly method: string;
  readonly path: string;
  readonly body: Record<string, unknown> | undefined;
  readonly headers: Readonly<Record<string, string>>;
}

const requestBody = (request: HttpClientRequest.HttpClientRequest) =>
  request.body._tag === "Uint8Array"
    ? (JSON.parse(new TextDecoder().decode(request.body.body)) as Record<string, unknown>)
    : undefined;

/** A fake Boat API; `pairing` is the stdout of `t3 auth pairing create --json`. */
const makeFakeBoat = (options: {
  readonly pairing?: string;
  readonly createFailure?: { readonly status: number; readonly message: string };
  // Holds the pairing command open after completing this, as a slow first start does.
  readonly pairingReached?: Deferred.Deferred<void>;
  // With pairingReached, completes the held pairing command when this completes.
  readonly pairingRelease?: Deferred.Deferred<void>;
  // Boat no longer has the sandbox, as after a delete from its dashboard.
  readonly gone?: boolean;
}) => {
  const calls: BoatCall[] = [];
  // What reached the machine's own T3 Code server over its public route.
  const machine = {
    tickets: [] as Array<{ readonly path: string; readonly authorization: string | undefined }>,
    sockets: [] as string[],
    closedSockets: 0,
    requests: [] as Array<{ readonly tag: string; readonly payload: unknown }>,
    // How the machine's T3 Code server answers a request: a success, or the items of a stream.
    reply: (_tag: string, _payload: unknown): MachineReply => ({ value: {} }),
  };
  // What a test changes about Boat and the machine's T3 Code server as it goes.
  const control = {
    serverStarts: true,
    // The machine's T3 Code server turns the access token down.
    rejectsAccessToken: false,
    // T3 Code already answers on the machine, as on one that was not stopped.
    t3Up: false,
    // The machine already runs this server's build, so nothing is downloaded.
    runtimeCurrent: false,
    // The branches its checkouts' origin has.
    originBranches: [] as string[],
    // The fork published a release for this server's build.
    releasePublished: true,
    // The id Boat gives the next new machine.
    nextSandboxId: SANDBOX_ID,
    // What each machine prints for its load and memory; unlisted machines are idle.
    usage: {} as Record<string, string>,
    report: {
      activeTurns: 0,
      threads: 1,
      deletedThreads: 0,
      lastActivityAt: null as string | null,
      settledAt: null as string | null,
      merged: false,
    },
    checkouts: {
      integrated: false,
      unpushed: false,
      trackedChanges: false,
      untrackedFiles: false,
      ignoredFiles: false,
    },
    // Boat deleted the stopped disk after its free days.
    expired: false,
    snapshots: [] as Array<{ name: string; createdAt: string }>,
    stopped: new Set<string>(),
    // The last line the template's update script logged.
    templateLog: "updated=Claude Code,Codex;failed=Pi with Gentle AI\n",
  };
  const json = (request: HttpClientRequest.HttpClientRequest, body: unknown, status = 200) =>
    Effect.succeed(HttpClientResponse.fromWeb(request, Response.json(body, { status })));
  const client = HttpClient.make((request) => {
    const url = new URL(request.url);
    if (url.hostname.endsWith(".on.boat.dev")) {
      machine.tickets.push({ path: url.pathname, authorization: request.headers.authorization });
      return control.rejectsAccessToken
        ? json(request, { error: "Unauthorized" }, 401)
        : json(request, { ticket: "TICKET-1", expiresAt: "2026-10-26T12:00:00.000Z" });
    }
    const body = requestBody(request);
    calls.push({ method: request.method, path: url.pathname, body, headers: request.headers });
    const path = url.pathname.replace(/^\/api\/v1/, "");
    if (request.method === "POST" && path === "/sandboxes") {
      if (options.createFailure) {
        return json(
          request,
          { message: options.createFailure.message },
          options.createFailure.status,
        );
      }
      const from = String(body?.from ?? "");
      const id = from.startsWith("t3-boat-")
        ? RESTORED_ID
        : from.endsWith("-source")
          ? BUILD_ID
          : control.nextSandboxId;
      return json(request, { sandbox: { id, state: "provisioning" } });
    }
    if (path === "/named-snapshots") {
      if (request.method === "GET") {
        return json(request, { snapshots: control.snapshots, allowance: { free: 10 } });
      }
      control.snapshots.push({ name: String(body?.name), createdAt: "2026-10-23T00:00:00.000Z" });
      return json(request, { status: "saving" }, 202);
    }
    const named = /^\/named-snapshots\/(.+)$/.exec(path);
    if (named && request.method === "DELETE") {
      control.snapshots = control.snapshots.filter((snapshot) => snapshot.name !== named[1]);
      return json(request, { ok: true });
    }
    const sandbox = /^\/sandboxes\/([^/]+)(\/.*)?$/.exec(path);
    if (sandbox === null) {
      return json(request, { message: `unexpected ${request.method} ${path}` }, 404);
    }
    const [, id = "", action = ""] = sandbox;
    if (options.gone && id === SANDBOX_ID) {
      return json(request, { message: "Sandbox not found." }, 404);
    }
    if (request.method === "GET" && action === "") {
      return json(request, {
        type: "sandbox.info",
        sandbox: {
          id,
          state: control.stopped.has(id) ? "archived" : "idle",
          subdomain: "box-node-test",
        },
      });
    }
    if (request.method === "PATCH" && action === "") return json(request, { ok: true });
    if (action === "/commands") {
      const command = String(body?.command ?? "");
      if (body?.detached === true) return json(request, { type: "command.started" });
      const result = (exitCode: number, stdout: string) =>
        json(request, { exitCode, stdout, stderr: "" });
      if (command.includes("/tmp/t3-template.sh")) return result(0, "");
      if (command.includes("cat /tmp/t3-template.status")) return result(0, "0\n");
      if (command.startsWith("tail -n 1 /tmp/t3-template.log"))
        return result(0, control.templateLog);
      if (command.includes("base64 -d")) {
        const checkouts = command.includes("REPORT=checkouts") ? control.checkouts : null;
        return result(0, `login noise\n${JSON.stringify({ ...control.report, checkouts })}\n`);
      }
      if (command.includes("/proc/loadavg")) return result(0, control.usage[id] ?? IDLE_USAGE);
      if (command.includes("echo up || echo down")) {
        return result(0, control.t3Up ? "up\n" : "down\n");
      }
      if (command.includes("ls-remote")) {
        return result(
          control.originBranches.some((branch) => command.includes(`'refs/heads/${branch}'`))
            ? 0
            : 2,
          "",
        );
      }
      if (command.includes("echo current || echo other")) {
        return result(0, control.runtimeCurrent ? "current\n" : "other\n");
      }
      if (command.includes("curl -fsSL")) {
        return result(0, control.releasePublished ? "installed\n" : "unavailable\n");
      }
      if (command.includes("auth session issue"))
        return result(
          0,
          `${MACHINE_ACCESS_TOKEN}
`,
        );
      if (command.includes("seq 1 120")) return result(control.serverStarts ? 0 : 1, "");
      if (command.includes("linkedEnvironmentsEnabled")) return result(0, "");
      if (command.includes("auth pairing create")) {
        if (options.pairingReached) {
          const reached = Deferred.succeed(options.pairingReached, undefined);
          return options.pairingRelease === undefined
            ? reached.pipe(Effect.andThen(Effect.never))
            : reached.pipe(
                Effect.andThen(Deferred.await(options.pairingRelease)),
                Effect.andThen(
                  options.pairing === undefined ? result(1, "") : result(0, options.pairing),
                ),
              );
        }
        return options.pairing === undefined ? result(1, "") : result(0, options.pairing);
      }
      return result(127, "");
    }
    if (action === "/host")
      return json(request, { url: id === OTHER_ID ? OTHER_URL : MACHINE_URL });
    if (action === "/resume" && control.expired) {
      return json(
        request,
        { code: "snapshot_data_expired", message: "The stopped disk was deleted." },
        409,
      );
    }
    if (action === "/stop") control.stopped.add(id);
    if (action === "/resume") control.stopped.delete(id);
    if (action === "/stop" || action === "/resume") return json(request, { ok: true });
    if (request.method === "DELETE" && action === "") return json(request, { ok: true });
    return json(request, { message: `unexpected ${request.method} ${path}` }, 404);
  });
  return { calls, client, control, machine };
};
type FakeBoat = ReturnType<typeof makeFakeBoat>;

const RpcRequest = Schema.TaggedStruct("Request", {
  id: Schema.Union([Schema.String, Schema.Number]),
  tag: Schema.String,
  payload: Schema.Unknown,
});
const decodeRpcRequest = Schema.decodeUnknownOption(Schema.fromJsonString(RpcRequest));

type SocketListener = (event: { readonly type: string; readonly data?: unknown }) => void;

/** The machine's WebSocket: it records each RPC request and answers it as a success. */
class FakeMachineSocket {
  static readonly OPEN = 1;
  readyState = 0;
  private readonly listeners = new Map<string, Set<SocketListener>>();

  private readonly machine: FakeBoat["machine"];

  constructor(url: string, machine: FakeBoat["machine"]) {
    this.machine = machine;
    machine.sockets.push(url);
    queueMicrotask(() => {
      this.readyState = FakeMachineSocket.OPEN;
      this.emit({ type: "open" });
    });
  }

  addEventListener(type: string, listener: SocketListener) {
    this.listeners.set(type, (this.listeners.get(type) ?? new Set()).add(listener));
  }

  removeEventListener(type: string, listener: SocketListener) {
    this.listeners.get(type)?.delete(listener);
  }

  send(data: string) {
    const request = decodeRpcRequest(data);
    if (Option.isNone(request)) return;
    const { id, tag, payload } = request.value;
    this.machine.requests.push({ tag, payload });
    const reply = this.machine.reply(tag, payload);
    const message = (body: object) =>
      queueMicrotask(() =>
        this.emit({ type: "message", data: JSON.stringify({ requestId: id, ...body }) }),
      );
    if ("stream" in reply) {
      message({ _tag: "Chunk", values: reply.stream });
      message({ _tag: "Exit", exit: { _tag: "Success", value: null } });
    } else {
      message({ _tag: "Exit", exit: { _tag: "Success", value: reply.value } });
    }
  }

  close() {
    this.machine.closedSockets += 1;
    this.readyState = 3;
    this.emit({ type: "close" });
  }

  private emit(event: { readonly type: string; readonly data?: unknown }) {
    for (const listener of this.listeners.get(event.type) ?? []) listener(event);
  }
}

const PAIRING_OUTPUT =
  'npm warn exec installing t3\n{"id":"p1","credential":"PAIR-CODE","scopes":[]}';

// A fresh environment per test; services built within one test share its state directory.
const layerEnvironment = Layer.mergeAll(ServerSecretStore.layer, Settings.layerTest()).pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-boat-test-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

/** A fake Boat CLI; without `login` it is not installed. */
const makeFakeCli = (login?: { readonly signedIn: boolean; readonly revokeFails?: boolean }) => {
  const calls: Array<ReadonlyArray<string>> = [];
  const output = (code: number, stdout: string) => ({
    stdout,
    stderr: code === 0 ? "" : "boat: not signed in",
    code: ChildProcessSpawner.ExitCode(code),
    timedOut: false,
    stdoutTruncated: false,
    stderrTruncated: false,
    stdoutInvalidUtf8: false,
    stderrInvalidUtf8: false,
  });
  const runner = ProcessRunner.ProcessRunner.of({
    run: (input) => {
      calls.push(input.args);
      if (!login) return Effect.succeed(output(127, ""));
      const [command, action] = input.args;
      if (command === "status") {
        return Effect.succeed(
          output(
            0,
            JSON.stringify({ account: { signedIn: login.signedIn, identifier: "me@x.dev" } }),
          ),
        );
      }
      if (command === "api-key" && action === "create") {
        return Effect.succeed(
          login.signedIn
            ? output(
                0,
                JSON.stringify({
                  secret: "boat_cli_key",
                  apiKey: { id: "key_cli", name: "T3 Code" },
                }),
              )
            : output(1, ""),
        );
      }
      if (command === "api-key" && action === "revoke") {
        return Effect.succeed(login.revokeFails ? output(1, "") : output(0, "{}"));
      }
      return Effect.succeed(output(2, ""));
    },
  });
  return { calls, runner };
};

/** This server's GitHub credential; `null` is a server nobody signed in to GitHub on. */
const makeFakeGitHub = (token: string | null) =>
  GitHubCredentials.GitHubCredentials.of({
    get: (host) =>
      token === null
        ? Effect.fail(new GitHubCredentials.GitHubNotSignedInError({ host }))
        : Effect.succeed({
            host,
            token: Redacted.make(token),
            source: "env",
            fingerprint: "fingerprint",
          }),
    saved: () => Effect.succeedNone,
    fingerprint: () => Effect.succeed("fingerprint"),
    invalidate: () => Effect.void,
  });

const makeService = (
  boat: FakeBoat,
  cli: ProcessRunner.ProcessRunner["Service"] = makeFakeCli().runner,
  hostVersion = HOST_VERSION,
  githubToken: string | null = HOST_GITHUB_TOKEN,
) =>
  BoatMachines.make.pipe(
    Effect.provideService(HttpClient.HttpClient, boat.client),
    Effect.provideService(GitHubCredentials.GitHubCredentials, makeFakeGitHub(githubToken)),
    Effect.provideService(
      Socket.WebSocketConstructor,
      (url) => new FakeMachineSocket(url, boat.machine) as unknown as globalThis.WebSocket,
    ),
    Effect.provideService(ProcessRunner.ProcessRunner, cli),
    Effect.provideService(HostVersion, hostVersion),
  );

const callsTo = (calls: ReadonlyArray<BoatCall>, method: string, suffix: string) =>
  calls.filter((call) => call.method === method && call.path.endsWith(suffix));

describe("BoatMachines", () => {
  it.effect("refuses to start a machine without an API key", () =>
    Effect.gen(function* () {
      const boat = makeFakeBoat({ pairing: PAIRING_OUTPUT });
      const service = yield* makeService(boat);
      const error = yield* service.spawn({}).pipe(Effect.flip);
      assert.strictEqual(error.detail, "Add a Boat API key in Settings first.");
      assert.strictEqual(boat.calls.length, 0);
      assert.strictEqual((yield* service.current).configured, false);
    }).pipe(Effect.provide(layerEnvironment)),
  );

  it.effect("starts T3 Code on a new machine and returns its pairing credential", () =>
    Effect.gen(function* () {
      const boat = makeFakeBoat({ pairing: PAIRING_OUTPUT });
      const service = yield* makeService(boat);
      const configured = yield* service.configure({
        apiKey: " boat_test_key ",
        settings: { template: "mappstock-template", defaultSize: "default", idleStopMinutes: 5 },
      });
      assert.strictEqual(configured.configured, true);

      const result = yield* service.spawn({ size: "large" });

      assert.strictEqual(result.httpBaseUrl, MACHINE_URL);
      assert.strictEqual(result.pairingCredential, "PAIR-CODE");
      assert.deepStrictEqual(
        {
          state: result.machine.state,
          size: result.machine.size,
          url: result.machine.httpBaseUrl,
        },
        { state: "running", size: "large", url: MACHINE_URL },
      );
      const [create] = callsTo(boat.calls, "POST", "/sandboxes");
      assert.deepStrictEqual(create?.body, {
        type: "large",
        ttlSeconds: BoatMachines.BOAT_MACHINE_TTL_SECONDS,
        from: "mappstock-template",
      });
      assert.strictEqual(create?.headers.authorization, "Bearer boat_test_key");
      // T3 was not running yet, so it was named and started in the background.
      const commands = boat.calls.map((call) => String(call.body?.command ?? ""));
      const named = commands.findIndex((command) => command.includes("Boat · large · 0001"));
      const startedAt = boat.calls.findIndex((call) => call.body?.detached === true);
      assert.isAbove(named, -1);
      assert.isAbove(startedAt, named);
      assert.strictEqual(boat.calls.filter((call) => call.body?.detached === true).length, 1);
      const [hosted] = callsTo(boat.calls, "POST", "/host");
      assert.deepStrictEqual(hosted?.body, { port: BoatMachines.BOAT_T3_PORT, public: true });

      // The machine list survives a restart; the key itself is never in the status.
      const restarted = yield* makeService(boat);
      const status = yield* restarted.current;
      assert.deepStrictEqual(
        status.machines.map((machine) => [machine.sandboxId, machine.state]),
        [[SANDBOX_ID, "running"]],
      );
      assert.notInclude(JSON.stringify(status), "boat_test_key");

      // Stop, resume and delete act on that machine through Boat.
      const stopped = yield* restarted.machineAction({ sandboxId: SANDBOX_ID, action: "stop" });
      assert.strictEqual(stopped.machines[0]?.state, "stopped");
      const resumed = yield* restarted.machineAction({ sandboxId: SANDBOX_ID, action: "resume" });
      assert.strictEqual(resumed.machines[0]?.state, "running");
      assert.deepStrictEqual(callsTo(boat.calls, "POST", "/resume")[0]?.body, {
        ttlSeconds: BoatMachines.BOAT_MACHINE_TTL_SECONDS,
      });
      const deleted = yield* restarted.machineAction({ sandboxId: SANDBOX_ID, action: "delete" });
      assert.deepStrictEqual(deleted.machines, []);
      const [deletion] = callsTo(boat.calls, "DELETE", `/sandboxes/${SANDBOX_ID}`);
      assert.strictEqual(deletion?.headers["x-ascii-confirm-delete"], SANDBOX_ID);
    }).pipe(Effect.provide(layerEnvironment)),
  );

  it.effect("gives a new machine this server's GitHub token through its own HTTPS route", () =>
    Effect.gen(function* () {
      const boat = makeFakeBoat({ pairing: PAIRING_OUTPUT });
      const service = yield* makeService(boat);
      yield* service.configure({ apiKey: "boat_test_key" });

      const result = yield* service.spawn({});

      // The machine issues a short-lived token for itself; the host never reuses the pairing one.
      const issued = boat.calls
        .map((call) => String(call.body?.command ?? ""))
        .filter((command) => command.includes("auth session issue"));
      assert.strictEqual(issued.length, 1);
      assert.include(issued[0], "--scope settings:write");
      assert.notStrictEqual(MACHINE_ACCESS_TOKEN, result.pairingCredential);
      assert.deepStrictEqual(boat.machine.tickets, [
        { path: "/api/auth/websocket-ticket", authorization: `Bearer ${MACHINE_ACCESS_TOKEN}` },
      ]);
      assert.strictEqual(boat.machine.sockets.length, 1);
      assert.include(
        boat.machine.sockets[0],
        "wss://box-node-test-3773.on.boat.dev/ws?wsTicket=TICKET-1",
      );
      assert.deepStrictEqual(boat.machine.requests, [
        {
          tag: "server.updateSettings",
          payload: {
            patch: {
              sourceControlHosts: { github: { tokens: { "github.com": HOST_GITHUB_TOKEN } } },
            },
          },
        },
      ]);

      // Boat records every command, so the token must not be in any of them, nor in saved state.
      assert.notInclude(JSON.stringify(boat.calls), HOST_GITHUB_TOKEN);
      assert.notInclude(JSON.stringify(boat.calls), btoa(HOST_GITHUB_TOKEN));
      assert.notInclude(JSON.stringify(yield* service.current), HOST_GITHUB_TOKEN);
      const fileSystem = yield* FileSystem.FileSystem;
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const saved = yield* fileSystem.readFileString(`${stateDir}/boat.json`);
      assert.notInclude(saved, HOST_GITHUB_TOKEN);
      assert.strictEqual(result.machine.notice, null);
    }).pipe(Effect.provide(layerEnvironment)),
  );

  describe("start steps", () => {
    // Every distinct step list the status stream showed for the machine while it started.
    const watchStartSteps = (service: BoatMachines.BoatMachines["Service"]) =>
      Effect.gen(function* () {
        const seen: Array<ReadonlyArray<string>> = [];
        const watching = yield* Deferred.make<void>();
        const fiber = yield* service.streamChanges.pipe(
          Stream.runForEach((status) =>
            Effect.gen(function* () {
              yield* Deferred.succeed(watching, undefined);
              const steps = status.machines[0]?.startSteps;
              const last = seen.at(-1);
              if (steps && JSON.stringify(steps) !== JSON.stringify(last)) seen.push(steps);
            }),
          ),
          Effect.forkChild,
        );
        yield* Deferred.await(watching);
        return { seen, stop: Fiber.interrupt(fiber) };
      });

    it.effect("reports installing and signing in through the status stream, in order", () =>
      Effect.gen(function* () {
        const boat = makeFakeBoat({ pairing: PAIRING_OUTPUT });
        const service = yield* makeService(boat);
        yield* service.configure({ apiKey: "boat_test_key" });
        const watcher = yield* watchStartSteps(service);

        const result = yield* service.spawn({});
        yield* watcher.stop;

        assert.deepStrictEqual(watcher.seen, [
          ["starting"],
          ["starting", "installing"],
          ["starting", "installing", "signing-in"],
          [],
        ]);
        // The saved machine is past its start, while the result keeps what the start went through.
        assert.deepStrictEqual(result.machine.startSteps, ["starting", "installing", "signing-in"]);
        assert.deepStrictEqual((yield* service.current).machines[0]?.startSteps, []);
      }).pipe(Effect.provide(layerEnvironment)),
    );

    it.effect("lists the starting machine with the id its start request carried", () =>
      Effect.gen(function* () {
        const boat = makeFakeBoat({ pairing: PAIRING_OUTPUT });
        const service = yield* makeService(boat);
        yield* service.configure({ apiKey: "boat_test_key" });
        const startIds = new Set<string | null>();
        const watching = yield* Deferred.make<void>();
        const fiber = yield* service.streamChanges.pipe(
          Stream.runForEach((status) =>
            Effect.gen(function* () {
              yield* Deferred.succeed(watching, undefined);
              const machine = status.machines[0];
              if (machine?.state === "starting") startIds.add(machine.startId);
            }),
          ),
          Effect.forkChild,
        );
        yield* Deferred.await(watching);

        yield* service.spawn({ startId: "start-1" });
        yield* Fiber.interrupt(fiber);

        assert.deepStrictEqual([...startIds], ["start-1"]);
      }).pipe(Effect.provide(layerEnvironment)),
    );

    it.effect("leaves out installing and signing in when there is nothing to do for them", () =>
      Effect.gen(function* () {
        const boat = makeFakeBoat({ pairing: PAIRING_OUTPUT });
        boat.control.runtimeCurrent = true;
        const service = yield* makeService(boat, makeFakeCli().runner, HOST_VERSION, null);
        yield* service.configure({ apiKey: "boat_test_key" });
        const watcher = yield* watchStartSteps(service);

        const result = yield* service.spawn({});
        yield* watcher.stop;

        assert.deepStrictEqual(watcher.seen, [["starting"], []]);
        assert.deepStrictEqual(result.machine.startSteps, ["starting"]);
      }).pipe(Effect.provide(layerEnvironment)),
    );

    it.effect("takes no start steps when a stopped machine resumes", () =>
      Effect.gen(function* () {
        const boat = makeFakeBoat({ pairing: PAIRING_OUTPUT });
        const service = yield* makeService(boat);
        yield* service.configure({ apiKey: "boat_test_key" });
        yield* service.spawn({});
        yield* service.machineAction({ sandboxId: SANDBOX_ID, action: "stop" });
        const watcher = yield* watchStartSteps(service);

        yield* service.machineAction({ sandboxId: SANDBOX_ID, action: "resume" });
        yield* watcher.stop;

        assert.deepStrictEqual(watcher.seen, [[]]);
      }).pipe(Effect.provide(layerEnvironment)),
    );
  });

  it.effect("gives a resumed machine the GitHub token again", () =>
    Effect.gen(function* () {
      const boat = makeFakeBoat({ pairing: PAIRING_OUTPUT });
      const service = yield* makeService(boat);
      yield* service.configure({ apiKey: "boat_test_key" });
      yield* service.spawn({});
      yield* service.machineAction({ sandboxId: SANDBOX_ID, action: "stop" });
      yield* service.machineAction({ sandboxId: SANDBOX_ID, action: "resume" });

      assert.strictEqual(boat.machine.requests.length, 2);
      assert.notInclude(JSON.stringify(boat.calls), HOST_GITHUB_TOKEN);
    }).pipe(Effect.provide(layerEnvironment)),
  );

  it.effect(
    "starts a machine without GitHub access and says private repositories will not clone or push",
    () =>
      Effect.gen(function* () {
        const boat = makeFakeBoat({ pairing: PAIRING_OUTPUT });
        const service = yield* makeService(boat, undefined, undefined, null);
        yield* service.configure({ apiKey: "boat_test_key" });

        const result = yield* service.spawn({});

        assert.strictEqual(result.machine.state, "running");
        assert.strictEqual(result.pairingCredential, "PAIR-CODE");
        assert.include(result.machine.notice, "cannot clone private repositories or push");
        assert.deepStrictEqual(boat.machine.tickets, []);
        assert.deepStrictEqual(boat.machine.requests, []);
        assert.isFalse(
          boat.calls.some((call) =>
            String(call.body?.command ?? "").includes("auth session issue"),
          ),
        );
      }).pipe(Effect.provide(layerEnvironment)),
  );

  it.effect("keeps the machine and says so when it turns the GitHub token away", () =>
    Effect.gen(function* () {
      const boat = makeFakeBoat({ pairing: PAIRING_OUTPUT });
      boat.control.rejectsAccessToken = true;
      const service = yield* makeService(boat);
      yield* service.configure({ apiKey: "boat_test_key" });

      const result = yield* service.spawn({});

      assert.strictEqual(result.machine.state, "running");
      assert.include(result.machine.notice, "cannot clone private repositories or push");
      assert.notInclude(JSON.stringify(result), HOST_GITHUB_TOKEN);
      assert.deepStrictEqual(boat.machine.requests, []);
    }).pipe(Effect.provide(layerEnvironment)),
  );

  it.effect("keeps both notices when the fork build is missing and GitHub is not signed in", () =>
    Effect.gen(function* () {
      const boat = makeFakeBoat({ pairing: PAIRING_OUTPUT });
      boat.control.releasePublished = false;
      const service = yield* makeService(boat, undefined, undefined, null);
      yield* service.configure({ apiKey: "boat_test_key" });

      const { machine } = yield* service.spawn({});

      assert.include(machine.notice, "cannot clone private repositories or push");
      assert.include(machine.notice, "could not be installed");
    }).pipe(Effect.provide(layerEnvironment)),
  );

  it.effect("deletes a machine whose T3 Code server never pairs", () =>
    Effect.gen(function* () {
      const boat = makeFakeBoat({});
      const service = yield* makeService(boat);
      yield* service.configure({ apiKey: "boat_test_key" });

      const error = yield* service.spawn({}).pipe(Effect.flip);

      assert.strictEqual(
        error.detail,
        "T3 Code on the Boat machine did not create a pairing link.",
      );
      assert.strictEqual(callsTo(boat.calls, "DELETE", `/sandboxes/${SANDBOX_ID}`).length, 1);
      assert.deepStrictEqual((yield* service.current).machines, []);
    }).pipe(Effect.provide(layerEnvironment)),
  );

  it.effect("deletes the machine when the client goes away while it starts", () =>
    Effect.gen(function* () {
      const pairingReached = yield* Deferred.make<void>();
      const boat = makeFakeBoat({ pairingReached });
      const service = yield* makeService(boat);
      yield* service.configure({ apiKey: "boat_test_key" });

      const spawning = yield* service.spawn({}).pipe(Effect.forkChild);
      yield* Deferred.await(pairingReached);
      yield* Fiber.interrupt(spawning);

      assert.strictEqual(callsTo(boat.calls, "DELETE", `/sandboxes/${SANDBOX_ID}`).length, 1);
      assert.deepStrictEqual((yield* service.current).machines, []);
    }).pipe(Effect.provide(layerEnvironment)),
  );

  it.effect("deletes a machine left starting when the server stopped", () =>
    Effect.gen(function* () {
      const boat = makeFakeBoat({ pairing: PAIRING_OUTPUT });
      yield* (yield* makeService(boat)).configure({ apiKey: "boat_test_key" });
      // What a server that exited mid-start leaves behind.
      const fileSystem = yield* FileSystem.FileSystem;
      const { stateDir } = yield* ServerConfig.ServerConfig;
      yield* fileSystem.writeFileString(
        `${stateDir}/boat.json`,
        JSON.stringify({
          settings: DEFAULT_BOAT_SETTINGS,
          machines: [
            {
              sandboxId: SANDBOX_ID,
              size: "default",
              state: "starting",
              httpBaseUrl: null,
              createdAt: "2026-10-22T00:00:00.000Z",
              problem: null,
            },
          ],
        }),
      );

      const restarted = yield* makeService(boat);
      yield* restarted.streamChanges.pipe(
        Stream.filter((status) => status.machines.length === 0),
        Stream.runHead,
      );
      assert.strictEqual(callsTo(boat.calls, "DELETE", `/sandboxes/${SANDBOX_ID}`).length, 1);
    }).pipe(Effect.provide(layerEnvironment)),
  );

  it.effect("forgets a machine deleted outside T3 Code", () =>
    Effect.gen(function* () {
      const service = yield* makeService(makeFakeBoat({ pairing: PAIRING_OUTPUT }));
      yield* service.configure({ apiKey: "boat_test_key" });
      yield* service.spawn({});

      const gone = yield* makeService(makeFakeBoat({ gone: true }));
      const error = yield* gone
        .machineAction({ sandboxId: SANDBOX_ID, action: "resume" })
        .pipe(Effect.flip);
      assert.strictEqual(
        error.detail,
        "Boat no longer has this machine's disk, so T3 Code removed it.",
      );
      const status = yield* gone.current;
      assert.deepStrictEqual(status.machines, []);
      assert.strictEqual(status.deleted[0]?.reason, "Boat no longer has its disk.");
    }).pipe(Effect.provide(layerEnvironment)),
  );

  it.effect("reports Boat's own reason when it refuses a machine", () =>
    Effect.gen(function* () {
      const boat = makeFakeBoat({
        createFailure: { status: 402, message: "Your balance is empty." },
      });
      const service = yield* makeService(boat);
      yield* service.configure({ apiKey: "boat_test_key" });

      const error = yield* service.spawn({}).pipe(Effect.flip);

      assert.strictEqual(
        error.detail,
        "Boat could not create a machine (HTTP 402): Your balance is empty.",
      );
      assert.deepStrictEqual((yield* service.current).machines, []);
    }).pipe(Effect.provide(layerEnvironment)),
  );

  describe("make-template", () => {
    const makeTemplate = (boat: FakeBoat) =>
      Effect.gen(function* () {
        const service = yield* makeService(boat);
        yield* service.configure({ apiKey: "boat_test_key" });
        yield* service.spawn({});
        const started = yield* service.machineAction({
          sandboxId: SANDBOX_ID,
          action: "make-template",
        });
        assert.strictEqual(started.templateBuild?.state, "running");
        const ended = yield* service.streamChanges.pipe(
          Stream.filter((status) => status.templateBuild?.state !== "running"),
          Stream.runHead,
        );
        return Option.getOrThrow(ended);
      });

    it.effect("saves an updated copy as the template new machines start from", () =>
      Effect.gen(function* () {
        const boat = makeFakeBoat({ pairing: PAIRING_OUTPUT });
        const status = yield* makeTemplate(boat);
        assert.deepStrictEqual(status.templateBuild, {
          sandboxId: SANDBOX_ID,
          state: "done",
          detail: 'New machines start from "t3code-template". Could not update Pi with Gentle AI.',
        });
        assert.strictEqual(status.settings.template, "t3code-template");
        const builds = callsTo(boat.calls, "POST", "/sandboxes");
        assert.strictEqual(builds.at(-1)?.body?.from, "t3code-template-source");
        assert.deepStrictEqual(
          boat.control.snapshots.map((snapshot) => snapshot.name),
          ["t3code-template"],
        );
        assert.strictEqual(callsTo(boat.calls, "DELETE", `/sandboxes/${BUILD_ID}`).length, 1);
        // The machine itself keeps running.
        assert.strictEqual(callsTo(boat.calls, "POST", `/sandboxes/${SANDBOX_ID}/stop`).length, 0);
        assert.strictEqual(status.machines[0]?.state, "running");
      }).pipe(Effect.provide(layerEnvironment)),
    );

    it.effect("keeps the old template and says why when the update does not finish", () =>
      Effect.gen(function* () {
        const boat = makeFakeBoat({ pairing: PAIRING_OUTPUT });
        boat.control.templateLog = "npm ERR! killed\n";
        const status = yield* makeTemplate(boat);
        assert.deepStrictEqual(status.templateBuild, {
          sandboxId: SANDBOX_ID,
          state: "failed",
          detail: "The template's update script did not finish.",
        });
        assert.strictEqual(status.settings.template, null);
        assert.deepStrictEqual(boat.control.snapshots, []);
        assert.strictEqual(callsTo(boat.calls, "DELETE", `/sandboxes/${BUILD_ID}`).length, 1);
      }).pipe(Effect.provide(layerEnvironment)),
    );
  });

  it.effect("starts T3 Code again when a stopped machine resumes", () =>
    Effect.gen(function* () {
      const boat = makeFakeBoat({ pairing: PAIRING_OUTPUT });
      const service = yield* makeService(boat);
      yield* service.configure({ apiKey: "boat_test_key" });
      yield* service.spawn({});
      yield* service.machineAction({ sandboxId: SANDBOX_ID, action: "stop" });

      const resumed = yield* service.machineAction({ sandboxId: SANDBOX_ID, action: "resume" });
      assert.strictEqual(resumed.machines[0]?.state, "running");
      const serves = callsTo(boat.calls, "POST", "/commands").filter(
        (call) => call.body?.detached === true,
      );
      assert.strictEqual(serves.length, 2);
    }).pipe(Effect.provide(layerEnvironment)),
  );

  it.effect("pairs again with a stopped machine by resuming it with links turned on", () =>
    Effect.gen(function* () {
      const boat = makeFakeBoat({ pairing: PAIRING_OUTPUT });
      const service = yield* makeService(boat);
      yield* service.configure({ apiKey: "boat_test_key" });
      yield* service.spawn({});
      yield* service.machineAction({ sandboxId: SANDBOX_ID, action: "stop" });

      const paired = yield* service.pair({ sandboxId: SANDBOX_ID });
      assert.deepStrictEqual(paired, { httpBaseUrl: MACHINE_URL, pairingCredential: "PAIR-CODE" });
      assert.strictEqual((yield* service.current).machines[0]?.state, "running");
      const commands = callsTo(boat.calls, "POST", "/commands").map((call) =>
        String(call.body?.command ?? ""),
      );
      const lastLinks = commands.findLastIndex((command) =>
        command.includes("linkedEnvironmentsEnabled"),
      );
      const lastPairing = commands.findLastIndex((command) =>
        command.includes("auth pairing create"),
      );
      assert.isTrue(lastLinks !== -1 && lastLinks < lastPairing);
    }).pipe(Effect.provide(layerEnvironment)),
  );

  it.effect("installs this server's build before starting T3 Code on a new machine", () =>
    Effect.gen(function* () {
      const boat = makeFakeBoat({ pairing: PAIRING_OUTPUT });
      const service = yield* makeService(boat);
      yield* service.configure({ apiKey: "boat_test_key" });

      const { machine } = yield* service.spawn({});

      const commands = boat.calls.map((call) => String(call.body?.command ?? ""));
      const installAt = commands.findIndex((command) => command.includes("curl -fsSL"));
      const serveAt = boat.calls.findIndex((call) => call.body?.detached === true);
      assert.isAbove(installAt, -1);
      assert.isAbove(serveAt, installAt);
      const install = commands[installAt] ?? "";
      const archive = `t3-${HOST_VERSION}-linux-x64.tar.gz`;
      assert.include(
        install,
        `https://github.com/santiago-ramos-02/t3code/releases/download/v${HOST_VERSION}/t3-${HOST_VERSION}-linux-x64.tar.gz`,
      );
      assert.include(install, `.t3-runtime"/${HOST_VERSION}.partial`);
      assert.include(install, `tar -xzf`);
      assert.include(install, archive);
      // The serve command picks the installed build before the template's or the published one.
      const serve = String(boat.calls[serveAt]?.body?.command ?? "");
      assert.include(serve, '.t3-runtime"/current/t3');
      assert.strictEqual(machine.notice, null);
    }).pipe(Effect.provide(layerEnvironment)),
  );

  it.effect("downloads nothing when the machine already runs this server's build", () =>
    Effect.gen(function* () {
      const boat = makeFakeBoat({ pairing: PAIRING_OUTPUT });
      boat.control.runtimeCurrent = true;
      const service = yield* makeService(boat);
      yield* service.configure({ apiKey: "boat_test_key" });

      const { machine } = yield* service.spawn({});

      const commands = boat.calls.map((call) => String(call.body?.command ?? ""));
      assert.isFalse(commands.some((command) => command.includes("curl -fsSL")));
      assert.strictEqual(boat.calls.filter((call) => call.body?.detached === true).length, 1);
      assert.strictEqual(machine.notice, null);
    }).pipe(Effect.provide(layerEnvironment)),
  );

  it.effect("falls back to the template's T3 Code and says so when no build is published", () =>
    Effect.gen(function* () {
      const boat = makeFakeBoat({ pairing: PAIRING_OUTPUT });
      boat.control.releasePublished = false;
      const service = yield* makeService(boat);
      yield* service.configure({ apiKey: "boat_test_key" });

      const { machine } = yield* service.spawn({});

      assert.strictEqual(machine.state, "running");
      assert.include(machine.notice ?? "", HOST_VERSION);
      assert.include(machine.notice ?? "", "may not match this server");
      const serve = boat.calls.find((call) => call.body?.detached === true);
      assert.include(String(serve?.body?.command), "command -v t3");
      assert.include(String(serve?.body?.command), "npx -y t3@latest");
      assert.deepStrictEqual(
        (yield* service.current).machines.map((m) => m.notice),
        [machine.notice],
      );

      // A resume tries again, and clears the notice once the build installs.
      yield* service.machineAction({ sandboxId: SANDBOX_ID, action: "stop" });
      boat.control.releasePublished = true;
      const resumed = yield* service.machineAction({ sandboxId: SANDBOX_ID, action: "resume" });
      assert.strictEqual(resumed.machines[0]?.notice, null);
    }).pipe(Effect.provide(layerEnvironment)),
  );

  it.effect("never puts an unsafe version into a command", () =>
    Effect.gen(function* () {
      const boat = makeFakeBoat({ pairing: PAIRING_OUTPUT });
      const service = yield* makeService(boat, makeFakeCli().runner, "1.0.0'; rm -rf /; '");
      yield* service.configure({ apiKey: "boat_test_key" });

      const { machine } = yield* service.spawn({});

      const commands = boat.calls.map((call) => String(call.body?.command ?? ""));
      assert.isFalse(commands.some((command) => command.includes("rm -rf /")));
      assert.isFalse(commands.some((command) => command.includes("curl -fsSL")));
      assert.include(machine.notice ?? "", "may not match this server");
    }).pipe(Effect.provide(layerEnvironment)),
  );

  it.effect("stops a resumed machine again when T3 Code does not start on it", () =>
    Effect.gen(function* () {
      const boat = makeFakeBoat({ pairing: PAIRING_OUTPUT });
      const service = yield* makeService(boat);
      yield* service.configure({ apiKey: "boat_test_key" });
      yield* service.spawn({});
      yield* service.machineAction({ sandboxId: SANDBOX_ID, action: "stop" });
      boat.control.serverStarts = false;

      const error = yield* service
        .machineAction({ sandboxId: SANDBOX_ID, action: "resume" })
        .pipe(Effect.flip);
      assert.strictEqual(
        error.detail,
        "T3 Code did not start on the Boat machine within two minutes.",
      );
      assert.strictEqual(callsTo(boat.calls, "POST", "/stop").length, 2);
      assert.strictEqual((yield* service.current).machines[0]?.state, "stopped");
    }).pipe(Effect.provide(layerEnvironment)),
  );

  it.effect("signs in with the Boat CLI and revokes its key when removed", () =>
    Effect.gen(function* () {
      const boat = makeFakeBoat({ pairing: PAIRING_OUTPUT });
      const cli = makeFakeCli({ signedIn: true });
      const service = yield* makeService(boat, cli.runner);

      const detected = yield* service.streamChanges.pipe(
        Stream.filter((status) => status.cli !== null),
        Stream.runHead,
      );
      assert.deepStrictEqual(Option.getOrNull(detected)?.cli, {
        signedIn: true,
        account: "me@x.dev",
      });

      const connected = yield* service.configure({ useCliLogin: true });
      assert.strictEqual(connected.configured, true);
      const create = cli.calls.find((args) => args[0] === "api-key" && args[1] === "create");
      assert.deepStrictEqual(create, [
        "api-key",
        "create",
        "T3 Code",
        "--preset",
        "ci",
        "--ttl",
        "never",
        "--json",
      ]);
      yield* service.spawn({});
      const [created] = callsTo(boat.calls, "POST", "/sandboxes");
      assert.strictEqual(created?.headers.authorization, "Bearer boat_cli_key");
      yield* service.machineAction({ sandboxId: SANDBOX_ID, action: "delete" });

      const removed = yield* service.configure({ apiKey: null });
      assert.strictEqual(removed.configured, false);
      assert.deepStrictEqual(
        cli.calls.find((args) => args[1] === "revoke"),
        ["api-key", "revoke", "key_cli", "--json"],
      );
    }).pipe(Effect.provide(layerEnvironment)),
  );

  it.effect("keeps a pasted key and names the old CLI key when it cannot be revoked", () =>
    Effect.gen(function* () {
      const boat = makeFakeBoat({ pairing: PAIRING_OUTPUT });
      const cli = makeFakeCli({ signedIn: true, revokeFails: true });
      const service = yield* makeService(boat, cli.runner);
      yield* service.configure({ useCliLogin: true });

      const error = yield* service.configure({ apiKey: "boat_pasted_key" }).pipe(Effect.flip);
      assert.strictEqual(
        error.detail,
        "T3 Code could not revoke its previous Boat key. Revoke it with `boat api-key revoke key_cli` or in Boat's dashboard.",
      );
      assert.strictEqual((yield* service.current).configured, true);
      yield* service.spawn({});
      const [created] = callsTo(boat.calls, "POST", "/sandboxes");
      assert.strictEqual(created?.headers.authorization, "Bearer boat_pasted_key");
    }).pipe(Effect.provide(layerEnvironment)),
  );

  it.effect("revokes a CLI key it could not save", () =>
    Effect.gen(function* () {
      const cli = makeFakeCli({ signedIn: true });
      const secrets = yield* ServerSecretStore.ServerSecretStore;
      const service = yield* makeService(makeFakeBoat({}), cli.runner).pipe(
        Effect.provideService(ServerSecretStore.ServerSecretStore, {
          ...secrets,
          set: (name) =>
            Effect.fail(new ServerSecretStore.SecretStoreConcurrentReadError({ resource: name })),
        }),
      );
      const error = yield* service.configure({ useCliLogin: true }).pipe(Effect.flip);
      assert.strictEqual(error.detail, "T3 Code could not save the Boat API key.");
      assert.deepStrictEqual(
        cli.calls.find((args) => args[1] === "revoke"),
        ["api-key", "revoke", "key_cli", "--json"],
      );
      assert.strictEqual((yield* service.current).configured, false);
    }).pipe(Effect.provide(layerEnvironment)),
  );

  it.effect("asks to sign in to the Boat CLI before using it", () =>
    Effect.gen(function* () {
      const cli = makeFakeCli({ signedIn: false });
      const service = yield* makeService(makeFakeBoat({}), cli.runner);
      const error = yield* service.configure({ useCliLogin: true }).pipe(Effect.flip);
      assert.strictEqual(error.detail, "Sign in to the Boat CLI first: run `boat login`.");
      assert.isFalse(cli.calls.some((args) => args[1] === "create"));
      assert.strictEqual((yield* service.current).configured, false);
    }).pipe(Effect.provide(layerEnvironment)),
  );

  it.effect("keeps the API key while machines still need it", () =>
    Effect.gen(function* () {
      const service = yield* makeService(makeFakeBoat({ pairing: PAIRING_OUTPUT }));
      yield* service.configure({ apiKey: "boat_test_key" });
      yield* service.spawn({});
      const error = yield* service.configure({ apiKey: null }).pipe(Effect.flip);
      assert.strictEqual(error.detail, "Delete your Boat machines before removing the key.");
      assert.strictEqual((yield* service.current).configured, true);
    }).pipe(Effect.provide(layerEnvironment)),
  );

  it.effect("removing the API key marks Boat as not configured", () =>
    Effect.gen(function* () {
      const service = yield* makeService(makeFakeBoat({}));
      yield* service.configure({ apiKey: "boat_test_key" });
      const removed = yield* service.configure({ apiKey: null });
      assert.strictEqual(removed.configured, false);
    }).pipe(Effect.provide(layerEnvironment)),
  );
  it.effect("stops a machine after its idle minutes with no running turn", () =>
    Effect.gen(function* () {
      const boat = makeFakeBoat({ pairing: PAIRING_OUTPUT });
      const service = yield* makeService(boat);
      yield* service.configure({ apiKey: "boat_test_key" });
      yield* service.spawn({});

      // A running turn keeps it on, however long it takes, and renews Boat's own deadline.
      boat.control.report.activeTurns = 1;
      yield* service.checkMachines;
      yield* TestClock.adjust("30 minutes");
      yield* service.checkMachines;
      assert.strictEqual((yield* service.current).machines[0]?.state, "running");
      assert.deepStrictEqual(
        callsTo(boat.calls, "PATCH", `/sandboxes/${SANDBOX_ID}`).map((call) => call.body),
        [
          { ttlSeconds: BoatMachines.BOAT_MACHINE_TTL_SECONDS },
          { ttlSeconds: BoatMachines.BOAT_MACHINE_TTL_SECONDS },
        ],
      );

      boat.control.report.activeTurns = 0;
      yield* TestClock.adjust("4 minutes");
      yield* service.checkMachines;
      assert.strictEqual(callsTo(boat.calls, "POST", "/stop").length, 0);
      yield* TestClock.adjust("2 minutes");
      yield* service.checkMachines;

      const [machine] = (yield* service.current).machines;
      assert.strictEqual(machine?.state, "stopped");
      assert.strictEqual(callsTo(boat.calls, "POST", "/stop").length, 1);
      // The checkouts were read before the disk froze, for cleanup to trust later.
      assert.deepStrictEqual(machine?.report?.checkouts, boat.control.checkouts);
      assert.isNotNull(machine?.stoppedAt);
    }).pipe(Effect.provide(layerEnvironment)),
  );

  it.effect("deletes a machine whose threads were deleted when cleanup says so", () =>
    Effect.gen(function* () {
      const boat = makeFakeBoat({ pairing: PAIRING_OUTPUT });
      const service = yield* makeService(boat);
      yield* service.configure({ apiKey: "boat_test_key" });
      yield* service.spawn({});
      boat.control.report = { ...boat.control.report, threads: 0, deletedThreads: 1 };

      // Unpushed commits keep it whatever the rules say, since its disk goes with it.
      boat.control.checkouts.unpushed = true;
      yield* service.checkMachines;
      assert.strictEqual(
        (yield* service.current).machines[0]?.notice,
        "Kept by worktree cleanup: its threads were deleted, but it has commits that were not pushed.",
      );

      boat.control.checkouts.unpushed = false;
      yield* service.checkMachines;
      const status = yield* service.current;
      assert.deepStrictEqual(status.machines, []);
      assert.deepStrictEqual(
        status.deleted.map(({ sandboxId, httpBaseUrl, reason }) => ({
          sandboxId,
          httpBaseUrl,
          reason,
        })),
        [
          {
            sandboxId: SANDBOX_ID,
            httpBaseUrl: MACHINE_URL,
            reason: "Worktree cleanup deleted it because its threads were deleted.",
          },
        ],
      );
      assert.strictEqual(callsTo(boat.calls, "DELETE", `/sandboxes/${SANDBOX_ID}`).length, 1);
    }).pipe(
      Effect.provide(
        Layer.merge(
          layerEnvironment,
          Settings.layerTest({ storageCleanup: { worktreeOnDelete: true } }),
        ),
      ),
    ),
  );

  it.effect("keeps a machine whose threads were deleted while cleanup is off", () =>
    Effect.gen(function* () {
      const boat = makeFakeBoat({ pairing: PAIRING_OUTPUT });
      const service = yield* makeService(boat);
      yield* service.configure({ apiKey: "boat_test_key" });
      yield* service.spawn({});
      boat.control.report = { ...boat.control.report, threads: 0, deletedThreads: 1 };
      yield* service.checkMachines;
      assert.strictEqual((yield* service.current).machines[0]?.state, "running");
      assert.strictEqual(callsTo(boat.calls, "DELETE", `/sandboxes/${SANDBOX_ID}`).length, 0);
    }).pipe(Effect.provide(layerEnvironment)),
  );

  it.effect("saves a stopped machine's disk as a named snapshot before Boat deletes it", () =>
    Effect.gen(function* () {
      const boat = makeFakeBoat({ pairing: PAIRING_OUTPUT });
      const service = yield* makeService(boat);
      yield* service.configure({ apiKey: "boat_test_key" });
      yield* service.spawn({});
      yield* service.machineAction({ sandboxId: SANDBOX_ID, action: "stop" });

      yield* TestClock.adjust("12 days");
      yield* service.checkMachines;
      assert.strictEqual(callsTo(boat.calls, "POST", "/named-snapshots").length, 0);
      yield* TestClock.adjust("1 day");
      yield* service.checkMachines;

      assert.deepStrictEqual(callsTo(boat.calls, "POST", "/named-snapshots")[0]?.body, {
        sandboxId: SANDBOX_ID,
        name: "t3-boat-bx-test0001",
      });
      assert.strictEqual((yield* service.current).machines[0]?.snapshot, "t3-boat-bx-test0001");
    }).pipe(Effect.provide(layerEnvironment)),
  );

  it.effect("brings back a machine from its snapshot at the same address", () =>
    Effect.gen(function* () {
      const boat = makeFakeBoat({ pairing: PAIRING_OUTPUT });
      const service = yield* makeService(boat);
      yield* service.configure({ apiKey: "boat_test_key" });
      yield* service.spawn({});
      yield* service.machineAction({ sandboxId: SANDBOX_ID, action: "stop" });
      yield* TestClock.adjust("13 days");
      yield* service.checkMachines;
      yield* TestClock.adjust("2 days");
      boat.control.expired = true;

      const resumed = yield* service.machineAction({ sandboxId: SANDBOX_ID, action: "resume" });

      const [machine] = resumed.machines;
      assert.deepStrictEqual(
        { id: machine?.sandboxId, state: machine?.state, url: machine?.httpBaseUrl },
        { id: RESTORED_ID, state: "running", url: MACHINE_URL },
      );
      assert.strictEqual(machine?.snapshot, null);
      assert.strictEqual(
        callsTo(boat.calls, "POST", "/sandboxes").at(-1)?.body?.from,
        "t3-boat-bx-test0001",
      );
      assert.deepStrictEqual(callsTo(boat.calls, "PATCH", `/sandboxes/${RESTORED_ID}`)[0]?.body, {
        subdomain: "box-node-test",
      });
      assert.strictEqual(callsTo(boat.calls, "DELETE", `/sandboxes/${SANDBOX_ID}`).length, 1);
      assert.deepStrictEqual(boat.control.snapshots, []);
    }).pipe(Effect.provide(layerEnvironment)),
  );
});

const ProbeRpcs = RpcGroup.make(
  Rpc.make(WS_METHODS.serverProbe, {
    payload: Schema.Struct({}),
    success: Schema.Struct({}),
    error: EnvironmentAuthorizationError,
  }),
);
const ORCHESTRATION_SCOPES = [AuthOrchestrationReadScope, AuthOrchestrationOperateScope] as const;

const sessionCommands = (boat: FakeBoat) =>
  boat.calls
    .map((call) => String(call.body?.command ?? ""))
    .filter((command) => command.includes("auth session issue"));

/** A configured service with one running machine, as `delegate_task` finds it. */
const makeServiceWithMachine = (boat: FakeBoat) =>
  Effect.gen(function* () {
    const service = yield* makeService(boat);
    yield* service.configure({ apiKey: "boat_test_key" });
    yield* service.spawn({});
    return service;
  });

describe("BoatMachines.connect", () => {
  it.effect("fails for a machine this server does not have, before calling Boat", () =>
    Effect.gen(function* () {
      const boat = makeFakeBoat({ pairing: PAIRING_OUTPUT });
      const service = yield* makeService(boat);
      yield* service.configure({ apiKey: "boat_test_key" });

      const error = yield* Effect.scoped(
        service.connect({
          sandboxId: "bx_unknown",
          scopes: ORCHESTRATION_SCOPES,
          group: ProbeRpcs,
        }),
      ).pipe(Effect.flip);

      assert.strictEqual(error.detail, "That Boat machine is not one of this server's.");
      assert.strictEqual(boat.calls.length, 0);
    }).pipe(Effect.provide(layerEnvironment)),
  );

  it.effect("says a deleted machine was deleted", () =>
    Effect.gen(function* () {
      const boat = makeFakeBoat({ pairing: PAIRING_OUTPUT });
      const service = yield* makeServiceWithMachine(boat);
      yield* service.machineAction({ sandboxId: SANDBOX_ID, action: "delete" });
      const before = boat.calls.length;

      const error = yield* Effect.scoped(
        service.connect({ sandboxId: SANDBOX_ID, scopes: ORCHESTRATION_SCOPES, group: ProbeRpcs }),
      ).pipe(Effect.flip);

      assert.strictEqual(error.detail, "That Boat machine was deleted (It was deleted.).");
      assert.strictEqual(boat.calls.length, before);
    }).pipe(Effect.provide(layerEnvironment)),
  );

  it.effect("resumes a stopped machine and connects with only the scopes asked for", () =>
    Effect.gen(function* () {
      const boat = makeFakeBoat({ pairing: PAIRING_OUTPUT });
      const service = yield* makeServiceWithMachine(boat);
      yield* service.machineAction({ sandboxId: SANDBOX_ID, action: "stop" });

      yield* Effect.gen(function* () {
        const client = yield* service.connect({
          sandboxId: SANDBOX_ID,
          scopes: ORCHESTRATION_SCOPES,
          group: ProbeRpcs,
        });
        yield* client[WS_METHODS.serverProbe]({});
        // The connection lasts the scope, not the call.
        assert.isBelow(boat.machine.closedSockets, boat.machine.sockets.length);
      }).pipe(Effect.scoped);

      assert.strictEqual((yield* service.current).machines[0]?.state, "running");
      assert.strictEqual(callsTo(boat.calls, "POST", "/resume").length, 1);
      const issued = sessionCommands(boat).filter((command) => command.includes("orchestration"));
      assert.strictEqual(issued.length, 1);
      assert.include(issued[0], "--scope orchestration:read --scope orchestration:operate ");
      assert.notInclude(issued[0], "settings:write");
      // The machine's GitHub login went with the resume; the last ticket and socket are ours.
      assert.deepStrictEqual(boat.machine.tickets.at(-1), {
        path: "/api/auth/websocket-ticket",
        authorization: `Bearer ${MACHINE_ACCESS_TOKEN}`,
      });
      assert.deepStrictEqual(boat.machine.requests.at(-1), { tag: "server.probe", payload: {} });
      assert.strictEqual(boat.machine.closedSockets, boat.machine.sockets.length);
      // The token never reaches a command Boat records, or what this server saves.
      assert.notInclude(JSON.stringify(boat.calls), MACHINE_ACCESS_TOKEN);
      assert.notInclude(JSON.stringify(yield* service.current), MACHINE_ACCESS_TOKEN);
    }).pipe(Effect.provide(layerEnvironment)),
  );

  it.effect("leaves a machine that is already serving T3 Code alone", () =>
    Effect.gen(function* () {
      const boat = makeFakeBoat({ pairing: PAIRING_OUTPUT });
      const service = yield* makeServiceWithMachine(boat);
      boat.control.t3Up = true;
      const detachedBefore = boat.calls.filter((call) => call.body?.detached === true).length;

      yield* Effect.gen(function* () {
        const client = yield* service.connect({
          sandboxId: SANDBOX_ID,
          scopes: ORCHESTRATION_SCOPES,
          group: ProbeRpcs,
        });
        yield* client[WS_METHODS.serverProbe]({});
      }).pipe(Effect.scoped);

      assert.strictEqual(callsTo(boat.calls, "POST", "/resume").length, 0);
      assert.strictEqual(
        boat.calls.filter((call) => call.body?.detached === true).length,
        detachedBefore,
      );
      assert.deepStrictEqual(boat.machine.requests.at(-1), { tag: "server.probe", payload: {} });
    }).pipe(Effect.provide(layerEnvironment)),
  );

  it.effect("resumes a machine Boat stopped on its own", () =>
    Effect.gen(function* () {
      const boat = makeFakeBoat({ pairing: PAIRING_OUTPUT });
      const service = yield* makeServiceWithMachine(boat);
      // This server has not looked yet: it still lists the machine as running.
      boat.control.stopped.add(SANDBOX_ID);

      yield* Effect.scoped(
        service.connect({ sandboxId: SANDBOX_ID, scopes: ORCHESTRATION_SCOPES, group: ProbeRpcs }),
      );

      assert.strictEqual(callsTo(boat.calls, "POST", "/resume").length, 1);
      assert.strictEqual((yield* service.current).machines[0]?.state, "running");
    }).pipe(Effect.provide(layerEnvironment)),
  );

  it.effect("waits for a machine that is still starting", () =>
    Effect.gen(function* () {
      const pairingReached = yield* Deferred.make<void>();
      const pairingRelease = yield* Deferred.make<void>();
      const boat = makeFakeBoat({ pairing: PAIRING_OUTPUT, pairingReached, pairingRelease });
      const service = yield* makeService(boat);
      yield* service.configure({ apiKey: "boat_test_key" });
      const spawning = yield* service.spawn({}).pipe(Effect.forkChild);
      yield* Deferred.await(pairingReached);
      assert.strictEqual((yield* service.current).machines[0]?.state, "starting");

      const connecting = yield* Effect.scoped(
        service.connect({ sandboxId: SANDBOX_ID, scopes: ORCHESTRATION_SCOPES, group: ProbeRpcs }),
      ).pipe(Effect.forkChild);
      yield* Deferred.succeed(pairingRelease, undefined);
      yield* Fiber.join(spawning);
      yield* Fiber.join(connecting);

      assert.strictEqual((yield* service.current).machines[0]?.state, "running");
      assert.strictEqual(callsTo(boat.calls, "POST", "/resume").length, 0);
      assert.strictEqual(
        sessionCommands(boat).filter((command) => command.includes("orchestration")).length,
        1,
      );
    }).pipe(Effect.provide(layerEnvironment)),
  );

  it.effect("gives up on a machine that stays in starting", () =>
    Effect.gen(function* () {
      const pairingReached = yield* Deferred.make<void>();
      const pairingRelease = yield* Deferred.make<void>();
      const boat = makeFakeBoat({ pairing: PAIRING_OUTPUT, pairingReached, pairingRelease });
      const service = yield* makeService(boat);
      yield* service.configure({ apiKey: "boat_test_key" });
      yield* service.spawn({}).pipe(Effect.forkChild);
      yield* Deferred.await(pairingReached);

      // A start that outlasts its limit is stuck, and a caller no longer waits for it.
      yield* TestClock.adjust("16 minutes");
      const error = yield* Effect.scoped(
        service.connect({ sandboxId: SANDBOX_ID, scopes: ORCHESTRATION_SCOPES, group: ProbeRpcs }),
      ).pipe(Effect.flip);

      assert.include(error.detail, "still starting");
      assert.strictEqual((yield* service.current).machines[0]?.state, "starting");
    }).pipe(Effect.provide(layerEnvironment)),
  );
});

const REMOTE_URL = "https://github.com/acme/widgets.git";
const CHECKOUT = "/home/user/widgets";
const MACHINE_PROJECT_ID = "machine-project-1";
const NOW = "2026-10-27T00:00:00.000Z";

const machineProject = (id: string, remoteUrl: string, workspaceRoot: string) => ({
  id,
  title: "widgets",
  workspaceRoot,
  repositoryIdentity: {
    canonicalKey: "github.com/acme/widgets",
    locator: { source: "git-remote", remoteName: "origin", remoteUrl },
  },
  defaultModelSelection: null,
  scripts: [],
  createdAt: NOW,
  updatedAt: NOW,
});

const shellItems = (projects: ReadonlyArray<unknown>) => [
  {
    kind: "snapshot",
    snapshot: {
      schemaVersion: 1,
      snapshotSequence: 0,
      threads: [],
      archivedThreads: [],
      projects,
    },
  },
];

const cloneSnapshot = (projectId: string, phase: string, error: string | null = null) => ({
  projectId,
  remoteUrl: REMOTE_URL,
  destinationPath: CHECKOUT,
  repository: null,
  phase,
  stage: "checkout",
  percent: null,
  detail: null,
  error,
  startedAt: NOW,
  endedAt: phase === "running" ? null : NOW,
  sequence: 1,
});

const startedClone = (payload: unknown) => {
  const { projectId } = payload as { projectId: string };
  return {
    projectId,
    value: { projectId, cwd: CHECKOUT, remoteUrl: REMOTE_URL, repository: null },
  };
};

describe("BoatMachines.ensureProject", () => {
  it.effect("reuses the project the machine has for the repository", () =>
    Effect.gen(function* () {
      const boat = makeFakeBoat({ pairing: PAIRING_OUTPUT });
      const service = yield* makeServiceWithMachine(boat);
      boat.control.t3Up = true;
      boat.control.originBranches = ["feat/x"];
      // The same repository, spelled the way a user types it over SSH.
      boat.machine.reply = () => ({
        stream: shellItems([
          machineProject(MACHINE_PROJECT_ID, "git@github.com:Acme/widgets.git", CHECKOUT),
        ]),
      });
      const requestsBefore = boat.machine.requests.length;

      const project = yield* service.ensureProject({
        sandboxId: SANDBOX_ID,
        remoteUrl: REMOTE_URL,
        branch: "feat/x",
      });

      assert.deepStrictEqual(project, { projectId: MACHINE_PROJECT_ID, workspaceRoot: CHECKOUT });
      assert.deepStrictEqual(
        boat.machine.requests.slice(requestsBefore).map((request) => request.tag),
        ["orchestration.subscribeShell"],
      );
      // A token that can read projects and clone, and nothing that runs agents.
      const issued = sessionCommands(boat).at(-1) ?? "";
      assert.include(issued, "--scope orchestration:read --scope source-control:write ");
      assert.notInclude(issued, "orchestration:operate");
      // The branch is looked up on origin itself and fetched, so the checkout sees its latest commit.
      const sync = boat.calls
        .map((call) => String(call.body?.command ?? ""))
        .find((command) => command.includes("ls-remote"));
      assert.include(
        sync,
        `git -C '${CHECKOUT}' ls-remote --exit-code --heads origin 'refs/heads/feat/x'`,
      );
      assert.include(
        sync,
        "fetch --quiet origin +'refs/heads/feat/x':'refs/remotes/origin/feat/x'",
      );
    }).pipe(Effect.provide(layerEnvironment)),
  );

  it.effect("clones the repository into the machine's home and waits for the clone", () =>
    Effect.gen(function* () {
      const boat = makeFakeBoat({ pairing: PAIRING_OUTPUT });
      const service = yield* makeServiceWithMachine(boat);
      boat.control.t3Up = true;
      boat.control.originBranches = ["main"];
      let startedId = "";
      boat.machine.reply = (tag, payload) => {
        if (tag === "projectClone.start") {
          const started = startedClone(payload);
          startedId = started.projectId;
          return { value: started.value };
        }
        if (tag === "subscribeProjectClones") {
          return {
            stream: [[cloneSnapshot(startedId, "running")], [cloneSnapshot(startedId, "done")]],
          };
        }
        return { stream: shellItems([]) };
      };

      const project = yield* service.ensureProject({
        sandboxId: SANDBOX_ID,
        remoteUrl: REMOTE_URL,
        branch: "main",
      });

      const [start] = boat.machine.requests.filter(
        (request) => request.tag === "projectClone.start",
      );
      assert.isDefined(start);
      const { createdAt, ...startPayload } = start.payload as { createdAt: string };
      assert.deepStrictEqual(startPayload, {
        projectId: startedId,
        title: "widgets",
        remoteUrl: REMOTE_URL,
        destinationPath: "~/widgets",
      });
      assert.isString(createdAt);
      assert.deepStrictEqual(project, { projectId: startedId, workspaceRoot: CHECKOUT });
      assert.match(startedId, /^[0-9a-f-]{36}$/);
    }).pipe(Effect.provide(layerEnvironment)),
  );

  it.effect("reports why a clone failed", () =>
    Effect.gen(function* () {
      const boat = makeFakeBoat({ pairing: PAIRING_OUTPUT });
      const service = yield* makeServiceWithMachine(boat);
      boat.control.t3Up = true;
      let startedId = "";
      boat.machine.reply = (tag, payload) => {
        if (tag === "projectClone.start") {
          const started = startedClone(payload);
          startedId = started.projectId;
          return { value: started.value };
        }
        if (tag === "subscribeProjectClones") {
          return { stream: [[cloneSnapshot(startedId, "failed", "Repository not found.")]] };
        }
        return { stream: shellItems([]) };
      };

      const error = yield* service
        .ensureProject({ sandboxId: SANDBOX_ID, remoteUrl: REMOTE_URL, branch: "main" })
        .pipe(Effect.flip);

      assert.strictEqual(error.detail, "Repository not found.");
    }).pipe(Effect.provide(layerEnvironment)),
  );

  it.effect("tells the agent to push a branch origin does not have", () =>
    Effect.gen(function* () {
      const boat = makeFakeBoat({ pairing: PAIRING_OUTPUT });
      const service = yield* makeServiceWithMachine(boat);
      boat.control.t3Up = true;
      boat.control.originBranches = ["main"];
      boat.machine.reply = () => ({
        stream: shellItems([machineProject(MACHINE_PROJECT_ID, REMOTE_URL, CHECKOUT)]),
      });

      const error = yield* service
        .ensureProject({ sandboxId: SANDBOX_ID, remoteUrl: REMOTE_URL, branch: "feat/local-only" })
        .pipe(Effect.flip);

      assert.include(error.detail, 'The branch "feat/local-only" is not on origin');
      assert.include(error.detail, "git push -u origin feat/local-only");
    }).pipe(Effect.provide(layerEnvironment)),
  );

  it.effect("clones once when two tasks start together on the same machine", () =>
    Effect.gen(function* () {
      const boat = makeFakeBoat({ pairing: PAIRING_OUTPUT });
      const service = yield* makeServiceWithMachine(boat);
      boat.control.t3Up = true;
      boat.control.originBranches = ["main"];
      // As on the machine: the project only names its repository once the clone is done.
      const projects: unknown[] = [];
      let startedId = "";
      boat.machine.reply = (tag, payload) => {
        if (tag === "projectClone.start") {
          const started = startedClone(payload);
          startedId = started.projectId;
          return { value: started.value };
        }
        if (tag === "subscribeProjectClones") {
          projects.push(machineProject(startedId, REMOTE_URL, CHECKOUT));
          return { stream: [[cloneSnapshot(startedId, "done")]] };
        }
        return { stream: shellItems(projects) };
      };
      const input = { sandboxId: SANDBOX_ID, remoteUrl: REMOTE_URL, branch: "main" };

      const [first, second] = yield* Effect.all(
        [service.ensureProject(input), service.ensureProject(input)],
        { concurrency: 2 },
      );

      assert.strictEqual(
        boat.machine.requests.filter((request) => request.tag === "projectClone.start").length,
        1,
      );
      assert.deepStrictEqual(first, second);
      assert.strictEqual(first.projectId, startedId);
    }).pipe(Effect.provide(layerEnvironment)),
  );
});

describe("BoatMachines.acquire", () => {
  const input = { remoteUrl: REMOTE_URL, branch: "main", startId: "start-1" };

  /** A configured service with two running machines; the second one has opened the repository. */
  const makeFleet = (boat: FakeBoat) =>
    Effect.gen(function* () {
      boat.control.t3Up = true;
      boat.control.originBranches = ["main"];
      boat.machine.reply = () => ({
        stream: shellItems([machineProject(MACHINE_PROJECT_ID, REMOTE_URL, CHECKOUT)]),
      });
      const service = yield* makeServiceWithMachine(boat);
      boat.control.nextSandboxId = OTHER_ID;
      yield* service.spawn({});
      yield* service.ensureProject({ sandboxId: OTHER_ID, remoteUrl: REMOTE_URL, branch: "main" });
      return service;
    });

  const sandboxCreations = (boat: FakeBoat) => callsTo(boat.calls, "POST", "/sandboxes").length;

  it.effect("reuses a running machine that has the checkout, even when another has more room", () =>
    Effect.gen(function* () {
      const boat = makeFakeBoat({ pairing: PAIRING_OUTPUT });
      const service = yield* makeFleet(boat);
      boat.control.usage[OTHER_ID] = BUSIER_USAGE;
      const created = sandboxCreations(boat);

      const result = yield* service.acquire(input);

      assert.strictEqual(result.machine.sandboxId, OTHER_ID);
      assert.deepStrictEqual(
        {
          httpBaseUrl: result.httpBaseUrl,
          pairingCredential: result.pairingCredential,
          projectId: result.projectId,
          workspaceRoot: result.workspaceRoot,
        },
        {
          httpBaseUrl: OTHER_URL,
          pairingCredential: "PAIR-CODE",
          projectId: MACHINE_PROJECT_ID,
          workspaceRoot: CHECKOUT,
        },
      );
      assert.strictEqual(sandboxCreations(boat), created);
    }).pipe(Effect.provide(layerEnvironment)),
  );

  it.effect("resumes a stopped machine that has the checkout before using one without it", () =>
    Effect.gen(function* () {
      const boat = makeFakeBoat({ pairing: PAIRING_OUTPUT });
      const service = yield* makeFleet(boat);
      yield* service.machineAction({ sandboxId: OTHER_ID, action: "stop" });
      const created = sandboxCreations(boat);

      const result = yield* service.acquire(input);

      assert.strictEqual(result.machine.sandboxId, OTHER_ID);
      assert.strictEqual(callsTo(boat.calls, "POST", `${OTHER_ID}/resume`).length, 1);
      assert.strictEqual(sandboxCreations(boat), created);
      assert.deepStrictEqual(
        (yield* service.current).machines.map((machine) => machine.state),
        ["running", "running"],
      );
    }).pipe(Effect.provide(layerEnvironment)),
  );

  it.effect("starts a new machine when every running machine is at half its capacity", () =>
    Effect.gen(function* () {
      const boat = makeFakeBoat({ pairing: PAIRING_OUTPUT });
      const service = yield* makeFleet(boat);
      boat.control.usage[SANDBOX_ID] = HALF_USAGE;
      boat.control.usage[OTHER_ID] = HALF_USAGE;
      boat.control.nextSandboxId = "bx_test0005";
      const created = sandboxCreations(boat);

      const result = yield* service.acquire(input);

      assert.strictEqual(result.machine.sandboxId, "bx_test0005");
      assert.strictEqual(sandboxCreations(boat), created + 1);
      assert.strictEqual((yield* service.current).machines.length, 3);
    }).pipe(Effect.provide(layerEnvironment)),
  );

  it.effect("shows cloning under the request's id while it works, then clears it", () =>
    Effect.gen(function* () {
      const boat = makeFakeBoat({ pairing: PAIRING_OUTPUT });
      const service = yield* makeFleet(boat);
      const seen: Array<{
        readonly startId: string | null;
        readonly steps: ReadonlyArray<string>;
      }> = [];
      const watching = yield* Deferred.make<void>();
      const fiber = yield* service.streamChanges.pipe(
        Stream.runForEach((status) =>
          Effect.gen(function* () {
            yield* Deferred.succeed(watching, undefined);
            const machine = status.machines.find((m) => m.sandboxId === OTHER_ID);
            const last = seen.at(-1);
            if (
              machine &&
              (machine.startId !== last?.startId || machine.startSteps.length !== last.steps.length)
            ) {
              seen.push({ startId: machine.startId, steps: machine.startSteps });
            }
          }),
        ),
        Effect.forkChild,
      );
      yield* Deferred.await(watching);

      yield* service.acquire(input);
      yield* Fiber.interrupt(fiber);

      assert.deepStrictEqual(seen, [
        { startId: null, steps: [] },
        { startId: "start-1", steps: [] },
        { startId: "start-1", steps: ["cloning"] },
        { startId: null, steps: [] },
      ]);
    }).pipe(Effect.provide(layerEnvironment)),
  );

  it.effect("keeps a reused machine running when it cannot open the project", () =>
    Effect.gen(function* () {
      const boat = makeFakeBoat({ pairing: PAIRING_OUTPUT });
      const service = yield* makeFleet(boat);
      boat.control.originBranches = [];

      const error = yield* service.acquire(input).pipe(Effect.flip);

      assert.include(error.detail, 'The branch "main" is not on origin');
      const machine = (yield* service.current).machines.find((m) => m.sandboxId === OTHER_ID);
      assert.deepStrictEqual(
        [machine?.state, machine?.startId, machine?.startSteps],
        ["running", null, []],
      );
    }).pipe(Effect.provide(layerEnvironment)),
  );
});

describe("BoatMachines machine report", () => {
  it.effect("lists the providers that are enabled, ready and signed in on the machine", () =>
    Effect.gen(function* () {
      const boat = makeFakeBoat({ pairing: PAIRING_OUTPUT });
      const service = yield* makeServiceWithMachine(boat);
      const provider = (
        driver: string,
        state: { enabled?: boolean; status?: string; auth?: string } = {},
      ) => ({
        driver,
        enabled: state.enabled ?? true,
        status: state.status ?? "ready",
        auth: { status: state.auth ?? "authenticated" },
      });
      boat.machine.reply = (tag) =>
        tag === WS_METHODS.serverGetConfig
          ? {
              value: {
                providers: [
                  provider("claudeAgent"),
                  provider("claudeAgent"),
                  provider("codex", { auth: "unauthenticated" }),
                  provider("opencode", { enabled: false }),
                  provider("cursor", { status: "error" }),
                ],
              },
            }
          : { value: {} };

      yield* service.checkMachines;

      assert.deepStrictEqual((yield* service.current).machines[0]?.report?.providers, [
        ProviderDriverKind.make("claudeAgent"),
      ]);
    }).pipe(Effect.provide(layerEnvironment)),
  );
});
