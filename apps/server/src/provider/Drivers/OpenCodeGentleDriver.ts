/**
 * OpenCodeGentleDriver — upstream's OpenCode driver plus Gentle AI off: a T3-started server
 * launches without gentle-ai for a thread that turned it off, and OpenCode 2, which serves every
 * thread from one server, refuses that switch. The driver takes both through its
 * OpenCodeGentleHooks service, so @t3tools/provider-opencode stays upstream's.
 */
import type { OpenCodeSettings } from "@t3tools/provider-opencode/settings";
import type { ProviderDriver, ProviderUsageReaderEnv } from "@t3tools/provider-core/server/driver";
import { OpenCodeDriver, type OpenCodeDriverEnv } from "@t3tools/provider-opencode/server/driver";
import { OpenCodeGentleHooks } from "@t3tools/provider-opencode/server/gentleHooks";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import { withoutGentleAiOff } from "../../gentleAi/GentleAiSessionPolicy.ts";
import {
  makeOpenCodeGentleOffSession,
  OPENCODE_SERVER_GENTLE_OFF_UNSUPPORTED,
} from "../../gentleAi/GentleAiSessions.ts";

export type OpenCodeGentleDriverEnv = OpenCodeDriverEnv | SecureRandom.SecureRandom;

export const OpenCodeGentleDriver: ProviderDriver<
  OpenCodeSettings,
  OpenCodeGentleDriverEnv,
  ProviderUsageReaderEnv<typeof OpenCodeDriver>
> = {
  ...OpenCodeDriver,
  create: Effect.fn("OpenCodeGentleDriver.create")(function* (input) {
    const prepareSession = yield* makeOpenCodeGentleOffSession(
      OpenCodeDriver.driverKind,
      input.instanceId,
    );
    return yield* OpenCodeDriver.create(input).pipe(
      Effect.provideService(OpenCodeGentleHooks, {
        prepareSession,
        wrapSharedServerAdapter: (adapter) =>
          withoutGentleAiOff(adapter, OPENCODE_SERVER_GENTLE_OFF_UNSUPPORTED),
      }),
    );
  }),
};
