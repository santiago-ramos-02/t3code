import { AuthFilesystemWriteScope } from "@t3tools/contracts/auth";
import type { DiagramSpec, ThreadDiagram } from "@t3tools/contracts/diagram";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  diagramFileName,
  diagramToMermaid,
  diagramToSvg,
  type TitledDiagram,
} from "@t3tools/shared/diagram/export";
import { freshDiagramName } from "@t3tools/shared/diagram/model";
import { T, useGT } from "gt-react";
import { EllipsisIcon } from "lucide-react";
import { useState } from "react";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { ensureLocalApi } from "~/localApi";
import { rightPanelHostRef, useRightPanelStore } from "~/rightPanelStore";
import { useDiagramAction, useDiagramTemplates } from "~/state/diagrams";
import { useEnvironmentScope } from "~/state/session";

import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { toastManager } from "../ui/toast";
import { SaveDiagramDialog } from "./SaveDiagramDialog";
import { useThreadFolder } from "./useThreadFolder";

function downloadSvg(diagram: TitledDiagram) {
  const url = URL.createObjectURL(
    new Blob([diagramToSvg(diagram)], { type: "image/svg+xml;charset=utf-8" }),
  );
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = diagramFileName(diagram.title, "svg");
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** Takes the diagram out of T3 Code as shown, unsent edits included, or closes it. */
export function DiagramMenu(props: {
  readonly threadRef: ScopedThreadRef;
  readonly diagram: ThreadDiagram;
  readonly spec: DiagramSpec;
  /** May change this thread's diagrams. */
  readonly permitted: boolean;
  readonly onDocument: () => void;
  /** Absent where there is no composer to write in. */
  readonly onCompare: (() => void) | undefined;
}) {
  const { threadRef, diagram, spec, permitted } = props;
  const { title } = diagram;
  const gt = useGT();
  const act = useDiagramAction(threadRef.environmentId);
  const templates = useDiagramTemplates(threadRef.environmentId);
  const canWriteFiles = useEnvironmentScope(threadRef.environmentId, AuthFilesystemWriteScope);
  const folder = useThreadFolder(threadRef);
  const [saving, setSaving] = useState(false);
  const { copyToClipboard } = useCopyToClipboard<string>({
    onCopy: (copied) => {
      toastManager.add({ type: "success", title: copied });
    },
    onError: () => {
      toastManager.add({ type: "error", title: gt`Could not copy the diagram` });
    },
  });
  const titled = { title, spec };

  const failed = (what: string, why: string) =>
    toastManager.add({ type: "error", title: what, description: why });

  const saveTemplate = async () => {
    const name = freshDiagramName(
      title,
      templates.map((template) => template.name),
    );
    const outcome = await act({ action: "save_template", name, spec });
    if (!outcome.ok) return failed(gt`Could not save the template`, outcome.error);
    toastManager.add({
      type: "success",
      title: gt`Saved the template “${{ name }}”`,
      description: gt`Start from it in the Diagrams tab of the side panel.`,
    });
  };

  const close = async () => {
    const confirmed = await ensureLocalApi().dialogs.confirm(
      [
        gt`Close the diagram “${{ title }}”?`,
        gt`It leaves this thread for you and the agent. Save it first if you want to keep it.`,
      ].join("\n"),
      { variant: "destructive" },
    );
    if (!confirmed) return;
    const outcome = await act({
      action: "remove",
      threadId: threadRef.threadId,
      id: diagram.id,
    });
    if (!outcome.ok) return failed(gt`Could not close the diagram`, outcome.error);
    useRightPanelStore
      .getState()
      .closeSurface(rightPanelHostRef(threadRef), `diagram:${diagram.id}`);
  };

  return (
    <>
      <Menu>
        <MenuTrigger
          render={<Button aria-label={gt`Diagram actions`} size="icon-xs" variant="ghost-muted" />}
        >
          <EllipsisIcon />
        </MenuTrigger>
        <MenuPopup align="end">
          <MenuItem
            onClick={() => copyToClipboard(diagramToMermaid(titled), gt`Copied as Mermaid`)}
          >
            <T>Copy as Mermaid</T>
          </MenuItem>
          <MenuItem onClick={() => copyToClipboard(diagramToSvg(titled), gt`Copied as SVG`)}>
            <T>Copy as SVG</T>
          </MenuItem>
          <MenuItem onClick={() => downloadSvg(titled)}>
            <T>Download as SVG</T>
          </MenuItem>
          {canWriteFiles && folder !== undefined ? (
            <MenuItem onClick={() => setSaving(true)}>
              <T>Save to the project…</T>
            </MenuItem>
          ) : null}
          {permitted ? (
            <>
              <MenuSeparator />
              {props.onCompare === undefined ? null : (
                <MenuItem disabled={spec.nodes.length === 0} onClick={props.onCompare}>
                  <T>Ask the agent to match it to the code</T>
                </MenuItem>
              )}
              <MenuItem disabled={spec.nodes.length === 0} onClick={props.onDocument}>
                <T>Ask the agent to add it to the docs</T>
              </MenuItem>
              <MenuItem disabled={spec.nodes.length === 0} onClick={() => void saveTemplate()}>
                <T>Save as template</T>
              </MenuItem>
              <MenuSeparator />
              <MenuItem variant="destructive" onClick={() => void close()}>
                <T>Close diagram</T>
              </MenuItem>
            </>
          ) : null}
        </MenuPopup>
      </Menu>
      {folder === undefined ? null : (
        <SaveDiagramDialog
          open={saving}
          onOpenChange={setSaving}
          environmentId={threadRef.environmentId}
          folder={folder}
          diagram={titled}
        />
      )}
    </>
  );
}
