import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  diagramFileName,
  diagramToMermaid,
  diagramToSvg,
  type TitledDiagram,
} from "@t3tools/shared/diagram/export";
import { T, useGT, Var } from "gt-react";
import { useId, useState } from "react";

import { useFileMetadata } from "~/hooks/useFileMetadata";
import { projectEnvironment } from "~/state/projects";
import { useDebouncedValue } from "~/state/queries";
import { useAtomCommand } from "~/state/use-atom-command";

import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { toastManager } from "../ui/toast";

const FORMATS = [
  { value: "mmd", label: "Mermaid" },
  { value: "svg", label: "SVG" },
] as const;
type Format = (typeof FORMATS)[number]["value"];

interface SaveProps {
  readonly environmentId: EnvironmentId;
  readonly folder: string;
  readonly diagram: TitledDiagram;
}

export function SaveDiagramDialog(
  props: SaveProps & {
    readonly open: boolean;
    readonly onOpenChange: (open: boolean) => void;
  },
) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPopup className="max-w-lg">
        <SaveDiagramForm
          environmentId={props.environmentId}
          folder={props.folder}
          diagram={props.diagram}
          onDone={() => props.onOpenChange(false)}
        />
      </DialogPopup>
    </Dialog>
  );
}

function SaveDiagramForm(props: SaveProps & { readonly onDone: () => void }) {
  const { environmentId, folder, diagram } = props;
  const gt = useGT();
  const inputId = useId();
  const write = useAtomCommand(projectEnvironment.writeFile, { reportFailure: false });
  const hasDocs = useFileMetadata(environmentId, "docs", folder)?.kind === "directory";
  const [format, setFormat] = useState<Format>("mmd");
  /** `null` until the user types, so the suggestion can still follow the format. */
  const [typed, setTyped] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const path = typed ?? `${hasDocs ? "docs/" : ""}${diagramFileName(diagram.title, format)}`;
  const settledPath = useDebouncedValue(path.trim(), 250);
  const existing = useFileMetadata(environmentId, settledPath, folder);
  const replaces = settledPath === path.trim() && existing?.kind === "file";

  const save = async () => {
    const relativePath = path.trim();
    if (saving || relativePath === "") return;
    setSaving(true);
    setError(null);
    const result = await write({
      environmentId,
      input: {
        cwd: folder,
        relativePath,
        contents: format === "svg" ? diagramToSvg(diagram) : diagramToMermaid(diagram),
      },
    });
    setSaving(false);
    if (result._tag === "Success") {
      toastManager.add({
        type: "success",
        title: gt`Diagram saved`,
        description: result.value.relativePath,
      });
      props.onDone();
    } else if (!isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      setError(failure instanceof Error ? failure.message : gt`An error occurred while saving.`);
    }
  };

  return (
    <form
      className="flex min-h-0 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <DialogHeader>
        <DialogTitle>
          <T>Save the diagram to the project</T>
        </DialogTitle>
        <DialogDescription>
          <T>
            Enter a path relative to{" "}
            <code>
              <Var>{folder}</Var>
            </code>
            .
          </T>
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="flex flex-col gap-3">
          <Select<Format>
            value={format}
            onValueChange={(next) => {
              if (next === null) return;
              setFormat(next);
              setTyped((current) => current?.replace(/\.(mmd|svg)$/i, `.${next}`) ?? null);
            }}
          >
            <SelectTrigger size="sm" className="w-36" aria-label={gt`Format`}>
              <SelectValue>
                {(value: Format) => FORMATS.find((item) => item.value === value)?.label}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="start" alignItemWithTrigger={false}>
              {FORMATS.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          <label htmlFor={inputId} className="grid gap-1.5">
            <span className="font-medium text-foreground text-xs">
              <T>Path</T>
            </span>
            <Input
              id={inputId}
              dir="ltr"
              value={path}
              spellCheck={false}
              disabled={saving}
              onChange={(event) => setTyped(event.target.value)}
            />
          </label>
          {error !== null ? (
            <p role="alert" className="text-destructive-foreground text-xs">
              {error}
            </p>
          ) : replaces ? (
            <p role="status" className="text-warning-foreground text-xs">
              <T>This file exists. Saving replaces it.</T>
            </p>
          ) : null}
        </div>
      </DialogPanel>
      <DialogFooter>
        <Button variant="outline" size="sm" onClick={props.onDone} disabled={saving}>
          <T>Cancel</T>
        </Button>
        <Button type="submit" size="sm" disabled={saving || path.trim() === ""}>
          {replaces ? <T>Replace</T> : <T>Save</T>}
        </Button>
      </DialogFooter>
    </form>
  );
}
