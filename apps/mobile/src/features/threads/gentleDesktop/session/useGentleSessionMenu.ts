import { useAtomValue } from "@effect/atom-react";
import type { MenuAction } from "@react-native-menu/menu";
import { gentleDesktopSupports } from "@t3tools/client-runtime/state/gentle-desktop";
import { gentleDesignPageUrl } from "@t3tools/client-runtime/state/gentle-desktop-session";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { GentleDesktopSessionState } from "@t3tools/contracts/gentleDesktop";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Alert } from "react-native";

import { useEnvironmentPreviewTunnelOff } from "../../../../state/entities";
import { gentleDesktopEnvironment } from "../../../../state/gentleDesktop";
import { loopbackUrlForDevice } from "../../../browser/browserTabs";
import { useOpenLocalPreview } from "../../../browser/useOpenLocalPreview";
import { useGentleSessionCall } from "./useGentleSessionCall";

const DESIGN_PREFIX = "gentle-design:";

/**
 * The Gentle menu's Open design entry. Designs open in the local preview, which reaches the
 * environment's localhost through the preview tunnel.
 */
export function useGentleSessionMenu(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly state: GentleDesktopSessionState;
}) {
  const { environmentId, threadId, state } = input;
  const gt = useGT();
  const run = useGentleSessionCall({ environmentId, threadId });
  const openLocalPreview = useOpenLocalPreview();
  const tunnelOff = useEnvironmentPreviewTunnelOff(environmentId);
  const permitted = useAtomValue(gentleDesktopEnvironment.call.permissionAtom(environmentId));
  const [busy, setBusy] = useState(false);
  const canvas = state.designCanvas;
  const canOpenDesign =
    permitted && gentleDesktopSupports(state, "get_design_canvas") && canvas?.running === true;

  const openDesign = async (slug: string) => {
    setBusy(true);
    const read = await run(
      { method: "get_design_canvas", params: { includeUrl: true } },
      (answer) => (answer.method === "get_design_canvas" ? answer.data : null),
    );
    setBusy(false);
    if (read._tag === "interrupted") return;
    if (read._tag === "failed") {
      Alert.alert(gt`Could not open the design`, read.message);
      return;
    }
    const pageUrl =
      read.data.running && read.data.url !== undefined
        ? gentleDesignPageUrl(read.data.url, slug)
        : null;
    const deviceUrl = pageUrl === null ? null : loopbackUrlForDevice(pageUrl);
    if (deviceUrl === null) {
      Alert.alert(gt`Could not open the design`, gt`The design canvas is not running anymore.`);
      return;
    }
    openLocalPreview({ environmentId, threadId }, deviceUrl);
  };

  const designs = canvas?.designs ?? [];
  const design: MenuAction | null = canOpenDesign
    ? {
        id: "gentle-design",
        title: gt`Open design`,
        image: "paintbrush",
        subactions:
          tunnelOff || designs.length === 0
            ? [
                {
                  id: "gentle-design:unavailable",
                  title: tunnelOff ? gt`Needs the preview tunnel` : gt`No designs yet`,
                  attributes: { disabled: true },
                },
              ]
            : designs.map((entry) => ({
                id: `${DESIGN_PREFIX}${entry.slug}`,
                title: entry.title,
                subtitle: entry.slug,
                ...(busy ? { attributes: { disabled: true } } : {}),
              })),
      }
    : null;

  /** Handles a menu event; returns false for events that are not Open design choices. */
  const handle = (event: string) => {
    if (event.startsWith(DESIGN_PREFIX)) {
      const slug = event.slice(DESIGN_PREFIX.length);
      if (!busy && !tunnelOff && designs.some((entry) => entry.slug === slug))
        void openDesign(slug);
      return true;
    }
    return false;
  };

  return { actions: design === null ? [] : [design], handle };
}
