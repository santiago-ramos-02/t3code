import { useAtomValue } from "@effect/atom-react";
import {
  DIAGRAM_LIMITS,
  type DiagramSpec,
  type DiagramTemplate,
  type ThreadDiagram,
} from "@t3tools/contracts/diagram";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { EMPTY_DIAGRAM, freshDiagramName } from "@t3tools/shared/diagram/model";
import { T, useGT } from "gt-react";
import { PencilIcon, Trash2Icon, NetworkIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { ensureLocalApi } from "~/localApi";
import { useRightPanelStore } from "~/rightPanelStore";
import {
  diagramsEnvironment,
  useDiagramAction,
  useDiagramTemplates,
  useThreadDiagrams,
} from "~/state/diagrams";

import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { ScrollArea } from "../ui/scroll-area";
import { toastManager } from "../ui/toast";
import { DiagramTool } from "./DiagramControls";
import { usePartCount } from "./diagramLook";

function Section(props: { readonly title: string; readonly children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="font-medium text-sm">{props.title}</h3>
      {props.children}
    </section>
  );
}

function TemplateRow(props: {
  readonly template: DiagramTemplate;
  readonly editable: boolean;
  readonly onUse: () => void;
  readonly onRename: (name: string) => void;
  readonly onDelete: () => void;
}) {
  const { template, editable } = props;
  const { name } = template;
  const gt = useGT();
  const parts = usePartCount();
  const [draft, setDraft] = useState<string | null>(null);
  if (draft !== null) {
    return (
      <form
        className="flex items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          const next = draft.trim();
          if (next !== "" && next !== name) props.onRename(next);
          setDraft(null);
        }}
      >
        <Input
          autoFocus
          size="sm"
          aria-label={gt`Template name`}
          maxLength={DIAGRAM_LIMITS.label}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") setDraft(null);
          }}
        />
        <Button type="submit" size="sm" variant="outline">
          <T>Rename</T>
        </Button>
      </form>
    );
  }
  return (
    <div className="flex min-h-8 items-center gap-1">
      <span dir="auto" className="min-w-0 truncate text-sm">
        {name}
      </span>
      <span className="shrink-0 ps-1 text-muted-foreground text-xs">
        {parts(template.spec.nodes.length)}
      </span>
      {editable ? (
        <div className="ms-auto flex shrink-0 items-center gap-0.5">
          <DiagramTool label={gt`Rename template`} onClick={() => setDraft(name)}>
            <PencilIcon />
          </DiagramTool>
          <DiagramTool label={gt`Delete template`} onClick={props.onDelete}>
            <Trash2Icon />
          </DiagramTool>
          <Button size="xs" variant="outline" onClick={props.onUse}>
            <T>Use</T>
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** The thread's diagrams, and the two ways a user starts one: blank or from a template. */
export function DiagramsPanel(props: { readonly threadRef: ScopedThreadRef }) {
  const { threadRef } = props;
  const gt = useGT();
  const parts = usePartCount();
  const diagrams = useThreadDiagrams(threadRef);
  const templates = useDiagramTemplates(threadRef.environmentId);
  const act = useDiagramAction(threadRef.environmentId);
  const editable = useAtomValue(diagramsEnvironment.act.permissionAtom(threadRef.environmentId));
  const [title, setTitle] = useState("");

  const place = ({ inside }: ThreadDiagram) => {
    const outer = diagrams?.find((item) => item.id === inside?.diagram);
    return outer === undefined ? null : gt`inside ${{ title: outer.title }} · `;
  };

  const failed = (what: string, why: string) =>
    toastManager.add({ type: "error", title: what, description: why });

  const add = async (name: string, spec: DiagramSpec) => {
    const outcome = await act({
      action: "add",
      threadId: threadRef.threadId,
      title: name,
      spec,
    });
    if (!outcome.ok) return failed(gt`Could not add the diagram`, outcome.error);
    if (outcome.diagram === null) return;
    setTitle("");
    useRightPanelStore.getState().openDiagram(threadRef, outcome.diagram);
  };

  const rename = async (template: DiagramTemplate, next: string) => {
    const others = templates.filter((item) => item.name !== template.name);
    const outcome = await act({
      action: "save_template",
      name: freshDiagramName(
        next,
        others.map((item) => item.name),
      ),
      spec: template.spec,
      replaces: template.name,
    });
    if (!outcome.ok) failed(gt`Could not rename the template`, outcome.error);
  };

  const remove = async ({ name }: DiagramTemplate) => {
    const confirmed = await ensureLocalApi().dialogs.confirm(
      gt`Delete the template “${{ name }}”? Diagrams made from it stay.`,
      { variant: "destructive" },
    );
    if (!confirmed) return;
    const outcome = await act({ action: "delete_template", name });
    if (!outcome.ok) failed(gt`Could not delete the template`, outcome.error);
  };

  return (
    <ScrollArea className="h-full min-h-0">
      <div className="flex flex-col gap-6 p-4">
        <Section title={gt`In this thread`}>
          {diagrams === undefined || diagrams.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              <T>
                No diagrams yet. Ask the agent to draw how something fits together, or start one
                below.
              </T>
            </p>
          ) : (
            <ul className="flex flex-col">
              {diagrams.map((diagram) => (
                <li key={diagram.id}>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="w-full justify-start"
                    onClick={() => useRightPanelStore.getState().openDiagram(threadRef, diagram)}
                  >
                    <NetworkIcon />
                    <span dir="auto" className="min-w-0 truncate">
                      {diagram.title}
                    </span>
                    <span className="ms-auto max-w-1/2 shrink-0 truncate font-normal text-muted-foreground text-xs">
                      {place(diagram)}
                      {parts(diagram.spec.nodes.length)}
                    </span>
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </Section>
        {editable ? (
          <Section title={gt`Start a diagram`}>
            <form
              className="flex items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                void add(title.trim() === "" ? gt`New diagram` : title.trim(), EMPTY_DIAGRAM);
              }}
            >
              <Input
                size="sm"
                aria-label={gt`Diagram name`}
                placeholder={gt`Name, such as Checkout`}
                maxLength={DIAGRAM_LIMITS.label}
                value={title}
                onChange={(event) => setTitle(event.target.value)}
              />
              <Button type="submit" size="sm">
                <T>Blank diagram</T>
              </Button>
            </form>
          </Section>
        ) : null}
        <Section title={gt`Templates`}>
          {templates.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              <T>Save any diagram as a template from its menu to start others from it.</T>
            </p>
          ) : (
            <ul className="flex flex-col gap-1">
              {templates.map((template) => (
                <li key={template.name}>
                  <TemplateRow
                    template={template}
                    editable={editable}
                    onUse={() => void add(template.name, template.spec)}
                    onRename={(name) => void rename(template, name)}
                    onDelete={() => void remove(template)}
                  />
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>
    </ScrollArea>
  );
}
