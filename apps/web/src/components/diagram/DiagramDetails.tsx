import {
  type DiagramChange,
  DiagramEdgeStyle,
  DiagramNodeKind,
  type DiagramSpec,
  DiagramStatus,
} from "@t3tools/contracts/diagram";
import { diagramLink } from "@t3tools/shared/diagram/text";
import { T, useGT } from "gt-react";
import { NetworkIcon, PlusIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { cn } from "~/lib/utils";

import { Button } from "../ui/button";
import { DraftInput } from "../ui/draft-input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { DiagramCodeButton } from "./DiagramCodeLink";
import { useDiagramWords, usePartCount } from "./diagramLook";
import type { DiagramSelection } from "./diagramSelection";

function Field(props: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="grid grid-cols-[4.75rem_minmax(0,1fr)] items-center gap-2">
      <span className="truncate text-muted-foreground text-xs">{props.label}</span>
      {props.children}
    </div>
  );
}

const NONE = "";

function Choice<Value extends string>(props: {
  readonly label: string;
  readonly value: Value | typeof NONE;
  readonly options: ReadonlyArray<{ readonly value: Value | typeof NONE; readonly label: string }>;
  readonly editable: boolean;
  readonly onChange: (value: Value | typeof NONE) => void;
}) {
  const current = props.options.find((option) => option.value === props.value)?.label ?? "";
  return (
    <Field label={props.label}>
      {props.editable ? (
        <Select<string>
          value={props.value}
          onValueChange={(value) => {
            const next = props.options.find((option) => option.value === value);
            if (next !== undefined && next.value !== props.value) props.onChange(next.value);
          }}
        >
          <SelectTrigger size="compact" className="w-full min-w-0" aria-label={props.label}>
            <SelectValue>{current}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {props.options.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      ) : (
        <span dir="auto" className="truncate text-xs">
          {current}
        </span>
      )}
    </Field>
  );
}

function TextField(props: {
  readonly label: string;
  readonly value: string | undefined;
  readonly editable: boolean;
  readonly maxLength: number;
  readonly onCommit: (value: string | null) => void;
}) {
  if (!props.editable && props.value === undefined) return null;
  return (
    <Field label={props.label}>
      {props.editable ? (
        <DraftInput
          size="compact"
          aria-label={props.label}
          maxLength={props.maxLength}
          value={props.value ?? ""}
          onCommit={(value) => props.onCommit(value.trim() === "" ? null : value)}
        />
      ) : (
        <span dir="auto" className="line-clamp-4 text-xs">
          {props.value}
        </span>
      )}
    </Field>
  );
}

export interface DiagramDetailsActions {
  readonly onEdit: (changes: ReadonlyArray<DiagramChange>) => void;
  readonly onRename: () => void;
  readonly onGroup: () => void;
  readonly onRemove: () => void;
  /** Shows the diagram inside the selected part, a new blank one where there is none. */
  readonly onInside: () => void;
  /** Absent where there is no composer to write in. */
  readonly onAsk: (() => void) | undefined;
}

/** What is selected: its fields to edit, and what can be done with it. */
export function DiagramDetails(props: {
  readonly spec: DiagramSpec;
  readonly selection: DiagramSelection;
  /** What is inside the selected part: a diagram's title, or `null` where one may be added. */
  readonly inside: string | null | undefined;
  readonly editable: boolean;
  readonly actions: DiagramDetailsActions;
  /** Opens at the top or left, because the part is where these would cover it. */
  readonly elsewhere: boolean;
}) {
  const { spec, selection, editable, actions } = props;
  /** Decided once per selection: moving the part or the canvas must not make these jump. */
  const [elsewhere] = useState(props.elsewhere);
  const gt = useGT();
  const words = useDiagramWords();
  const parts = usePartCount();
  const named = <Value extends string>(
    values: ReadonlyArray<Value>,
    names: Readonly<Record<Value, string>>,
  ) => values.map((value) => ({ value, label: names[value] }));

  const ask =
    actions.onAsk === undefined ? null : (
      <Button size="xs" variant="outline" onClick={actions.onAsk}>
        <T>Ask about this</T>
      </Button>
    );
  const rename = editable ? (
    <Button size="xs" variant="outline" onClick={actions.onRename}>
      <T>Rename</T>
    </Button>
  ) : null;
  const remove = (label: ReactNode) =>
    editable ? (
      <Button size="xs" variant="ghost-destructive" onClick={actions.onRemove}>
        {label}
      </Button>
    ) : null;

  const panel = (title: string, fields: ReactNode, buttons: ReactNode) => (
    <section
      aria-label={gt`Selected part`}
      className={cn(
        "absolute inset-x-2 z-10 flex max-h-[calc(50%-0.5rem)] flex-col gap-2 overflow-y-auto overscroll-contain rounded-lg border bg-popover p-3 text-popover-foreground shadow-lg/5 @xl/diagram:inset-x-auto @xl/diagram:top-2 @xl/diagram:bottom-auto @xl/diagram:max-h-[min(20rem,calc(100%-1rem))] @xl/diagram:w-[260px]",
        elsewhere ? "top-2 @xl/diagram:left-2" : "bottom-2 @xl/diagram:right-2",
      )}
    >
      <h3 dir="auto" className="shrink-0 truncate font-medium text-sm">
        {title}
      </h3>
      {fields}
      <div className="flex flex-wrap gap-1.5 pt-1">{buttons}</div>
    </section>
  );

  if (selection.kind === "edge") {
    const edge = spec.edges.find((item) => item.id === selection.id);
    if (edge === undefined) return null;
    const label = (id: string) => spec.nodes.find((node) => node.id === id)?.label ?? id;
    return panel(
      diagramLink(edge, label),
      <>
        <Choice
          label={gt`Style`}
          value={edge.style}
          options={named(DiagramEdgeStyle.literals, words.stylesIn(spec))}
          editable={editable}
          onChange={(style) => {
            if (style !== NONE) actions.onEdit([{ op: "update_edge", edge: edge.id, style }]);
          }}
        />
        <TextField
          key={edge.id}
          label={gt`Label`}
          value={edge.label}
          editable={editable}
          maxLength={80}
          onCommit={(text) => actions.onEdit([{ op: "update_edge", edge: edge.id, label: text }])}
        />
      </>,
      <>
        {ask}
        {remove(<T>Delete</T>)}
      </>,
    );
  }

  if (selection.kind === "group") {
    const group = spec.groups.find((item) => item.id === selection.id);
    if (group === undefined) return null;
    const count = spec.nodes.filter((node) => node.group === group.id).length;
    return panel(
      group.label,
      <>
        <p className="text-muted-foreground text-xs">{parts(count)}</p>
        <TextField
          key={group.id}
          label={gt`Description`}
          value={group.description}
          editable={editable}
          maxLength={1000}
          onCommit={(description) =>
            actions.onEdit([{ op: "update_group", group: group.id, description }])
          }
        />
      </>,
      <>
        {rename}
        {ask}
        {remove(<T>Ungroup</T>)}
      </>,
    );
  }

  const nodes = spec.nodes.filter((node) => selection.ids.includes(node.id));
  const [node, ...others] = nodes;
  if (node === undefined) return null;
  if (others.length > 0) {
    return panel(
      parts(nodes.length),
      <p dir="auto" className="line-clamp-4 text-muted-foreground text-xs">
        {nodes.map((item) => item.label).join(", ")}
      </p>,
      <>
        {editable ? (
          <Button size="xs" variant="outline" onClick={actions.onGroup}>
            <T>Group</T>
          </Button>
        ) : null}
        {ask}
        {remove(<T>Delete</T>)}
      </>,
    );
  }

  const patch = (fields: Omit<Extract<DiagramChange, { op: "update_node" }>, "op" | "node">) =>
    actions.onEdit([{ op: "update_node", node: node.id, ...fields }]);
  return panel(
    node.label,
    <>
      <Choice
        label={gt`Kind`}
        value={node.kind}
        options={named(DiagramNodeKind.literals, words.kinds)}
        editable={editable}
        onChange={(kind) => {
          if (kind !== NONE) patch({ kind });
        }}
      />
      <Choice
        label={gt`Status`}
        value={node.status ?? NONE}
        options={[
          { value: NONE, label: gt`None` },
          ...named(DiagramStatus.literals, words.statuses),
        ]}
        editable={editable}
        onChange={(status) => patch({ status: status === NONE ? null : status })}
      />
      {spec.groups.length === 0 ? null : (
        <Choice<string>
          label={gt`Group`}
          value={node.group ?? NONE}
          options={[
            { value: NONE, label: gt`None` },
            ...spec.groups.map((group) => ({ value: group.id, label: group.label })),
          ]}
          editable={editable}
          onChange={(group) => patch({ group: group === NONE ? null : group })}
        />
      )}
      <TextField
        key={`${node.id}:tech`}
        label={gt`Tech`}
        value={node.tech}
        editable={editable}
        maxLength={80}
        onCommit={(tech) => patch({ tech })}
      />
      <TextField
        key={`${node.id}:description`}
        label={gt`Description`}
        value={node.description}
        editable={editable}
        maxLength={1000}
        onCommit={(description) => patch({ description })}
      />
      {props.inside === undefined ? null : (
        <Field label={gt`Inside`}>
          <Button size="xs" variant="outline" onClick={actions.onInside}>
            {props.inside === null ? <PlusIcon /> : <NetworkIcon />}
            <span dir="auto" className="truncate">
              {props.inside ?? gt`Add a diagram`}
            </span>
          </Button>
        </Field>
      )}
      {node.ref === undefined ? null : (
        <Field label={gt`Code`}>
          <DiagramCodeButton codeRef={node.ref} />
        </Field>
      )}
    </>,
    <>
      {rename}
      {editable && node.group === undefined ? (
        <Button size="xs" variant="outline" onClick={actions.onGroup}>
          <T>New group</T>
        </Button>
      ) : null}
      {ask}
      {remove(<T>Delete</T>)}
    </>,
  );
}
