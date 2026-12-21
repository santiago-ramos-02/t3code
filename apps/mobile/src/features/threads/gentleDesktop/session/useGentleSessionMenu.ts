import { useAtomValue } from "@effect/atom-react";
import type { MenuAction } from "@react-native-menu/menu";
import { gentleDesktopSupports } from "@t3tools/client-runtime/state/gentle-desktop";
import {
  gentleCredentialGroups,
  gentleCredentialsReloadHeadline,
  gentleDesignPageUrl,
} from "@t3tools/client-runtime/state/gentle-desktop-session";
import type {
  EnvironmentId,
  GentleDesktopAuthProvider,
  GentleDesktopSessionState,
  ThreadId,
} from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Alert } from "react-native";

import { useEnvironmentPreviewTunnelOff } from "../../../../state/entities";
import { gentleDesktopEnvironment } from "../../../../state/gentleDesktop";
import { loopbackUrlForDevice } from "../../../browser/browserTabs";
import { useOpenLocalPreview } from "../../../browser/useOpenLocalPreview";
import { useGentleSessionCall } from "./useGentleSessionCall";

const CREDENTIALS_STATUS = "gentle-credentials:status";
const CREDENTIALS_RELOAD = "gentle-credentials:reload";
const DESIGN_PREFIX = "gentle-design:";

/**
 * The Gentle menu's Credentials and Open design entries. A native menu cannot load after it opens,
 * so credentials are read when chosen. Designs open in the local preview, which reaches the
 * environment's localhost through the preview tunnel.
 */
export function useGentleSessionMenu(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly state: GentleDesktopSessionState;
}) {
  const { environmentId, threadId, state } = input;
  const gt = useGT();
  const resolve = useMessages();
  const run = useGentleSessionCall({ environmentId, threadId });
  const openLocalPreview = useOpenLocalPreview();
  const tunnelOff = useEnvironmentPreviewTunnelOff(environmentId);
  const permitted = useAtomValue(gentleDesktopEnvironment.call.permissionAtom(environmentId));
  const [busy, setBusy] = useState(false);
  const canReadCredentials = permitted && gentleDesktopSupports(state, "get_auth_status");
  const canReloadCredentials = permitted && gentleDesktopSupports(state, "reload_credentials");
  const canvas = state.designCanvas;
  const canOpenDesign =
    permitted && gentleDesktopSupports(state, "get_design_canvas") && canvas?.running === true;

  const providerLines = (
    providers: ReadonlyArray<GentleDesktopAuthProvider>,
    truncated: boolean,
  ) => {
    if (providers.length === 0) return [gt`This session knows no providers.`];
    const { configured, notConfigured } = gentleCredentialGroups(providers, resolve);
    return [
      ...(configured.length === 0
        ? []
        : [configured.map(({ name, detail }) => gt`${{ name }}: ${{ detail }}`).join("\n")]),
      ...(notConfigured === null
        ? []
        : [gt`${{ name: notConfigured.label }}: ${{ detail: notConfigured.names }}`]),
      ...(truncated ? [gt`Only the first providers are listed.`] : []),
    ];
  };

  const reload = async () => {
    setBusy(true);
    const result = await run({ method: "reload_credentials" }, (answer) =>
      answer.method === "reload_credentials" ? answer.data : null,
    );
    setBusy(false);
    if (result._tag === "interrupted") return;
    if (result._tag === "failed") {
      Alert.alert(gt`Reload credentials`, result.message);
      return;
    }
    const { providers, truncated } = result.data;
    const headline = gentleCredentialsReloadHeadline(result.data, resolve);
    Alert.alert(
      gt`Reload credentials`,
      [headline, ...providerLines(providers, truncated)].join("\n\n"),
    );
  };

  const showStatus = async () => {
    setBusy(true);
    const result = await run({ method: "get_auth_status" }, (answer) =>
      answer.method === "get_auth_status" ? answer.data : null,
    );
    setBusy(false);
    if (result._tag === "interrupted") return;
    if (result._tag === "failed") {
      Alert.alert(gt`Credentials`, result.message);
      return;
    }
    Alert.alert(
      gt`Credentials`,
      providerLines(result.data.providers, result.data.truncated).join("\n\n"),
      canReloadCredentials
        ? [
            { text: gt`Reload credentials`, onPress: () => void reload() },
            { text: gt`Close`, style: "cancel" },
          ]
        : undefined,
    );
  };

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

  const credentials: MenuAction | null = canReadCredentials
    ? {
        id: "gentle-credentials",
        title: gt`Credentials`,
        image: "lock",
        subactions: [
          {
            id: CREDENTIALS_STATUS,
            title: gt`View credentials`,
            image: "eye",
            ...(busy ? { attributes: { disabled: true } } : {}),
          },
          ...(canReloadCredentials
            ? [
                {
                  id: CREDENTIALS_RELOAD,
                  title: gt`Reload credentials`,
                  image: "arrow.clockwise",
                  ...(busy ? { attributes: { disabled: true } } : {}),
                },
              ]
            : []),
        ],
      }
    : null;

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

  /** Handles a menu event; returns false for events that are not Credentials or Open design choices. */
  const handle = (event: string) => {
    if (event === CREDENTIALS_STATUS) {
      if (!busy) void showStatus();
      return true;
    }
    if (event === CREDENTIALS_RELOAD) {
      if (!busy) void reload();
      return true;
    }
    if (event.startsWith(DESIGN_PREFIX)) {
      const slug = event.slice(DESIGN_PREFIX.length);
      if (!busy && !tunnelOff && designs.some((entry) => entry.slug === slug))
        void openDesign(slug);
      return true;
    }
    return false;
  };

  return { actions: [credentials, design].filter((action) => action !== null), handle };
}
