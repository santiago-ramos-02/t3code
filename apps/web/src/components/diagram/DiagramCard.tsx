import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { DiagramReference } from "@t3tools/shared/diagram/tool";
import { T, useGT } from "gt-react";
import { Maximize2Icon, PinIcon, NetworkIcon, XIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import {
  rightPanelHostRef,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "~/rightPanelStore";
import { useThreadDiagrams } from "~/state/diagrams";

import { InlineButton } from "../ui/button";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import { Spinner } from "../ui/spinner";
import { DiagramBoard } from "./DiagramBoard";
import { DiagramTool } from "./DiagramControls";

/** One line standing in for a diagram that is not drawn here. */
export function DiagramLine(props: { readonly title: string; readonly children: ReactNode }) {
  return (
    <p className="flex min-w-0 items-center gap-2 py-1 text-muted-foreground text-sm">
      <NetworkIcon className="size-4 shrink-0" />
      <span dir="auto" className="truncate">
        {props.title}
      </span>
      <span className="shrink-0">{props.children}</span>
    </p>
  );
}

/**
 * A diagram in the conversation, live at the last call that drew or changed it. Earlier calls keep
 * one line, so a diagram updated ten times does not show ten times.
 */
export function DiagramCard(props: {
  readonly threadRef: ScopedThreadRef;
  readonly reference: DiagramReference;
  readonly superseded: boolean;
}) {
  const { threadRef, reference } = props;
  const gt = useGT();
  const diagrams = useThreadDiagrams(threadRef);
  const [expanded, setExpanded] = useState(false);
  /** Goes into the diagrams inside its parts and back, here and expanded alike. */
  const [openId, setOpenId] = useState(reference.id);
  const { title, version } = reference;
  const diagram =
    diagrams?.find((item) => item.id === openId) ??
    diagrams?.find((item) => item.id === reference.id);
  // A side chat borrows its parent's panel, which would look for the diagram in the parent.
  const pinnable = rightPanelHostRef(threadRef) === threadRef;
  const surfaceId = `diagram:${diagram?.id ?? reference.id}`;
  const pinned = useRightPanelStore((state) => {
    const panel = selectThreadRightPanelState(state.byThreadKey, threadRef);
    return pinnable && panel.isOpen && panel.surfaces.some((item) => item.id === surfaceId);
  });

  if (props.superseded) {
    return <DiagramLine title={title}>{gt`v${{ version }}, updated below`}</DiagramLine>;
  }
  if (diagram === undefined) {
    return (
      <DiagramLine title={title}>
        {diagrams === undefined ? <Spinner className="size-3.5" /> : <T>Closed</T>}
      </DiagramLine>
    );
  }
  if (pinned) {
    return (
      <DiagramLine title={diagram.title}>
        <span className="flex items-center gap-2">
          <T>Pinned to the side panel</T>
          <InlineButton
            onClick={() => useRightPanelStore.getState().activateSurface(threadRef, surfaceId)}
          >
            <T>Show</T>
          </InlineButton>
          <InlineButton
            onClick={() => useRightPanelStore.getState().closeSurface(threadRef, surfaceId)}
          >
            <T>Bring back here</T>
          </InlineButton>
        </span>
      </DiagramLine>
    );
  }
  return (
    <>
      <div className="h-[460px] overflow-hidden rounded-xl border">
        <DiagramBoard
          key={diagram.id}
          threadRef={threadRef}
          diagram={diagram}
          onOpen={setOpenId}
          inConversation
          tools={
            <>
              {pinnable ? (
                <DiagramTool
                  label={gt`Pin to the side panel`}
                  onClick={() => useRightPanelStore.getState().openDiagram(threadRef, diagram)}
                >
                  <PinIcon />
                </DiagramTool>
              ) : null}
              <DiagramTool label={gt`Expand`} onClick={() => setExpanded(true)}>
                <Maximize2Icon />
              </DiagramTool>
            </>
          }
        />
      </div>
      <Dialog open={expanded} onOpenChange={setExpanded}>
        <DialogPopup
          showCloseButton={false}
          bottomStickOnMobile={false}
          className="h-[min(92dvh,calc(100dvh-5rem))] w-[94vw] max-w-none overflow-hidden"
        >
          <DialogTitle className="sr-only">{diagram.title}</DialogTitle>
          <DiagramBoard
            key={diagram.id}
            threadRef={threadRef}
            diagram={diagram}
            onOpen={setOpenId}
            inConversation={false}
            onLeave={() => setExpanded(false)}
            tools={
              <DiagramTool label={gt`Back to the conversation`} onClick={() => setExpanded(false)}>
                <XIcon />
              </DiagramTool>
            }
          />
        </DialogPopup>
      </Dialog>
    </>
  );
}
