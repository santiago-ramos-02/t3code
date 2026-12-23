/**
 * Gentle Desktop RPC on one Pi process (gentle-shell's docs/desktop-rpc.md): requests are
 * `/gentle:desktop <json>` prompts, answers and events return on the `gentle-desktop-rpc` widget.
 *
 * @module provider-pi/server/desktopRpc
 */
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { GentleDesktopCapabilities, GentleDesktopError } from "@t3tools/contracts/gentleDesktop";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { piRecordField, piRecordNumber, piRecordString, type PiRpcRecord } from "./rpc.ts";

const PI_DESKTOP_COMMAND = "gentle:desktop";
export const PI_DESKTOP_WIDGET_KEY = "gentle-desktop-rpc";

const PI_DESKTOP_SCHEMA = "gentle-shell.desktop-rpc/v1";
const MAX_REQUEST_BYTES = 64 * 1024;
const DEFAULT_CALL_TIMEOUT_MS = 30_000;
const COMMAND_LOOKUP_TIMEOUT_MS = 5_000;

const decodeFrame = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const decodeCapabilities = Schema.decodeUnknownOption(GentleDesktopCapabilities);
const encodeRequest = Schema.encodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

/** An event Gentle pushed; `seq` restarts at 1 when its session starts over. */
export interface PiDesktopEvent {
  readonly event: string;
  readonly seq: number;
  readonly data: unknown;
}

type Reply =
  | { readonly ok: true; readonly data: unknown }
  | { readonly ok: false; readonly error: GentleDesktopError };

const unavailable = (message: string) => new GentleDesktopError({ code: "unavailable", message });

export interface PiDesktopSession {
  /**
   * Runs one method and answers with its `data`, undecoded. Fails with Gentle's own error, or
   * `unavailable` when this Gentle lacks the method, and `timeout` when no answer comes.
   */
  readonly call: (
    method: string,
    params: Record<string, unknown>,
    timeoutMs?: number,
  ) => Effect.Effect<unknown, GentleDesktopError>;
  readonly events: PubSub.PubSub<PiDesktopEvent>;
  /** Takes the desktop channel's widget updates; false for every other UI request. */
  readonly handleUiRequest: (event: PiRpcRecord) => Effect.Effect<boolean>;
  /** Ends the session: calls in flight fail as unavailable. */
  readonly close: Effect.Effect<void>;
}

export interface PiDesktopSessionOptions<
  E extends { readonly _tag: string; readonly message: string },
> {
  /** Sends one Pi RPC command and answers with its response data. */
  readonly request: (record: PiRpcRecord, timeoutMs?: number) => Effect.Effect<unknown, E>;
}

