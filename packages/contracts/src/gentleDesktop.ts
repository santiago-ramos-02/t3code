import * as Schema from "effect/Schema";

import { NonNegativeInt, ThreadId } from "./baseSchemas.ts";
import type { RuntimeMode } from "./providerPolicy.ts";

/**
 * Gentle Desktop RPC (`gentle-shell.desktop-rpc/v1`): the control channel gentle-shell exposes to
 * a desktop host over Pi's RPC mode. T3 Code is that host for Pi threads with Gentle AI on. Names
 * and shapes follow gentle-shell's docs/desktop-rpc.md; only the methods and events T3 Code uses
 * are typed here, and fields Gentle may add are ignored on decode.
 */

export const GentleDesktopId = Schema.String.check(Schema.isNonEmpty());

/** What the session's gentle-shell implements; features hide when their method is missing. */
export const GentleDesktopCapabilities = Schema.Struct({
  methods: Schema.Array(Schema.String),
  events: Schema.Array(Schema.String),
});
export type GentleDesktopCapabilities = typeof GentleDesktopCapabilities.Type;

export const GentleDesktopConfirmation = Schema.Struct({
  title: Schema.String,
  message: Schema.String,
  token: Schema.String,
});
export type GentleDesktopConfirmation = typeof GentleDesktopConfirmation.Type;

const ConfirmationToken = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128));

export const GentleDesktopSubagentStatus = Schema.Literals([
  "queued",
  "running",
  "waiting",
  "completed",
  "failed",
  "cancelled",
  "timed_out",
]);
export type GentleDesktopSubagentStatus = typeof GentleDesktopSubagentStatus.Type;

export const GentleDesktopSubagent = Schema.Struct({
  id: GentleDesktopId,
  agent: Schema.String,
  status: GentleDesktopSubagentStatus,
  model: Schema.optionalKey(Schema.String),
  modelSource: Schema.optionalKey(Schema.String),
  fallbackFrom: Schema.optionalKey(Schema.String),
  thinking: Schema.optionalKey(Schema.String),
  lastStep: Schema.String,
  turns: Schema.optionalKey(Schema.Number),
  toolCalls: Schema.optionalKey(Schema.Number),
  activeTool: Schema.optionalKey(Schema.String),
  usage: Schema.optionalKey(
    Schema.Struct({
      total: Schema.Number,
      cost: Schema.Number,
      input: Schema.optionalKey(Schema.Number),
      output: Schema.optionalKey(Schema.Number),
      cache: Schema.optionalKey(Schema.Number),
      reasoning: Schema.optionalKey(Schema.Number),
    }),
  ),
});
export type GentleDesktopSubagent = typeof GentleDesktopSubagent.Type;

export const GentleDesktopSubagentThreadItem = Schema.Union([
  Schema.Struct({
    kind: Schema.Literals(["text", "thinking", "note"]),
    text: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("tool"),
    name: Schema.String,
    args: Schema.optionalKey(Schema.String),
    running: Schema.Boolean,
    isError: Schema.Boolean,
    output: Schema.optionalKey(Schema.String),
  }),
]);
export type GentleDesktopSubagentThreadItem = typeof GentleDesktopSubagentThreadItem.Type;

/** A subagent's recent thread. With the same `version` as `sinceVersion`, nothing changed. */
export const GentleDesktopSubagentThread = Schema.Struct({
  id: GentleDesktopId,
  version: NonNegativeInt,
  items: Schema.Array(GentleDesktopSubagentThreadItem),
  dropped: Schema.Number,
  truncated: Schema.Boolean,
});
export type GentleDesktopSubagentThread = typeof GentleDesktopSubagentThread.Type;

export const GentleDesktopJobStatus = Schema.Literals(["running", "exited", "stopped", "failed"]);
export type GentleDesktopJobStatus = typeof GentleDesktopJobStatus.Type;

export const GentleDesktopJob = Schema.Struct({
  id: GentleDesktopId,
  label: Schema.String,
  status: GentleDesktopJobStatus,
  startedAt: Schema.Number,
  endedAt: Schema.optionalKey(Schema.Number),
  exitCode: Schema.optionalKey(Schema.NullOr(Schema.Number)),
});
export type GentleDesktopJob = typeof GentleDesktopJob.Type;

