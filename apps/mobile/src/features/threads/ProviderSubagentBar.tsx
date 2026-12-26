import { toServerClock } from "@t3tools/client-runtime/clock";
import {
  formatProviderSubagentStatus,
  type ProviderSubagentStatus,
} from "@t3tools/client-runtime/state/thread-execution";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { isOrchestrationV2WorkActive } from "@t3tools/contracts/orchestrationV2";
import { useGT, useMessages } from "gt-react-native";
import { useState, type ReactNode } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { ProviderIcon } from "../../components/ProviderIcon";
import { Button } from "../../components/ui/Button";
import { NativeChildWorkSheet } from "./NativeChildWorkSheet";
import { ReadOnlyComposerBar } from "./ReadOnlyComposerBar";
import { useVisibleSecondClock } from "./use-visible-second-clock";

export function ProviderSubagentBar(props: {
  readonly provider: { readonly driver: string; readonly iconUrl?: string | undefined } | null;
  /** The named agent it runs as, such as Gentle AI's `gentle-ai-worker`. */
  readonly agentName: string | null;
  readonly modelLabel: string;
  readonly effortLabel: string | null;
  readonly environmentId: EnvironmentId;
  readonly status: ProviderSubagentStatus | null;
  readonly onOpenParent: (() => void) | null;
  /** Set for providers whose children T3 reads on demand instead of streaming. */
  readonly inspect: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId } | null;
  /** Controls a provider adds beside "Work" and "Open parent", such as Gentle's transcript. */
  readonly actions?: ReactNode;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [inspecting, setInspecting] = useState(false);
  const { status } = props;
  const live = status !== null && isOrchestrationV2WorkActive(status.status);
  const nowMs = toServerClock(props.environmentId, useVisibleSecondClock(live));
  const visibleStatus = formatProviderSubagentStatus(status, nowMs, messages);
  const statusLabel = live
    ? formatProviderSubagentStatus({ ...status, startedAt: null }, 0, messages)
    : visibleStatus;
  const modelLabel =
    props.effortLabel === null ? props.modelLabel : `${props.modelLabel}, ${props.effortLabel}`;
  const modelDescription =
    props.agentName === null
      ? modelLabel
      : gt`${{ model: modelLabel }} as ${{ agent: props.agentName }}`;

  return (
    <ReadOnlyComposerBar>
      <View
        accessible
        accessibilityLabel={gt`${{ modelDescription }} subagent, ${{ statusLabel }}. It runs on its own and cannot take messages.`}
        className="min-w-0 flex-1 gap-0.5"
      >
        <View className="min-w-0 flex-row items-center gap-1.5">
          {props.provider ? (
            <ProviderIcon
              iconUrl={props.provider.iconUrl}
              provider={props.provider.driver}
              size={16}
            />
          ) : null}
          {/* The agent's name stays whole; its model shrinks instead. */}
          <Text
            numberOfLines={1}
            className={
              props.agentName === null
                ? "min-w-0 shrink font-t3-bold text-sm text-foreground"
                : "min-w-0 shrink font-sans text-sm text-foreground-secondary"
            }
          >
            {props.modelLabel}
          </Text>
          {props.effortLabel === null ? null : (
            <Text
              numberOfLines={1}
              className="shrink-0 font-sans text-sm text-foreground-secondary"
            >
              {props.effortLabel}
            </Text>
          )}
          {props.agentName === null ? null : (
            <Text numberOfLines={1} className="shrink-0 font-t3-bold text-sm text-foreground">
              {props.agentName}
            </Text>
          )}
        </View>
        <Text
          numberOfLines={1}
          className="font-sans text-xs text-foreground-secondary"
          style={{ fontVariant: ["tabular-nums"] }}
        >
          {visibleStatus}
        </Text>
      </View>
      {props.inspect ? (
        <Button
          label={gt({ context: "noun, opens the subagent's work log" })`Work`}
          tone="secondary"
          onPress={() => setInspecting(true)}
        />
      ) : null}
      {props.actions}
      {props.onOpenParent ? (
        <Button label={gt`Open parent`} tone="secondary" onPress={props.onOpenParent} />
      ) : null}
      {props.inspect && inspecting ? (
        <NativeChildWorkSheet {...props.inspect} onClose={() => setInspecting(false)} />
      ) : null}
    </ReadOnlyComposerBar>
  );
}
