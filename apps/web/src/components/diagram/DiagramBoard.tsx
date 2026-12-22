import { useAtomValue } from "@effect/atom-react";
import {
  discardDiagramEdits,
  editDiagram,
  pendingDiagramChanges,
  redoDiagramEdit,
  undoDiagramEdit,
} from "@t3tools/client-runtime/state/diagram-edits";
import {
  type DiagramChange,
  type DiagramCodeRef,
  DiagramNodeKind,
  type ScopedThreadRef,
  type ThreadDiagram,
} from "@t3tools/contracts";
import { layoutDiagram } from "@t3tools/shared/diagram/layout";
import { freshDiagramId } from "@t3tools/shared/diagram/model";
import { diagramNodeLook } from "@t3tools/shared/diagram/style";
import { freeDiagramPlace, toDiagramPoint } from "@t3tools/shared/diagram/view";
import { T, useGT } from "gt-react";
import {
  ArrowDownIcon,
  ArrowRightIcon,
  GroupIcon,
  PlusIcon,
  Redo2Icon,
  Undo2Icon,
} from "lucide-react";
import { type ReactNode, useState } from "react";

import { useComposerHandleContext } from "~/composerHandleContext";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { useRightPanelStore } from "~/rightPanelStore";
import { diagramsEnvironment, useDiagramEdits } from "~/state/diagrams";

import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { toastManager } from "../ui/toast";
import { DiagramCanvas, renameOf } from "./DiagramCanvas";
import { DiagramTool } from "./DiagramControls";
import { DiagramDetails } from "./DiagramDetails";
import { DiagramFooter } from "./DiagramFooter";
import { DiagramMenu } from "./DiagramMenu";
import { DiagramCodeContext } from "./DiagramCodeLink";
import { DIAGRAM_ICON_COMPONENTS } from "./diagramIcons";
import { useDiagramWords } from "./diagramLook";
import {
  type DiagramRename,
  type DiagramSelection,
  existingSelection,
  isNothing,
  NOTHING_SELECTED,
  underDetails,
} from "./diagramSelection";
import { useDiagramCanvasView } from "./useDiagramCanvasView";
import { useThreadFolder } from "./useThreadFolder";