/** The job's last 20 output lines as plain text, ANSI removed. */
export const GentleDesktopJobOutput = Schema.Struct({
  job: GentleDesktopJob,
  output: Schema.String,
  truncated: Schema.Boolean,
});
export type GentleDesktopJobOutput = typeof GentleDesktopJobOutput.Type;

export const GentleDesktopBackgroundSubagentsPolicy = Schema.Literals(["on", "off"]);

export const GentleDesktopBackgroundSubagentsState = Schema.Struct({
  effective: GentleDesktopBackgroundSubagentsPolicy,
  source: Schema.Literals(["project", "global", "environment", "default"]),
  malformed: Schema.Boolean,
  projectFile: Schema.Literals(["present", "absent"]),
  globalFile: Schema.Literals(["present", "absent"]),
  capability: Schema.Literals(["ready", "absent"]),
});
export type GentleDesktopBackgroundSubagentsState =
  typeof GentleDesktopBackgroundSubagentsState.Type;

/** Without a matching token the first call answers `confirmation_required` and writes nothing. */
export const GentleDesktopBackgroundSubagentsChange = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("confirmation_required"),
    policy: GentleDesktopBackgroundSubagentsPolicy,
    state: GentleDesktopBackgroundSubagentsState,
    confirmation: GentleDesktopConfirmation,
  }),
  Schema.Struct({
    status: Schema.Literal("applied"),
    policy: GentleDesktopBackgroundSubagentsPolicy,
    changed: Schema.Boolean,
    state: GentleDesktopBackgroundSubagentsState,
  }),
]);
export type GentleDesktopBackgroundSubagentsChange =
  typeof GentleDesktopBackgroundSubagentsChange.Type;

export const GentleDesktopPermissionMode = Schema.Literals([
  "normal",
  "auto",
  "yolo",
  "super-yolo",
]);
export type GentleDesktopPermissionMode = typeof GentleDesktopPermissionMode.Type;

export const GentleDesktopPermissionModeState = Schema.Struct({
  mode: GentleDesktopPermissionMode,
  default_mode: GentleDesktopPermissionMode,
});
export type GentleDesktopPermissionModeState = typeof GentleDesktopPermissionModeState.Type;

export const GentleDesktopPermissionModeChange = Schema.Struct({
  mode: GentleDesktopPermissionMode,
  default_mode: GentleDesktopPermissionMode,
  persisted: Schema.Boolean,
  changed: Schema.Boolean,
  persist_error: Schema.optionalKey(Schema.Struct({ code: Schema.String, message: Schema.String })),
});
export type GentleDesktopPermissionModeChange = typeof GentleDesktopPermissionModeChange.Type;

export const GentleDesktopProfileBinding = Schema.Struct({
  kind: Schema.Literals(["explicit", "inherited", "follow", "live"]),
  profile: Schema.NullOr(Schema.String),
  origin: Schema.NullOr(Schema.Literals(["session", "local", "repo", "global"])),
});
export type GentleDesktopProfileBinding = typeof GentleDesktopProfileBinding.Type;

export const GentleDesktopProfileBindingClear = Schema.Struct({
  status: Schema.Literals(["cleared", "unchanged", "not_cleared"]),
  changed: Schema.Boolean,
  binding: GentleDesktopProfileBinding,
});
export type GentleDesktopProfileBindingClear = typeof GentleDesktopProfileBindingClear.Type;

export const GentleDesktopApplyProfileMode = Schema.Literals(["default", "session"]);

/** Applying can ask first: show the confirmation, then call again with its token. */
export const GentleDesktopApplyProfileResult = Schema.Union([
  Schema.Struct({
    profile: Schema.String,
    mode: GentleDesktopApplyProfileMode,
    status: Schema.Literal("confirmation_required"),
    confirmation: GentleDesktopConfirmation,
  }),
  Schema.Struct({
    profile: Schema.String,
    mode: GentleDesktopApplyProfileMode,
    status: Schema.Literals(["applied", "not_applied"]),
    notes: Schema.Array(
      Schema.Struct({
        level: Schema.Literals(["info", "warning", "error"]),
        text: Schema.String,
      }),
    ),
  }),
]);
export type GentleDesktopApplyProfileResult = typeof GentleDesktopApplyProfileResult.Type;

