import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { GentleDesktopCall, GentleDesktopResult } from "@t3tools/contracts/gentleDesktop";
import { useGT } from "gt-react-native";

import { gentleDesktopEnvironment } from "../../../../state/gentleDesktop";
import { useAtomCommand } from "../../../../state/use-atom-command";

export type GentleSessionOutcome<Data> =
  | { readonly _tag: "ok"; readonly data: Data }
  /** `message` is Gentle's own text when it answered, otherwise a plain fallback. */
  | { readonly _tag: "failed"; readonly message: string }
  | { readonly _tag: "interrupted" };

/** Runs one desktop RPC call on the thread's Gentle session and picks the answer to `call`. */
export function useGentleSessionCall(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const gt = useGT();
  const call = useAtomCommand(gentleDesktopEnvironment.call, {
    reportFailure: false,
    reportDefect: false,
  });
  return async <Data>(
    request: GentleDesktopCall,
    pick: (result: GentleDesktopResult) => Data | null,
  ): Promise<GentleSessionOutcome<Data>> => {
    const result = await call({
      environmentId: input.environmentId,
      input: { threadId: input.threadId, call: request },
    });
    if (result._tag === "Success") {
      const data = pick(result.value);
      return data === null
        ? { _tag: "failed", message: gt`Gentle answered with something unexpected.` }
        : { _tag: "ok", data };
    }
    if (isAtomCommandInterrupted(result)) return { _tag: "interrupted" };
    const failure = squashAtomCommandFailure(result);
    return {
      _tag: "failed",
      message:
        failure instanceof Error && failure.message.length > 0
          ? failure.message
          : gt`Could not reach this thread's Gentle session.`,
    };
  };
}
