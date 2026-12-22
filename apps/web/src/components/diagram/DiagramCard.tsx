import type { ScopedThreadRef } from "@t3tools/contracts";
import type { DiagramReference } from "@t3tools/shared/diagram/tool";
import { T, useGT } from "gt-react";
import { Maximize2Icon, WorkflowIcon, XIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { useThreadDiagrams } from "~/state/diagrams";

import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import { Spinner } from "../ui/spinner";
import { DiagramBoard } from "./DiagramBoard";
import { DiagramTool } from "./DiagramControls";

/** One line standing in for a diagram that is not drawn here. */
function DiagramLine(props: { readonly title: string; readonly children: ReactNode }) {
  return (
    <p className="flex min-w-0 items-center gap-2 py-1 text-muted-foreground text-sm">
      <WorkflowIcon className="size-4 shrink-0" />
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
  const { title, version } = reference;

  if (props.superseded) {
    return <DiagramLine title={title}>{gt`v${{ version }}, updated below`}</DiagramLine>;
  }
  const diagram = diagrams?.find((item) => item.id === reference.id);
  if (diagram === undefined) {
    return (
      <DiagramLine title={title}>
        {diagrams === undefined ? <Spinner className="size-3.5" /> : <T>Closed</T>}
      </DiagramLine>
    );
  }
  return (
    <>
      <div className="h-[460px] overflow-hidden rounded-xl border">
        <DiagramBoard
          threadRef={threadRef}
          diagram={diagram}
          inConversation
          tools={
            <DiagramTool label={gt`Expand`} onClick={() => setExpanded(true)}>
              <Maximize2Icon />
            </DiagramTool>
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
            threadRef={threadRef}
            diagram={diagram}
            inConversation={false}
            onAsked={() => setExpanded(false)}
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