/** One diagram to look at and edit, with the edits waiting to go to the agent. */
export function DiagramBoard(props: {
  readonly threadRef: ScopedThreadRef;
  readonly diagram: ThreadDiagram;
  /** In the conversation the wheel scrolls the page; everywhere else it moves the canvas. */
  readonly inConversation: boolean;
  /** Buttons at the end of the header, for where the diagram is shown. */
  readonly tools: ReactNode;
  /** Runs when an action moves on to the composer or a file, which a dialog would cover. */
  readonly onLeave?: (() => void) | undefined;
}) {
  const { threadRef, diagram } = props;
  const gt = useGT();
  const { kinds } = useDiagramWords();
  const composerRef = useComposerHandleContext();
  const permitted = useAtomValue(diagramsEnvironment.act.permissionAtom(threadRef.environmentId));
  const { edits, change, send } = useDiagramEdits(threadRef, diagram);
  const spec = edits.working;
  const layout = layoutDiagram(spec);
  const canvas = useDiagramCanvasView(layout);
  const folder = useThreadFolder(threadRef);
  const [locked, setLocked] = useState(false);
  const [picked, setPicked] = useState<DiagramSelection>(NOTHING_SELECTED);
  const [renaming, setRenaming] = useState<DiagramRename | null>(null);
  const selection = existingSelection(picked, spec);
  const editable = permitted && !locked;
  const showsDetails = !isNothing(selection) && renaming === null;

  const edit = (changes: ReadonlyArray<DiagramChange>) => {
    if (changes.length === 0) return;
    canvas.holdView();
    change((current) => editDiagram(current, changes));
  };

  const addNode = (kind: DiagramNodeKind) => {
    const label = kinds[kind];
    const id = freshDiagramId(label, kind, spec.nodes);
    const group = selection.kind === "group" ? selection.id : undefined;
    const middle = toDiagramPoint(canvas.view, {
      x: canvas.viewport.w / 2,
      y: canvas.viewport.h / 2,
    });
    const node = { id, label, kind };
    const place = group === undefined ? freeDiagramPlace(spec, node, middle) : { group };
    edit([{ op: "add_node", node: { ...node, ...place } }]);
    setPicked({ kind: "nodes", ids: [id] });
    setRenaming({ kind: "node", id });
  };

  const groupSelected = () => {
    if (selection.kind !== "nodes" || selection.ids.length === 0) return;
    const label = gt`New group`;
    const id = freshDiagramId(label, "group", spec.groups);
    edit([
      { op: "add_group", group: { id, label } },
      ...selection.ids.map((node) => ({ op: "update_node", node, group: id }) as const),
    ]);
    setPicked({ kind: "group", id });
    setRenaming({ kind: "group", id });
  };

  const removeSelected = () => {
    edit(
      selection.kind === "nodes"
        ? selection.ids.map((node) => ({ op: "remove_node", node }) as const)
        : selection.kind === "edge"
          ? [{ op: "remove_edge", edge: selection.id }]
          : [{ op: "remove_group", group: selection.id }],
    );
    setPicked(NOTHING_SELECTED);
  };

  const askAbout = () => {
    const node = (id: string) => spec.nodes.find((item) => item.id === id)?.label ?? id;
    const edge =
      selection.kind === "edge" ? spec.edges.find((item) => item.id === selection.id) : undefined;
    const group =
      selection.kind === "group" ? spec.groups.find((item) => item.id === selection.id) : undefined;
    const parts =
      selection.kind === "nodes"
        ? selection.ids.map((id) => `“${node(id)}” (${id})`).join(", ")
        : edge !== undefined
          ? `“${node(edge.from)} → ${node(edge.to)}” (${edge.id})`
          : `“${group?.label ?? selection.id}” (${selection.id})`;
    const text = `About ${parts} in the “${diagram.title}” diagram (${diagram.id}): `;
    const composer = composerRef?.current;
    if (composer?.insertTextAtEnd(text, { ensureLeadingBoundary: true }) !== true) {
      toastManager.add({
        type: "error",
        title: gt`Unable to add to chat`,
        description: gt`The chat isn't ready to accept input right now.`,
      });
      return;
    }
    composer.focusAtEnd();
    props.onLeave?.();
  };

  const openCode = (ref: DiagramCodeRef) => {
    useRightPanelStore.getState().openFile(threadRef, ref.path, ref.line);
    props.onLeave?.();
  };

  const nextDirection = spec.direction === "LR" ? "TB" : "LR";
  const { version } = diagram;
  return (
    <DiagramCodeContext value={{ environmentId: threadRef.environmentId, folder, open: openCode }}>
      <section
        aria-label={diagram.title}
        className="@container/diagram flex size-full min-h-0 flex-col overflow-hidden bg-background"
      >
        <header className="flex h-9 shrink-0 items-center gap-0.5 border-b px-2">
          <h2 dir="auto" className="min-w-0 truncate ps-1 font-medium text-sm">
            {diagram.title}
          </h2>
          <span className="shrink-0 px-1.5 text-muted-foreground text-xs tabular-nums">
            {gt`v${{ version }}`}
          </span>
          <div className="ms-auto flex shrink-0 items-center gap-0.5">
            {editable ? (
              <>
                <Menu>
                  <MenuTrigger
                    render={
                      <Button aria-label={gt`Add a part`} size="icon-xs" variant="ghost-muted" />
                    }
                  >
                    <PlusIcon />
                  </MenuTrigger>
                  <MenuPopup align="end">
                    {DiagramNodeKind.literals.map((kind) => {
                      const Icon = DIAGRAM_ICON_COMPONENTS[diagramNodeLook({ kind }).icon];
                      return (
                        <MenuItem key={kind} onClick={() => addNode(kind)}>
                          <Icon />
                          {kinds[kind]}
                        </MenuItem>
                      );
                    })}
                  </MenuPopup>
                </Menu>
                <DiagramTool
                  label={gt`Group the selected parts`}
                  disabled={selection.kind !== "nodes" || isNothing(selection)}
                  onClick={groupSelected}
                >
                  <GroupIcon />
                </DiagramTool>
                <DiagramTool
                  label={
                    nextDirection === "TB" ? gt`Lay out top to bottom` : gt`Lay out left to right`
                  }
                  onClick={() => edit([{ op: "set_direction", direction: nextDirection }])}
                >
                  {nextDirection === "TB" ? <ArrowDownIcon /> : <ArrowRightIcon />}
                </DiagramTool>
                <DiagramTool
                  label={gt`Undo`}
                  disabled={edits.undo.length === 0}
                  onClick={() => change(undoDiagramEdit)}
                >
                  <Undo2Icon />
                </DiagramTool>
                <DiagramTool
                  label={gt`Redo`}
                  disabled={edits.redo.length === 0}
                  onClick={() => change(redoDiagramEdit)}
                >
                  <Redo2Icon />
                </DiagramTool>
              </>
            ) : null}
            <DiagramMenu
              threadRef={threadRef}
              diagram={diagram}
              spec={spec}
              permitted={permitted}
              onDocument={() => void send("", true)}
            />
            {props.tools}
          </div>
        </header>
        <div ref={observeVisibleAnimation} className="relative min-h-0 flex-1">
          <DiagramCanvas
            spec={spec}
            layout={layout}
            revision={`${edits.version}:${spec.direction}`}
            canvas={canvas}
            editable={editable}
            locked={locked}
            onLockedChange={permitted ? setLocked : undefined}
            wheelPans={!props.inConversation}
            selection={selection}
            onSelect={setPicked}
            renaming={renaming}
            onRename={setRenaming}
            onEdit={edit}
            onRemove={removeSelected}
            onUndo={() => change(undoDiagramEdit)}
            onRedo={() => change(redoDiagramEdit)}
            crowded={showsDetails}
            label={diagram.title}
          />
          {spec.nodes.length === 0 ? (
            <p className="pointer-events-none absolute inset-0 flex items-center justify-center text-muted-foreground text-sm">
              <T>Nothing here yet. Add a part to start.</T>
            </p>
          ) : null}
          {showsDetails ? (
            <DiagramDetails
              key={selection.kind === "nodes" ? selection.ids.join() : selection.id}
              elsewhere={underDetails(selection, layout, canvas.view, canvas.viewport)}
              spec={spec}
              selection={selection}
              editable={editable}
              actions={{
                onEdit: edit,
                onRename: () => setRenaming(renameOf(selection)),
                onGroup: groupSelected,
                onRemove: removeSelected,
                onAsk: composerRef === null ? undefined : askAbout,
              }}
            />
          ) : null}
        </div>
        {permitted ? (
          <DiagramFooter
            edits={edits}
            pending={pendingDiagramChanges(edits).length}
            unseen={diagram.updatedBy === "user" && version === 1 && diagram.spec.nodes.length > 0}
            locked={locked}
            onDiscard={() => change(discardDiagramEdits)}
            onSend={send}
          />
        ) : null}
      </section>
    </DiagramCodeContext>
  );
}
