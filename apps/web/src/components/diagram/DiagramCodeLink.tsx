import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { DiagramCodeRef } from "@t3tools/contracts/diagram";
import { diagramCodeRefLabel, diagramCodeRefText } from "@t3tools/shared/diagram/codeRef";
import { useGT } from "gt-react";
import { FileCodeIcon, FileXIcon, NetworkIcon } from "lucide-react";
import { createContext, type MouseEvent, type PointerEvent, use } from "react";

import { useFileMetadata } from "~/hooks/useFileMetadata";
import { cn } from "~/lib/utils";

import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

/** Where a diagram's links point: to code, and to the diagrams inside its parts. */
export const DiagramCodeContext = createContext<{
  readonly environmentId: EnvironmentId;
  readonly folder: string | undefined;
  readonly open: (ref: DiagramCodeRef) => void;
  /** Shows the diagram inside a part. */
  readonly enter: (node: string) => void;
} | null>(null);

/** Parts still to be built name files that do not exist yet; those links say so and do nothing. */
function useCodeLink(ref: DiagramCodeRef) {
  const gt = useGT();
  const context = use(DiagramCodeContext);
  const file = useFileMetadata(context?.environmentId, ref.path, context?.folder);
  const missing = context?.folder === undefined || file === null || file?.kind === "directory";
  const path = missing ? ref.path : diagramCodeRefText(ref);
  return {
    missing,
    label: missing ? gt`${{ path }} isn't in the project yet` : gt`Open ${{ path }}`,
    open: () => {
      if (!missing) context?.open(ref);
    },
  };
}

export function DiagramCodeIcon(props: { readonly codeRef: DiagramCodeRef }) {
  const link = useCodeLink(props.codeRef);
  const Icon = link.missing ? FileXIcon : FileCodeIcon;
  return (
    <SharedTooltipTrigger
      label={link.label}
      render={
        <button
          type="button"
          tabIndex={-1}
          aria-label={link.label}
          aria-disabled={link.missing}
          className={cn(
            "flex size-5 shrink-0 items-center justify-center rounded-md",
            link.missing
              ? "cursor-default text-muted-foreground/60"
              : "text-muted-foreground hover:bg-foreground/8 hover:text-foreground",
          )}
          {...onCard}
          onClick={link.open}
        />
      }
    >
      <Icon className="size-3" />
    </SharedTooltipTrigger>
  );
}

/** What a card's own buttons share: the card under them would select, drag or rename instead. */
const onCard = {
  onPointerDown: (event: PointerEvent) => event.stopPropagation(),
  onDoubleClick: (event: MouseEvent) => event.stopPropagation(),
};

/** Opens the diagram inside a part. */
export function DiagramInsideIcon(props: { readonly node: string }) {
  const gt = useGT();
  const context = use(DiagramCodeContext);
  const label = gt`Open the diagram inside`;
  return (
    <SharedTooltipTrigger
      label={label}
      render={
        <button
          type="button"
          tabIndex={-1}
          aria-label={label}
          className="flex size-5 shrink-0 items-center justify-center rounded-md text-foreground/80 hover:bg-foreground/8 hover:text-foreground"
          {...onCard}
          onClick={() => context?.enter(props.node)}
        />
      }
    >
      <NetworkIcon className="size-3.5" />
    </SharedTooltipTrigger>
  );
}

export function DiagramCodeButton(props: { readonly codeRef: DiagramCodeRef }) {
  const link = useCodeLink(props.codeRef);
  const Icon = link.missing ? FileXIcon : FileCodeIcon;
  return (
    <SharedTooltipTrigger
      label={link.label}
      render={
        <Button size="xs" variant="outline" aria-disabled={link.missing} onClick={link.open} />
      }
    >
      <Icon />
      <span dir="ltr" className={cn("truncate font-mono", link.missing && "text-muted-foreground")}>
        {diagramCodeRefLabel(props.codeRef)}
      </span>
    </SharedTooltipTrigger>
  );
}