const ReviewSetting = Schema.Literals(["enabled", "disabled", "unset", "unknown"]);

export const GentleDesktopReviewMode = Schema.Struct({
  effective: Schema.Literals(["enabled", "disabled", "unknown"]),
  source: Schema.Literals(["default", "global", "clone", "unknown"]),
  scopes: Schema.Struct({ global: ReviewSetting, clone: ReviewSetting }),
});
export type GentleDesktopReviewMode = typeof GentleDesktopReviewMode.Type;

export const GentleDesktopReviewScope = Schema.Literals(["clone", "global"]);

export const GentleDesktopReviewModeChange = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("confirmation_required"),
    enabled: Schema.Boolean,
    scope: GentleDesktopReviewScope,
    mode: GentleDesktopReviewMode,
    confirmation: GentleDesktopConfirmation,
  }),
  Schema.Struct({
    status: Schema.Literal("applied"),
    enabled: Schema.Boolean,
    scope: GentleDesktopReviewScope,
    changed: Schema.Boolean,
    mode: GentleDesktopReviewMode,
  }),
]);
export type GentleDesktopReviewModeChange = typeof GentleDesktopReviewModeChange.Type;

export const GentleDesktopAuthProvider = Schema.Struct({
  provider: Schema.String,
  displayName: Schema.optionalKey(Schema.String),
  configured: Schema.Boolean,
  type: Schema.NullOr(Schema.Literals(["oauth", "api_key"])),
  source: Schema.NullOr(
    Schema.Literals(["stored", "runtime", "environment", "models_json", "extension"]),
  ),
});
export type GentleDesktopAuthProvider = typeof GentleDesktopAuthProvider.Type;

/** Never carries a credential value, only whether Pi has one and where it found it. */
export const GentleDesktopAuthStatus = Schema.Struct({
  providers: Schema.Array(GentleDesktopAuthProvider),
  truncated: Schema.Boolean,
});
export type GentleDesktopAuthStatus = typeof GentleDesktopAuthStatus.Type;

export const GentleDesktopCredentialsReload = Schema.Struct({
  reloaded: Schema.Boolean,
  aborted: Schema.Boolean,
  failedProviders: Schema.Array(Schema.String),
  providers: Schema.Array(GentleDesktopAuthProvider),
  truncated: Schema.Boolean,
});
export type GentleDesktopCredentialsReload = typeof GentleDesktopCredentialsReload.Type;

const designCanvasFields = {
  running: Schema.Boolean,
  slug: Schema.NullOr(Schema.String),
  connectedClients: Schema.Number,
  designs: Schema.Array(
    Schema.Struct({ slug: Schema.String, title: Schema.String, mtime: Schema.Number }),
  ),
};

/**
 * The canvas as a read answers it. `url` is a capability to the canvas server, so it comes only
 * with `includeUrl` and is never part of the pushed session state.
 */
export const GentleDesktopDesignCanvasRead = Schema.Struct({
  ...designCanvasFields,
  url: Schema.optionalKey(Schema.String),
});
export type GentleDesktopDesignCanvasRead = typeof GentleDesktopDesignCanvasRead.Type;

export const GentleDesktopDesignCanvas = Schema.Struct(designCanvasFields);
export type GentleDesktopDesignCanvas = typeof GentleDesktopDesignCanvas.Type;

const callWithoutParams = <const Method extends string>(method: Method) =>
  Schema.Struct({ method: Schema.Literal(method) });
const callWithParams = <const Method extends string, const Fields extends Schema.Struct.Fields>(
  method: Method,
  params: Fields,
) => Schema.Struct({ method: Schema.Literal(method), params: Schema.Struct(params) });
const resultOf = <const Method extends string, const Data extends Schema.Top>(
  method: Method,
  data: Data,
) => Schema.Struct({ method: Schema.Literal(method), data });

