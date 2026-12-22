import type { DiagramCodeRef, EnvironmentId } from "@t3tools/contracts";
import { diagramCodeRefLabel, diagramCodeRefText } from "@t3tools/shared/diagram/codeRef";
import { useGT } from "gt-react";
import { FileCodeIcon, FileXIcon } from "lucide-react";
import { createContext, use } from "react";

import { useFileMetadata } from "~/hooks/useFileMetadata";
import { cn } from "~/lib/utils";

import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

/** Where a diagram's code links point, and how one opens. */
export const DiagramCodeContext = createContext<{
  readonly environmentId: EnvironmentId;
  readonly folder: string | undefined;
  readonly open: (ref: DiagramCodeRef) => void;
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
          // The card under it would select, drag or rename instead.
          onPointerDown={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
          onClick={link.open}
        />
      }
    >
      <Icon className="size-3" />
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
