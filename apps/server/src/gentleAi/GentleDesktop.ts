/**
 * GentleDesktop — the Gentle desktop RPC (gentle-shell's control channel) on a Pi thread's live
 * Gentle session. Calls go to the thread's own Pi process, and each thread's last known session
 * state is read once, then kept current from the events Gentle pushes.
 *
 * @module gentleAi/GentleDesktop
 */
import {
  GENTLE_DESKTOP_UNAVAILABLE_STATE,
  GentleDesktopCapabilities,
  GentleDesktopError,
  GentleDesktopEvent,
  GentleDesktopResult,
  type GentleDesktopCall,
  type GentleDesktopSessionState,
  type ThreadId,
} from "@t3tools/contracts";
import {
  PiDesktopSessionRegistry,
  type PiDesktopEvent,
  type PiDesktopSession,
} from "@t3tools/provider-pi/server/gentleHooks";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as RcMap from "effect/RcMap";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

const decodeResult = Schema.decodeUnknownEffect(GentleDesktopResult);
const decodeCapabilities = Schema.decodeUnknownEffect(GentleDesktopCapabilities);
const decodeEvent = Schema.decodeUnknownOption(GentleDesktopEvent);

/** What a thread's state starts from, in the order Gentle is asked, when it lists the method. */
const SEEDED_READS = [
  "get_permission_mode",
  "get_profile_binding",
  "get_review_mode",
  "get_design_canvas",
  "list_subagents",
  "list_jobs",
] as const;

/** How long a thread's state is kept after its last subscriber leaves. */
const STATE_IDLE_TIME_TO_LIVE = Duration.seconds(30);

const paramsOf = (call: GentleDesktopCall): Record<string, unknown> =>
  ("params" in call ? call.params : undefined) ?? {};

const decode = (method: GentleDesktopCall["method"], data: unknown) =>
  decodeResult({ method, data }).pipe(
    Effect.mapError(
      (cause) =>
        new GentleDesktopError({
          code: "invalid_response",
          message: `Gentle answered ${method} in an unexpected shape.`,
          cause,
        }),
    ),
  );

/** The state a read answers. The canvas URL is a capability, so it is read on demand, never kept. */
const stateFromRead = (result: GentleDesktopResult): Partial<GentleDesktopSessionState> => {
  switch (result.method) {
    case "get_permission_mode":
      return { permissionMode: result.data };
    case "get_profile_binding":
      return { profileBinding: result.data };
    case "get_review_mode":
      return { reviewMode: result.data };
    case "get_design_canvas":
      return {
        designCanvas: {
          running: result.data.running,
          slug: result.data.slug,
          connectedClients: result.data.connectedClients,
          designs: result.data.designs,
        },
      };
    case "list_subagents":
      return { agents: result.data.agents };
    case "list_jobs":
      return { jobs: result.data.jobs };
    default:
      return {};
  }
};

const applyEvent = (
  state: GentleDesktopSessionState,
  event: GentleDesktopEvent,
): GentleDesktopSessionState => {
  switch (event.event) {
    case "agents_update":
      return { ...state, agents: event.data.agents };
    case "jobs_update":
      return { ...state, jobs: event.data.jobs };
    case "permission_mode_changed":
      return { ...state, permissionMode: event.data };
    case "profile_binding_changed":
      return { ...state, profileBinding: event.data };
    case "profile_applied":
      return { ...state, profileApplied: event.data };
    case "review_mode_changed":
      return { ...state, reviewMode: event.data.mode };
    case "design_canvas":
      return {
        ...state,
        designCanvas: {
          running: event.data.running,
          slug: event.data.slug,
          connectedClients: event.data.connectedClients,
          designs: state.designCanvas?.designs ?? [],
        },
      };
  }
};

export class GentleDesktop extends Context.Service<
  GentleDesktop,
  {
    /** Runs one Gentle desktop RPC method on the thread's live Pi Gentle session. */
    readonly call: (
      threadId: ThreadId,
      call: GentleDesktopCall,
    ) => Effect.Effect<GentleDesktopResult, GentleDesktopError>;
    /** The thread's Gentle session state now, then every change; unavailable without a session. */
    readonly subscribe: (threadId: ThreadId) => Stream.Stream<GentleDesktopSessionState>;
  }
>()("t3/gentleAi/GentleDesktop") {}