/** One Gentle desktop RPC request, keyed by Gentle's own method name. */
export const GentleDesktopCall = Schema.Union([
  callWithoutParams("capabilities"),
  callWithoutParams("list_subagents"),
  callWithParams("get_subagent_thread", {
    id: GentleDesktopId,
    sinceVersion: Schema.optionalKey(NonNegativeInt),
  }),
  callWithParams("cancel_subagent", { id: GentleDesktopId }),
  callWithoutParams("list_jobs"),
  callWithParams("get_job_output", { id: GentleDesktopId }),
  callWithParams("cancel_job", { id: GentleDesktopId }),
  callWithoutParams("get_background_subagents"),
  callWithParams("set_background_subagents", {
    policy: GentleDesktopBackgroundSubagentsPolicy,
    confirmationToken: Schema.optionalKey(ConfirmationToken),
  }),
  callWithoutParams("get_permission_mode"),
  callWithParams("set_permission_mode", {
    mode: GentleDesktopPermissionMode,
    persist: Schema.optionalKey(Schema.Boolean),
  }),
  callWithoutParams("get_profile_binding"),
  callWithoutParams("clear_profile_binding"),
  callWithParams("apply_profile", {
    profile: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
    mode: GentleDesktopApplyProfileMode,
    confirmation: Schema.optionalKey(ConfirmationToken),
  }),
  callWithoutParams("get_review_mode"),
  callWithParams("set_review_mode", {
    enabled: Schema.Boolean,
    scope: GentleDesktopReviewScope,
    confirmationToken: Schema.optionalKey(ConfirmationToken),
  }),
  callWithoutParams("get_auth_status"),
  callWithoutParams("reload_credentials"),
  Schema.Struct({
    method: Schema.Literal("get_design_canvas"),
    params: Schema.optionalKey(Schema.Struct({ includeUrl: Schema.optionalKey(Schema.Boolean) })),
  }),
]);
export type GentleDesktopCall = typeof GentleDesktopCall.Type;
export type GentleDesktopMethod = GentleDesktopCall["method"];

/** The decoded answer to a call, tagged with the method it answers. */
export const GentleDesktopResult = Schema.Union([
  resultOf("capabilities", GentleDesktopCapabilities),
  resultOf("list_subagents", Schema.Struct({ agents: Schema.Array(GentleDesktopSubagent) })),
  resultOf("get_subagent_thread", GentleDesktopSubagentThread),
  resultOf(
    "cancel_subagent",
    Schema.Struct({
      agent: GentleDesktopSubagent,
      changed: Schema.optionalKey(Schema.Boolean),
    }),
  ),
  resultOf("list_jobs", Schema.Struct({ jobs: Schema.Array(GentleDesktopJob) })),
  resultOf("get_job_output", GentleDesktopJobOutput),
  resultOf("cancel_job", Schema.Struct({ job: GentleDesktopJob })),
  resultOf("get_background_subagents", GentleDesktopBackgroundSubagentsState),
  resultOf("set_background_subagents", GentleDesktopBackgroundSubagentsChange),
  resultOf("get_permission_mode", GentleDesktopPermissionModeState),
  resultOf("set_permission_mode", GentleDesktopPermissionModeChange),
  resultOf("get_profile_binding", GentleDesktopProfileBinding),
  resultOf("clear_profile_binding", GentleDesktopProfileBindingClear),
  resultOf("apply_profile", GentleDesktopApplyProfileResult),
  resultOf("get_review_mode", GentleDesktopReviewMode),
  resultOf("set_review_mode", GentleDesktopReviewModeChange),
  resultOf("get_auth_status", GentleDesktopAuthStatus),
  resultOf("reload_credentials", GentleDesktopCredentialsReload),
  resultOf("get_design_canvas", GentleDesktopDesignCanvasRead),
]);
export type GentleDesktopResult = typeof GentleDesktopResult.Type;

/** The answer to the call of method `Method`. */
export type GentleDesktopResultOf<Method extends GentleDesktopMethod> = Extract<
  GentleDesktopResult,
  { readonly method: Method }
>["data"];

/** The call for method `Method`, so a helper can take exactly one method's request. */
export type GentleDesktopCallOf<Method extends GentleDesktopMethod> = Extract<
  GentleDesktopCall,
  { readonly method: Method }
>;

const DesignCanvasEvent = Schema.Struct({
  transition: Schema.Literals(["open", "refresh", "stop"]),
  running: Schema.Boolean,
  slug: Schema.NullOr(Schema.String),
  connectedClients: Schema.Number,
});

