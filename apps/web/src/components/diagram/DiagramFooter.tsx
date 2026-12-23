import type { DiagramEdits } from "@t3tools/client-runtime/state/diagram-edits";
import { DIAGRAM_LIMITS } from "@t3tools/contracts/diagram";
import { part, plural, T, useGT } from "gt-react";
import { CheckIcon, MessageSquarePlusIcon, SendIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";

/** What waits to go to the agent, and how the last send went. */
export function DiagramFooter(props: {
  readonly edits: DiagramEdits;
  readonly pending: number;
  /** The user added this diagram and the agent has not heard of it. */
  readonly unseen: boolean;
  readonly locked: boolean;
  readonly onDiscard: () => void;
  /** Resolves to whether the agent got it. */
  readonly onSend: (note: string) => Promise<boolean>;
}) {
  const { edits, pending } = props;
  const gt = useGT();
  /** `null` until the user asks for a note. */
  const [note, setNote] = useState<string | null>(null);
  const { send, refused, dropped } = edits;
  const sending = send.status === "sending";
  const waiting = pending > 0 || (props.unseen && send.status !== "sent");

  const submit = async () => {
    if (await props.onSend(note ?? "")) setNote(null);
  };

  if (refused !== undefined) {
    return (
      <Bar>
        <p role="alert" className="min-w-0 truncate text-destructive-foreground text-xs">
          {refused}
        </p>
      </Bar>
    );
  }
  if (!waiting && !sending) {
    return (
      <Bar>
        {send.status === "sent" ? (
          <p role="status" className="flex items-center gap-1.5 text-success-foreground text-xs">
            <CheckIcon className="size-3.5" />
            <T>Sent to the agent</T>
          </p>
        ) : (
          <p className="min-w-0 truncate text-muted-foreground text-xs">
            {dropped > 0
              ? gt`${plural(
                  { dropped },
                  {
                    one: part`${{ dropped }} of your changes no longer fits the agent's new version.`,
                    other: part`${{ dropped }} of your changes no longer fit the agent's new version.`,
                  },
                )}`
              : props.locked
                ? gt`Locked: look around, or unlock to edit.`
                : gt`Drag to move, double-click to rename, drag from a handle to connect.`}
          </p>
        )}
      </Bar>
    );
  }
  return (
    <Bar>
      <span className="shrink-0 whitespace-nowrap font-medium text-xs tabular-nums">
        {pending === 0
          ? gt`New diagram`
          : gt`${plural(
              { pending },
              {
                one: part`${{ pending }} change`,
                other: part`${{ pending }} changes`,
              },
            )}`}
      </span>
      {send.status === "failed" ? (
        <p role="alert" className="min-w-40 flex-1 text-destructive-foreground text-xs">
          <span className="line-clamp-2">{send.error}</span>
        </p>
      ) : note === null ? (
        <Button size="xs" variant="ghost-muted" disabled={sending} onClick={() => setNote("")}>
          <MessageSquarePlusIcon />
          <T>Add a note</T>
        </Button>
      ) : (
        <div className="min-w-40 flex-1">
          <Input
            autoFocus
            size="compact"
            aria-label={gt`Note for the agent`}
            placeholder={gt`Note for the agent`}
            maxLength={DIAGRAM_LIMITS.note}
            value={note}
            disabled={sending}
            onChange={(event) => setNote(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Enter") void submit();
              if (event.key === "Escape") {
                event.stopPropagation();
                setNote(null);
              }
            }}
          />
        </div>
      )}
      <div className="ms-auto flex shrink-0 items-center gap-1.5">
        {pending === 0 ? null : (
          <Button size="xs" variant="ghost-muted" disabled={sending} onClick={props.onDiscard}>
            <T>Discard</T>
          </Button>
        )}
        <Button size="xs" disabled={sending} onClick={() => void submit()}>
          {sending ? <Spinner /> : <SendIcon />}
          {send.status === "failed" ? <T>Retry</T> : <T>Send to agent</T>}
        </Button>
      </div>
    </Bar>
  );
}

function Bar(props: { readonly children: React.ReactNode }) {
  return (
    <footer className="flex min-h-[38px] shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-t px-3 py-1">
      {props.children}
    </footer>
  );
}
