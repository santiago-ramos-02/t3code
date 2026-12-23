import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT } from "gt-react";
import { PinOffIcon } from "lucide-react";
import { useState } from "react";

import { useThreadDiagrams } from "~/state/diagrams";

import { Button } from "../ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { Spinner } from "../ui/spinner";
import { DiagramBoard } from "./DiagramBoard";
import { DiagramTool } from "./DiagramControls";

/** One diagram pinned beside the conversation. */
export function DiagramPanel(props: {
  readonly threadRef: ScopedThreadRef;
  readonly diagramId: string;
  readonly title: string;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const diagrams = useThreadDiagrams(props.threadRef);
  const [openId, setOpenId] = useState(props.diagramId);
  const diagram =
    diagrams?.find((item) => item.id === openId) ??
    diagrams?.find((item) => item.id === props.diagramId);
  if (diagram !== undefined) {
    return (
      <DiagramBoard
        key={diagram.id}
        threadRef={props.threadRef}
        diagram={diagram}
        onOpen={setOpenId}
        inConversation={false}
        tools={
          <DiagramTool label={gt`Unpin from the side panel`} onClick={props.onClose}>
            <PinOffIcon />
          </DiagramTool>
        }
      />
    );
  }
  if (diagrams === undefined) {
    return (
      <div className="flex size-full items-center justify-center text-muted-foreground">
        <Spinner />
      </div>
    );
  }
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>{props.title}</EmptyTitle>
        <EmptyDescription>
          <T>This diagram was closed.</T>
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button size="sm" variant="outline" onClick={props.onClose}>
          <T>Close tab</T>
        </Button>
      </EmptyContent>
    </Empty>
  );
}
