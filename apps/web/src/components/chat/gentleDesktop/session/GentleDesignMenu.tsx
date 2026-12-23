import { useAtomValue } from "@effect/atom-react";
import { gentleDesktopSupports } from "@t3tools/client-runtime/state/gentle-desktop";
import { gentleDesignPageUrl } from "@t3tools/client-runtime/state/gentle-desktop-session";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { AuthPreviewOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { GentleDesktopSessionState } from "@t3tools/contracts/gentleDesktop";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { T, useGT } from "gt-react";
import { PaletteIcon } from "lucide-react";

import { openUrlInPreview } from "~/browser/openFileInPreview";
import { usePreviewAvailable } from "~/browser/previewRuntime";
import { recordVisitForThread } from "~/browserHistoryStore";
import { gentleDesktopEnvironment } from "~/state/gentleDesktop";
import { previewEnvironment } from "~/state/preview";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { MenuItem, MenuSeparator, MenuSub, MenuSubPopup, MenuSubTrigger } from "../../../ui/menu";
import { stackedThreadToast, toastManager } from "../../../ui/toast";
import { useComposerMenuProps } from "../../composerEventScope";
import { useGentleSessionCall } from "./useGentleSessionCall";

/** Whether the session has a running design canvas, and the user may ask it to open one. */
function showsGentleDesign(state: GentleDesktopSessionState, permitted: boolean) {
  return (
    permitted &&
    gentleDesktopSupports(state, "get_design_canvas") &&
    state.designCanvas?.running === true
  );
}

/**
 * Lists the designs of the thread's running Gentle design canvas and opens one in the thread's
 * preview, with the separator after it only while it shows. The canvas is a tokenized local server on the environment's host, so the URL is read
 * when a design is opened (it is never part of the pushed state) and opened through the same
 * preview path as any localhost link, which reaches it from remote clients too.
 */
export function GentleDesignMenu(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly state: GentleDesktopSessionState;
}) {
  const { environmentId, threadId, state } = props;
  const gt = useGT();
  const floatingLayer = useComposerMenuProps();
  const permitted = useAtomValue(gentleDesktopEnvironment.call.permissionAtom(environmentId));
  const canOperatePreview = useEnvironmentScope(environmentId, AuthPreviewOperateScope);
  const previewAvailable = usePreviewAvailable(environmentId);
  const run = useGentleSessionCall({ environmentId, threadId });
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });
  const canvas = state.designCanvas;
  if (!showsGentleDesign(state, permitted) || canvas?.running !== true) return null;

  const fail = (description: string) =>
    toastManager.add(
      stackedThreadToast({ type: "error", title: gt`Could not open the design`, description }),
    );

  const openDesign = async (slug: string) => {
    const read = await run(
      { method: "get_design_canvas", params: { includeUrl: true } },
      (answer) => (answer.method === "get_design_canvas" ? answer.data : null),
    );
    if (read._tag === "interrupted") return;
    if (read._tag === "failed") return fail(read.message);
    const url =
      read.data.running && read.data.url !== undefined
        ? gentleDesignPageUrl(read.data.url, slug)
        : null;
    if (url === null) return fail(gt`The design canvas is not running anymore.`);
    const threadRef = scopeThreadRef(environmentId, threadId);
    const result = await openUrlInPreview({ threadRef, url, openPreview });
    if (result._tag === "Success") {
      recordVisitForThread(threadRef, url);
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    const failure = squashAtomCommandFailure(result);
    fail(
      failure instanceof Error && failure.message.length > 0
        ? failure.message
        : gt`The preview could not load the design.`,
    );
  };

  const available = canOperatePreview && previewAvailable;
  return (
    <>
      <MenuSub>
        <MenuSubTrigger>
          <PaletteIcon aria-hidden /> <T>Open design</T>
        </MenuSubTrigger>
        <MenuSubPopup {...floatingLayer} className="max-w-sm">
          {!available ? (
            <MenuItem disabled>
              <T>The preview is not available here.</T>
            </MenuItem>
          ) : canvas.designs.length === 0 ? (
            <MenuItem disabled>
              <T>No designs yet</T>
            </MenuItem>
          ) : (
            canvas.designs.map((design) => (
              <MenuItem key={design.slug} onClick={() => void openDesign(design.slug)}>
                <span className="min-w-0">
                  <span className="block truncate">{design.title}</span>
                  <span className="block truncate text-muted-foreground text-xs">
                    {design.slug}
                  </span>
                </span>
              </MenuItem>
            ))
          )}
        </MenuSubPopup>
      </MenuSub>
      <MenuSeparator />
    </>
  );
}
