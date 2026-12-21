import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, GentleDesktopSessionState, ThreadId } from "@t3tools/contracts";

import { gentleDesktopEnvironment } from "~/state/gentleDesktop";
import { MenuSeparator } from "../../../ui/menu";
import { GentleCredentialsMenu, showsGentleCredentials } from "./GentleCredentialsMenu";
import { GentleDesignMenu, showsGentleDesign } from "./GentleDesignMenu";

/**
 * The Gentle menu's Credentials and Open design entries, and the separator after them only when
 * at least one shows, so a session that offers neither leaves no empty gap in the menu.
 */
export function GentleSessionMenuItems(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly state: GentleDesktopSessionState;
}) {
  const { state } = props;
  const permitted = useAtomValue(gentleDesktopEnvironment.call.permissionAtom(props.environmentId));
  if (!showsGentleCredentials(state, permitted) && !showsGentleDesign(state, permitted)) {
    return null;
  }
  return (
    <>
      <GentleCredentialsMenu {...props} />
      <GentleDesignMenu {...props} />
      <MenuSeparator />
    </>
  );
}