export const makePiDesktopSession = Effect.fn("PiDesktop.make")(function* <
  E extends { readonly _tag: string; readonly message: string },
>(options: PiDesktopSessionOptions<E>) {
  const events = yield* PubSub.unbounded<PiDesktopEvent>();
  const pending = new Map<string, Deferred.Deferred<Reply>>();
  let nextRequestId = 0;
  let closed = false;
  let commandKnown = false;
  let methods: ReadonlySet<string> | undefined;

  const reply = (requestId: string, outcome: Reply) => {
    const waiting = pending.get(requestId);
    if (waiting === undefined) return Effect.void;
    pending.delete(requestId);
    return Deferred.succeed(waiting, outcome).pipe(Effect.asVoid);
  };

  // A prompt Pi does not take as a command goes to the model as a message, so confirm it first.
  const ensureCommand = Effect.fn("PiDesktop.ensureCommand")(function* () {
    if (commandKnown) return;
    const data = yield* options.request({ type: "get_commands" }, COMMAND_LOOKUP_TIMEOUT_MS).pipe(
      Effect.mapError((error) =>
        error._tag === "PiRpcTimeoutError"
          ? new GentleDesktopError({
              code: "timeout",
              message: "Pi did not list its commands in time.",
            })
          : unavailable(error.message),
      ),
    );
    const commands = piRecordField(data, "commands");
    commandKnown =
      Array.isArray(commands) &&
      commands.some((command) => {
        const name = piRecordString(command, "name")?.replace(/^\//, "");
        return name === PI_DESKTOP_COMMAND;
      });
    if (!commandKnown) {
      return yield* unavailable("This Pi session has no Gentle desktop channel.");
    }
  });

  const dispatch = Effect.fn("PiDesktop.dispatch")(function* (
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number,
  ) {
    if (closed) return yield* unavailable("The Gentle session has closed.");
    yield* ensureCommand();
    const requestId = `t3-desktop-${nextRequestId++}`;
    const body = encodeRequest({ schema: PI_DESKTOP_SCHEMA, requestId, method, params });
    if (
      Option.isNone(body) ||
      new TextEncoder().encode(body.value).byteLength > MAX_REQUEST_BYTES
    ) {
      return yield* new GentleDesktopError({
        code: "invalid_request",
        message: "The request is not one Gentle accepts.",
      });
    }
    const answer = yield* Deferred.make<Reply>();
    pending.set(requestId, answer);
    const outcome = yield* Effect.gen(function* () {
      const acknowledgement = yield* options
        .request({ type: "prompt", message: `/${PI_DESKTOP_COMMAND} ${body.value}` }, timeoutMs)
        .pipe(
          Effect.mapError((error) =>
            error._tag === "PiRpcTimeoutError"
              ? new GentleDesktopError({
                  code: "timeout",
                  message: "Pi did not accept the Gentle request in time.",
                })
              : unavailable(error.message),
          ),
        );
      // Pi before 0.99 acknowledges a handled extension command without a disposition.
      const disposition = piRecordString(acknowledgement, "disposition");
      if (disposition !== undefined && disposition !== "handled") {
        return yield* unavailable("This Pi session did not run the Gentle desktop command.");
      }
      return yield* Deferred.await(answer);
    }).pipe(
      Effect.timeoutOrElse({
        duration: Duration.millis(timeoutMs),
        orElse: () =>
          Effect.fail(
            new GentleDesktopError({
              code: "timeout",
              message: `Gentle did not answer ${method} in time.`,
            }),
          ),
      }),
      Effect.ensuring(Effect.sync(() => pending.delete(requestId))),
    );
    return outcome.ok ? outcome.data : yield* outcome.error;
  });

  const loadCapabilities = Effect.fn("PiDesktop.loadCapabilities")(function* (timeoutMs: number) {
    const data = yield* dispatch("capabilities", {}, timeoutMs);
    const capabilities = decodeCapabilities(data);
    if (Option.isNone(capabilities)) {
      return yield* new GentleDesktopError({
        code: "invalid_response",
        message: "Gentle's capabilities were not in the documented shape.",
      });
    }
    methods = new Set(capabilities.value.methods);
    return data;
  });

  const call = Effect.fn("PiDesktop.call")(function* (
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number = DEFAULT_CALL_TIMEOUT_MS,
  ) {
    if (method === "capabilities") return yield* loadCapabilities(timeoutMs);
    if (methods === undefined) yield* loadCapabilities(timeoutMs);
    if (methods?.has(method) !== true) {
      return yield* unavailable(`This Gentle Shell does not support ${method}.`);
    }
    return yield* dispatch(method, params, timeoutMs);
  });

  const handleLine = Effect.fnUntraced(function* (line: string) {
    const frame = Option.getOrUndefined(decodeFrame(line));
    switch (piRecordString(frame, "kind")) {
      case "response": {
        const requestId = piRecordString(frame, "requestId");
        if (requestId === undefined) return;
        yield* piRecordField(frame, "ok") === true
          ? reply(requestId, { ok: true, data: piRecordField(frame, "data") })
          : reply(requestId, {
              ok: false,
              error: new GentleDesktopError({
                code: piRecordString(piRecordField(frame, "error"), "code") ?? "internal_error",
                message:
                  piRecordString(piRecordField(frame, "error"), "message") ??
                  "Gentle could not run the request.",
              }),
            });
        return;
      }
      case "event": {
        const event = piRecordString(frame, "event");
        const seq = piRecordNumber(frame, "seq");
        if (event === undefined || seq === undefined) return;
        yield* PubSub.publish(events, { event, seq, data: piRecordField(frame, "data") });
        return;
      }
      default:
        return;
    }
  });

  const handleUiRequest = Effect.fnUntraced(function* (event: PiRpcRecord) {
    if (event["method"] !== "setWidget" || event["widgetKey"] !== PI_DESKTOP_WIDGET_KEY) {
      return false;
    }
    const lines = piRecordField(event, "widgetLines");
    if (Array.isArray(lines)) {
      for (const line of lines) {
        if (typeof line === "string") yield* handleLine(line);
      }
    }
    return true;
  });

  const close = Effect.suspend(() => {
    closed = true;
    const error = unavailable("The Gentle session has closed.");
    return Effect.forEach(
      Array.from(pending.keys()),
      (requestId) => reply(requestId, { ok: false, error }),
      {
        discard: true,
      },
    );
  });

  return { call, events, handleUiRequest, close } satisfies PiDesktopSession;
});

export interface PiDesktopSessions {
  /** Makes `session` the thread's live Gentle session until the scope closes. */
  readonly register: (
    threadId: ThreadId,
    session: PiDesktopSession,
  ) => Effect.Effect<void, never, Scope.Scope>;
  readonly get: (threadId: ThreadId) => Effect.Effect<Option.Option<PiDesktopSession>>;
  /** The thread's live session now, then whenever it starts, is replaced, or ends. */
  readonly watch: (threadId: ThreadId) => Stream.Stream<Option.Option<PiDesktopSession>>;
}

const makePiDesktopSessions = Effect.gen(function* () {
  const sessions = yield* SubscriptionRef.make<ReadonlyMap<ThreadId, PiDesktopSession>>(new Map());
  return {
    register: (threadId, session) =>
      Effect.acquireRelease(
        SubscriptionRef.update(sessions, (current) => new Map(current).set(threadId, session)),
        () =>
          SubscriptionRef.update(sessions, (current) => {
            // A restart opens its session before the old one closes.
            if (current.get(threadId) !== session) return current;
            const next = new Map(current);
            next.delete(threadId);
            return next;
          }),
      ),
    get: (threadId) =>
      SubscriptionRef.get(sessions).pipe(
        Effect.map((current) => Option.fromUndefinedOr(current.get(threadId))),
      ),
    watch: (threadId) =>
      SubscriptionRef.changes(sessions).pipe(
        Stream.map((current) => Option.fromUndefinedOr(current.get(threadId))),
        Stream.changesWith((a, b) => Option.getOrUndefined(a) === Option.getOrUndefined(b)),
      ),
  } satisfies PiDesktopSessions;
});

/** Where Pi sessions with Gentle AI on publish their desktop channel for the server to reach. */
export class PiDesktopSessionRegistry extends Context.Reference<PiDesktopSessions>(
  "@t3tools/provider-pi/server/desktopRpc/PiDesktopSessionRegistry",
  // The default is created once and shared, like the other fork hooks the adapter reads.
  { defaultValue: () => Effect.runSync(makePiDesktopSessions) },
) {}
