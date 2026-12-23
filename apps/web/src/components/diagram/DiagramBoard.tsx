import { useAtomValue } from "@effect/atom-react";
import {
  discardDiagramEdits,
  editDiagram,
  pendingDiagramChanges,
  redoDiagramEdit,
  undoDiagramEdit,
} from "@t3tools/client-runtime/state/diagram-edits";
import type {
  DiagramChange,
  DiagramCodeRef,
  DiagramNodeKind,
  ThreadDiagram,
} from "@t3tools/contracts/diagram";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { layoutDiagram } from "@t3tools/shared/diagram/layout";
import { EMPTY_DIAGRAM, freshDiagramId } from "@t3tools/shared/diagram/model";
import { DIAGRAM_KIND_GROUPS, diagramNodeLook } from "@t3tools/shared/diagram/style";
import { diagramLink } from "@t3tools/shared/diagram/text";
import { freeDiagramPlace, toDiagramPoint } from "@t3tools/shared/diagram/view";
import { T, useGT } from "gt-react";
import {
  ArrowDownIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  GroupIcon,
  PlusIcon,
  Redo2Icon,
  Undo2Icon,
} from "lucide-react";
import { Fragment, type ReactNode, useState } from "react";

import { useComposerHandleContext } from "~/composerHandleContext";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { useRightPanelStore } from "~/rightPanelStore";
import {
  diagramsEnvironment,
  useDiagramAction,
  useDiagramEdits,
  useThreadDiagrams,
} from "~/state/diagrams";

import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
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
  /** Shows another diagram of the thread here: one inside a part, or the one around this. */
  readonly onOpen: (id: string) => void;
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
  const canvas = useDiagramCanvasView(layout, `${edits.version}:${spec.direction}`);
  const folder = useThreadFolder(threadRef);
  const act = useDiagramAction(threadRef.environmentId);
  const others = useThreadDiagrams(threadRef) ?? [];
  const outer = others.find((item) => item.id === diagram.inside?.diagram);
  const inside = new Map(
    others.flatMap((item) =>
      item.inside?.diagram === diagram.id ? [[item.inside.node, item] as const] : [],
    ),
  );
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
    const middle = toDiagramPoint(canvas.camera.view(), {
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

  /** Leaves `text` in the composer, for the user to finish and send. */
  const write = (text: string) => {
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
  const name = `“${diagram.title}” (${diagram.id}, v${diagram.version})`;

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
          ? `“${diagramLink(edge, node)}” (${edge.id})`
          : `“${group?.label ?? selection.id}” (${selection.id})`;
    write(`About ${parts} in the “${diagram.title}” diagram (${diagram.id}): `);
  };

  const askToDraw = () => {
    const part = outer?.spec.nodes.find((node) => node.id === diagram.inside?.node);
    write(
      outer === undefined || part === undefined
        ? `Draw this in the empty diagram ${name}: `
        : `Look at the code and draw what is inside “${part.label}” (${part.id}) of the diagram “${outer.title}” (${outer.id}). Put it in the empty diagram ${name}. `,
    );
  };

  /** The one selected part, once the server knows it. */
  const single = selection.kind === "nodes" && selection.ids.length === 1 ? selection.ids[0] : "";
  const part = diagram.spec.nodes.find((node) => node.id === single);

  const enter = async (id: string) => {
    const existing = inside.get(id);
    if (existing !== undefined) return props.onOpen(existing.id);
    const outcome = await act({
      action: "add",
      threadId: threadRef.threadId,
      title: spec.nodes.find((node) => node.id === id)?.label ?? id,
      spec: EMPTY_DIAGRAM,
      inside: { diagram: diagram.id, node: id },
    });
    if (!outcome.ok) {
      toastManager.add({
        type: "error",
        title: gt`Could not add the diagram`,
        description: outcome.error,
      });
    } else if (outcome.diagram !== null) props.onOpen(outcome.diagram.id);
  };

  const openCode = (ref: DiagramCodeRef) => {
    useRightPanelStore.getState().openFile(threadRef, ref.path, ref.line);
    props.onLeave?.();
  };

  const nextDirection = spec.direction === "LR" ? "TB" : "LR";
  const { version } = diagram;
  const links = {
    environmentId: threadRef.environmentId,
    folder,
    open: openCode,
    enter: (id: string) => void enter(id),
  };
  return (
    <DiagramCodeContext value={links}>
      <section
        aria-label={diagram.title}
        className="@container/diagram flex size-full min-h-0 flex-col overflow-hidden bg-background"
      >
        <header className="flex h-9 shrink-0 items-center gap-0.5 border-b px-2">
          {outer === undefined ? null : (
            <DiagramTool
              label={gt`Back to ${{ title: outer.title }}`}
              onClick={() => props.onOpen(outer.id)}
            >
              <ArrowLeftIcon />
            </DiagramTool>
          )}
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
                    {DIAGRAM_KIND_GROUPS.map((group, index) => (
                      <Fragment key={group.join()}>
                        {index === 0 ? null : <MenuSeparator />}
                        {group.map((kind) => {
                          const Icon = DIAGRAM_ICON_COMPONENTS[diagramNodeLook({ kind }).icon];
                          return (
                            <MenuItem key={kind} onClick={() => addNode(kind)}>
                              <Icon />
                              {kinds[kind]}
                            </MenuItem>
                          );
                        })}
                      </Fragment>
                    ))}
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
              onCompare={
                composerRef === null
                  ? undefined
                  : () =>
                      write(
                        `Compare the diagram ${name} with the code as it is now and update what no longer matches. `,
                      )
              }
            />
            {props.tools}
          </div>
        </header>
        <div ref={observeVisibleAnimation} className="relative min-h-0 flex-1">
          <DiagramCanvas
            spec={spec}
            nested={new Set(inside.keys())}
            layout={layout}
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
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3 text-muted-foreground text-sm">
              <p>
                <T>Nothing here yet. Add a part to start.</T>
              </p>
              {permitted && composerRef !== null ? (
                <span className="pointer-events-auto">
                  <Button size="sm" variant="outline" onClick={askToDraw}>
                    <T>Ask the agent to draw it</T>
                  </Button>
                </span>
              ) : null}
            </div>
          ) : null}
          {showsDetails ? (
            <DiagramDetails
              key={selection.kind === "nodes" ? selection.ids.join() : selection.id}
              elsewhere={underDetails(selection, layout, canvas.view, canvas.viewport)}
              spec={spec}
              selection={selection}
              inside={
                part === undefined
                  ? undefined
                  : (inside.get(part.id)?.title ?? (editable ? null : undefined))
              }
              editable={editable}
              actions={{
                onInside: () => void enter(single ?? ""),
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