const make = Effect.gen(function* () {
  const sessions = yield* PiDesktopSessionRegistry;

  const readCall = (session: PiDesktopSession, method: GentleDesktopCall["method"]) =>
    session.call(method, {}).pipe(Effect.flatMap((data) => decode(method, data)));

  // Reads what the session shows now. A later read never replaces a value an event already
  // pushed, unless `overwrite` says the events were missed.
  const seed = Effect.fn("GentleDesktop.seed")(function* (
    state: SubscriptionRef.SubscriptionRef<GentleDesktopSessionState>,
    session: PiDesktopSession,
    overwrite: boolean,
  ) {
    const capabilities = yield* session
      .call("capabilities", {})
      .pipe(
        Effect.flatMap(decodeCapabilities),
        Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 4 }),
        Effect.option,
      );
    if (Option.isNone(capabilities)) {
      return yield* SubscriptionRef.set(state, GENTLE_DESKTOP_UNAVAILABLE_STATE);
    }
    const advertised = capabilities.value;
    yield* SubscriptionRef.update(state, (current) => ({
      ...current,
      available: true,
      capabilities: advertised,
    }));
    yield* Effect.forEach(
      SEEDED_READS.filter((method) => advertised.methods.includes(method)),
      (method) =>
        readCall(session, method).pipe(
          Effect.flatMap((result) =>
            SubscriptionRef.update(state, (current) =>
              overwrite
                ? { ...current, ...stateFromRead(result) }
                : { ...stateFromRead(result), ...current },
            ),
          ),
          Effect.catch((error) =>
            Effect.logDebug("Gentle desktop read failed.", { method, code: error.code }),
          ),
        ),
      { discard: true },
    );
  });

  // The event names the canvas but not its designs.
  const refreshDesigns = (
    state: SubscriptionRef.SubscriptionRef<GentleDesktopSessionState>,
    session: PiDesktopSession,
  ) =>
    readCall(session, "get_design_canvas").pipe(
      Effect.flatMap((result) =>
        SubscriptionRef.update(state, (current) => ({ ...current, ...stateFromRead(result) })),
      ),
      Effect.ignore,
    );

  // Gentle also pushes events while it reads, and `seq` restarts when its session does.
  const follow = Effect.fn("GentleDesktop.follow")(function* (
    state: SubscriptionRef.SubscriptionRef<GentleDesktopSessionState>,
    session: PiDesktopSession,
  ) {
    const subscription = yield* PubSub.subscribe(session.events);
    yield* SubscriptionRef.set(state, GENTLE_DESKTOP_UNAVAILABLE_STATE);
    yield* Effect.forkScoped(seed(state, session, false));
    let lastSeq: number | undefined;
    const onEvent = Effect.fnUntraced(function* (pushed: PiDesktopEvent) {
      const missed = lastSeq !== undefined && pushed.seq !== lastSeq + 1;
      lastSeq = pushed.seq;
      if (missed) yield* Effect.forkScoped(seed(state, session, true));
      const event = decodeEvent({ event: pushed.event, data: pushed.data });
      if (Option.isNone(event)) return;
      yield* SubscriptionRef.update(state, (current) => applyEvent(current, event.value));
      if (event.value.event === "design_canvas") {
        yield* Effect.forkScoped(refreshDesigns(state, session));
      }
    });
    yield* Stream.fromSubscription(subscription).pipe(Stream.runForEach(onEvent));
  });

  // One thread's state, alive while someone subscribes, following whichever session it has.
  const trackThread = Effect.fn("GentleDesktop.trackThread")(function* (threadId: ThreadId) {
    const state = yield* SubscriptionRef.make(GENTLE_DESKTOP_UNAVAILABLE_STATE);
    yield* sessions.watch(threadId).pipe(
      Stream.switchMap((session) =>
        Option.isNone(session)
          ? Stream.fromEffect(SubscriptionRef.set(state, GENTLE_DESKTOP_UNAVAILABLE_STATE))
          : Stream.fromEffect(Effect.scoped(follow(state, session.value))),
      ),
      Stream.runDrain,
      Effect.forkScoped,
    );
    return state;
  });
  const threads = yield* RcMap.make({
    lookup: trackThread,
    idleTimeToLive: STATE_IDLE_TIME_TO_LIVE,
  });

  const call = Effect.fn("GentleDesktop.call")(function* (
    threadId: ThreadId,
    request: GentleDesktopCall,
  ) {
    yield* Effect.annotateCurrentSpan({ threadId, method: request.method });
    const session = Option.getOrUndefined(yield* sessions.get(threadId));
    if (session === undefined) {
      return yield* new GentleDesktopError({
        code: "unavailable",
        message: "This thread has no live Gentle session.",
      });
    }
    return yield* session
      .call(request.method, paramsOf(request))
      .pipe(Effect.flatMap((data) => decode(request.method, data)));
  });

  return GentleDesktop.of({
    call,
    subscribe: (threadId) =>
      Stream.unwrap(
        RcMap.get(threads, threadId).pipe(Effect.map((state) => SubscriptionRef.changes(state))),
      ),
  });
});

export const layer = Layer.effect(GentleDesktop, make);