export const GentleDesktopEvent = Schema.Union([
  Schema.Struct({
    event: Schema.Literal("agents_update"),
    data: Schema.Struct({ agents: Schema.Array(GentleDesktopSubagent) }),
  }),
  Schema.Struct({
    event: Schema.Literal("jobs_update"),
    data: Schema.Struct({ jobs: Schema.Array(GentleDesktopJob) }),
  }),
  Schema.Struct({
    event: Schema.Literal("permission_mode_changed"),
    data: GentleDesktopPermissionModeState,
  }),
  Schema.Struct({
    event: Schema.Literal("profile_binding_changed"),
    data: GentleDesktopProfileBinding,
  }),
  Schema.Struct({
    event: Schema.Literal("profile_applied"),
    data: Schema.Struct({ profile: Schema.String, mode: GentleDesktopApplyProfileMode }),
  }),
  Schema.Struct({
    event: Schema.Literal("review_mode_changed"),
    data: Schema.Struct({ mode: GentleDesktopReviewMode }),
  }),
  Schema.Struct({ event: Schema.Literal("design_canvas"), data: DesignCanvasEvent }),
]);
export type GentleDesktopEvent = typeof GentleDesktopEvent.Type;

/**
 * What the thread's live Gentle session last reported: each field is the latest value read or
 * pushed, absent until known or when the session lacks that feature.
 */
export const GentleDesktopSessionState = Schema.Struct({
  available: Schema.Boolean,
  capabilities: GentleDesktopCapabilities,
  permissionMode: Schema.optionalKey(GentleDesktopPermissionModeState),
  profileBinding: Schema.optionalKey(GentleDesktopProfileBinding),
  profileApplied: Schema.optionalKey(
    Schema.Struct({ profile: Schema.String, mode: GentleDesktopApplyProfileMode }),
  ),
  reviewMode: Schema.optionalKey(GentleDesktopReviewMode),
  designCanvas: Schema.optionalKey(GentleDesktopDesignCanvas),
  agents: Schema.optionalKey(Schema.Array(GentleDesktopSubagent)),
  jobs: Schema.optionalKey(Schema.Array(GentleDesktopJob)),
});
export type GentleDesktopSessionState = typeof GentleDesktopSessionState.Type;

/** A thread with no live Gentle session on Pi. */
export const GENTLE_DESKTOP_UNAVAILABLE_STATE: GentleDesktopSessionState = {
  available: false,
  capabilities: { methods: [], events: [] },
};

/** Error codes T3 Code adds to Gentle's own (`invalid_request`, `not_found`, `jobs_unavailable`, ...). */
export const GENTLE_DESKTOP_LOCAL_ERROR_CODES = [
  "unavailable",
  "timeout",
  "invalid_response",
] as const;

/**
 * A failed call. `code` is Gentle's own error code, or `unavailable` for a thread that is not a
 * Pi thread with Gentle AI on, has no live session, or whose Gentle lacks the method; `timeout`
 * when no answer came; `invalid_response` when the answer was not the documented shape.
 */
export class GentleDesktopError extends Schema.TaggedError<GentleDesktopError>()(
  "GentleDesktopError",
  {
    code: Schema.String,
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export const GentleDesktopCallInput = Schema.Struct({
  threadId: ThreadId,
  call: GentleDesktopCall,
});
export type GentleDesktopCallInput = typeof GentleDesktopCallInput.Type;

export const GentleDesktopSubscribeInput = Schema.Struct({ threadId: ThreadId });
export type GentleDesktopSubscribeInput = typeof GentleDesktopSubscribeInput.Type;

/**
 * The Gentle permission mode a thread's access mode sets. `super-yolo` has no T3 equivalent and
 * removes every guard, so it is never chosen; Pi has no classifier mode, so T3's `auto` stays as
 * guarded as supervised.
 */
export function gentlePermissionModeFor(
  runtimeMode: RuntimeMode,
): Exclude<GentleDesktopPermissionMode, "super-yolo"> {
  switch (runtimeMode) {
    case "full-access":
      return "yolo";
    case "auto-accept-edits":
      return "auto";
    case "approval-required":
    case "auto":
      return "normal";
  }
}
