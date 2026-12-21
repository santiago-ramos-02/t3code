import {
  canStopGentleJob,
  deriveGentleSubagentBarTarget,
  deriveGentleSubagentControls,
  gentleDesktopErrorMessage,
  gentleStopProgressAfterCancel,
  keyGentleThreadItems,
  readGentleCancelledAgent,
  type GentleStopProgress,
  type GentleSubagentBarTarget,
  type GentleSubagentProjection,
} from "@t3tools/client-runtime/state/gentle-desktop-agents";
import type {
  EnvironmentId,
  GentleDesktopJob,
  GentleDesktopSubagentThreadItem,
} from "@t3tools/contracts";
import { T, useGT, useMessages, Var } from "gt-react-native";
import { useRef, useState } from "react";
import { Alert, ScrollView, View, type ScrollViewInstance } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../../../components/ui/AppText";
import { Button } from "../../../../components/ui/Button";
import { IconButton } from "../../../../components/ui/IconButton";
import { Sheet } from "../../../../components/ui/Sheet";
import { useGentleDesktopState } from "../../../../state/gentleDesktop";
import {
  useGentleCall,
  useGentleJobOutput,
  useGentleSubagentTranscript,
} from "./useGentleAgentReads";

type SheetView = "transcript" | "jobs";

/**
 * What a Gentle subagent's thread offers beside "Open parent": a sheet with its live transcript,
 * a Stop while it is queued or running, and the session's background jobs with their output.
 * Nothing renders for any other thread, or for a session whose Gentle Shell lacks the methods.
 */
export function GentleSubagentActions(props: {
  readonly environmentId: EnvironmentId;
  readonly projection: GentleSubagentProjection | null;
}) {
  const target = props.projection === null ? null : deriveGentleSubagentBarTarget(props.projection);
  return target === null ? null : (
    <GentleSubagentControls environmentId={props.environmentId} target={target} />
  );
}

function GentleSubagentControls(props: {
  readonly environmentId: EnvironmentId;
  readonly target: GentleSubagentBarTarget;
}) {
  const { environmentId, target } = props;
  const gt = useGT();
  const m = useMessages();
  const state = useGentleDesktopState({
    environmentId,
    threadId: target.rootThreadId,
    enabled: true,
  });
  const call = useGentleCall(environmentId, target.rootThreadId);
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<SheetView>("transcript");
  const [stop, setStop] = useState<GentleStopProgress>("idle");
  const controls = deriveGentleSubagentControls({ state, target, stop });
  const { canReadTranscript, stoppable, canReadJobs } = controls;
  // A thread with no transcript to read (the group of a turn's subagents) opens on its jobs.
  const shown: SheetView =
    canReadTranscript && (view === "transcript" || !canReadJobs) ? "transcript" : "jobs";

  const requestStop = async () => {
    if (target.agentId === null) return;
    setStop("stopping");
    const settled = await call({ method: "cancel_subagent", params: { id: target.agentId } });
    if (settled.kind === "answered") {
      setStop(gentleStopProgressAfterCancel(readGentleCancelledAgent(settled.result)));
    } else if (settled.kind === "failed") {
      setStop("idle");
      Alert.alert(gt`Could not stop the subagent`, gentleDesktopErrorMessage(settled.error, m));
    }
  };

  if (!canReadTranscript && !stoppable && !canReadJobs) return null;
  return (
    <>
      {/* An icon, so the bar's whole agent name still fits beside "Open parent" on a phone. */}
      <IconButton
        accessibilityLabel={canReadTranscript ? gt`Transcript` : gt`Jobs`}
        icon={canReadTranscript ? "doc.text" : "server.rack"}
        variant="tonal"
        onPress={() => setOpen(true)}
      />
      {open ? (
        <Sheet
          title={shown === "transcript" ? gt`Subagent` : gt`Background jobs`}
          onClose={() => setOpen(false)}
        >
          <GentleSheetBody
            environmentId={environmentId}
            target={target}
            controls={controls}
            shown={shown}
            onShow={setView}
            onStop={() => void requestStop()}
          />
        </Sheet>
      ) : null}
    </>
  );
}

function GentleSheetBody(props: {
  readonly environmentId: EnvironmentId;
  readonly target: GentleSubagentBarTarget;
  readonly controls: ReturnType<typeof deriveGentleSubagentControls>;
  readonly shown: SheetView;
  readonly onShow: (view: SheetView) => void;
  readonly onStop: () => void;
}) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const { controls, target, shown } = props;
  const scroller = useRef<ScrollViewInstance>(null);
  const pinned = useRef(true);
  return (
    <ScrollView
      ref={scroller}
      contentInsetAdjustmentBehavior="automatic"
      scrollEventThrottle={100}
      onScroll={({ nativeEvent }) => {
        const { contentOffset, contentSize, layoutMeasurement } = nativeEvent;
        pinned.current = contentSize.height - contentOffset.y - layoutMeasurement.height < 48;
      }}
      // A live transcript stays on its newest item until the reader scrolls up.
      onContentSizeChange={() => {
        if (shown === "transcript" && pinned.current)
          scroller.current?.scrollToEnd({ animated: false });
      }}
      contentContainerStyle={{
        gap: 16,
        paddingHorizontal: 20,
        paddingTop: 12,
        paddingBottom: Math.max(20, insets.bottom),
      }}
    >
      {controls.canReadTranscript && controls.canReadJobs ? (
        <View className="flex-row gap-2">
          <Button
            label={gt`Transcript`}
            size="compact"
            tone={shown === "transcript" ? "primary" : "secondary"}
            onPress={() => props.onShow("transcript")}
          />
          <Button
            label={gt`Jobs`}
            size="compact"
            tone={shown === "jobs" ? "primary" : "secondary"}
            onPress={() => props.onShow("jobs")}
          />
        </View>
      ) : null}
      {shown === "transcript" && target.agentId !== null ? (
        <>
          {controls.stoppable ? (
            <Button
              label={controls.stopping ? gt`Stopping…` : gt`Stop subagent`}
              tone="danger"
              loading={controls.stopping}
              onPress={props.onStop}
            />
          ) : null}
          <Transcript
            environmentId={props.environmentId}
            target={target}
            agentId={target.agentId}
            running={controls.live}
          />
        </>
      ) : null}
      {shown === "jobs" ? (
        <Jobs
          environmentId={props.environmentId}
          target={target}
          jobs={controls.jobs}
          canStop={controls.canStopJobs}
        />
      ) : null}
    </ScrollView>
  );
}

function Transcript(props: {
  readonly environmentId: EnvironmentId;
  readonly target: GentleSubagentBarTarget;
  readonly agentId: string;
  readonly running: boolean;
}) {
  const gt = useGT();
  const { thread, error, refresh } = useGentleSubagentTranscript({
    environmentId: props.environmentId,
    rootThreadId: props.target.rootThreadId,
    agentId: props.agentId,
    running: props.running,
  });
  return (
    <View className="gap-3">
      {error !== null ? (
        <Text
          selectable
          accessibilityRole="alert"
          className="font-sans text-sm text-danger-foreground"
        >
          {error}
        </Text>
      ) : null}
      {thread === null ? (
        error === null ? (
          <Text className="font-sans text-sm text-foreground-secondary">
            <T>Loading…</T>
          </Text>
        ) : null
      ) : (
        <>
          {thread.truncated || thread.dropped > 0 ? (
            <Text className="font-sans text-xs text-foreground-secondary">
              <T>Earlier steps are not shown.</T>
            </Text>
          ) : null}
          {thread.items.length === 0 ? (
            <Text className="font-sans text-sm text-foreground-secondary">
              <T>No transcript yet.</T>
            </Text>
          ) : (
            keyGentleThreadItems(thread.items).map(({ key, item }) => (
              <TranscriptItem key={key} item={item} />
            ))
          )}
        </>
      )}
      <View className="flex-row justify-end">
        <Button label={gt`Refresh`} tone="secondary" size="compact" onPress={refresh} />
      </View>
    </View>
  );
}

function TranscriptItem(props: { readonly item: GentleDesktopSubagentThreadItem }) {
  const { item } = props;
  if (item.kind === "tool") {
    return (
      <View className="gap-1 border-l border-border ps-3">
        <View className="flex-row items-center gap-2">
          <Text className="font-mono text-xs font-t3-bold text-foreground">{item.name}</Text>
          {item.running ? (
            <Text className="font-sans text-xs text-foreground-secondary">
              <T>Running</T>
            </Text>
          ) : item.isError ? (
            <Text className="font-sans text-xs text-danger-foreground">
              <T>Failed</T>
            </Text>
          ) : null}
        </View>
        {item.args === undefined || item.args === "" ? null : (
          <Text selectable className="font-mono text-xs text-foreground-secondary">
            {item.args}
          </Text>
        )}
        {item.output === undefined || item.output === "" ? null : (
          <Text selectable className="font-mono text-xs text-foreground">
            {item.output}
          </Text>
        )}
      </View>
    );
  }
  if (item.kind === "thinking") {
    return (
      <Text selectable className="font-sans text-sm italic text-foreground-secondary">
        {item.text}
      </Text>
    );
  }
  if (item.kind === "note") {
    return (
      <Text
        selectable
        className="border-l border-border ps-3 font-sans text-xs text-foreground-secondary"
      >
        {item.text}
      </Text>
    );
  }
  return (
    <Text selectable className="font-sans text-sm text-foreground">
      {item.text}
    </Text>
  );
}

function Jobs(props: {
  readonly environmentId: EnvironmentId;
  readonly target: GentleSubagentBarTarget;
  readonly jobs: ReadonlyArray<GentleDesktopJob>;
  readonly canStop: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, target, jobs } = props;
  const call = useGentleCall(environmentId, target.rootThreadId);
  const [openId, setOpenId] = useState<string | null>(null);
  const [stopping, setStopping] = useState<ReadonlySet<string>>(new Set());
  const openJob = jobs.find((job) => job.id === openId);
  const { output, error, refresh } = useGentleJobOutput({
    environmentId,
    rootThreadId: target.rootThreadId,
    jobId: openJob?.id ?? null,
    running: openJob !== undefined && canStopGentleJob(openJob),
  });

  const stopJob = async (job: GentleDesktopJob) => {
    setStopping((ids) => new Set(ids).add(job.id));
    const settled = await call({ method: "cancel_job", params: { id: job.id } });
    if (settled.kind === "failed") {
      setStopping((ids) => {
        const next = new Set(ids);
        next.delete(job.id);
        return next;
      });
      Alert.alert(gt`Could not stop the job`, gentleDesktopErrorMessage(settled.error, m));
    } else if (settled.kind === "answered") {
      // Gentle's next jobs update drops the job from running; a read shows its last output.
      refresh();
    }
  };

  return (
    <View className="gap-4">
      <Text className="font-sans text-xs text-foreground-secondary">
        <T>Commands and monitors this Gentle session runs in the background.</T>
      </Text>
      {jobs.map((job) => {
        const stopRequested = stopping.has(job.id);
        const expanded = job.id === openId;
        return (
          <View key={job.id} className="gap-2">
            <View className="flex-row items-baseline gap-2">
              <Text
                numberOfLines={1}
                className="min-w-0 shrink font-t3-medium text-sm text-foreground"
              >
                {job.label}
              </Text>
              <Text className="shrink-0 font-sans text-xs text-foreground-secondary">
                <JobStatus job={job} stopping={canStopGentleJob(job) && stopRequested} />
              </Text>
            </View>
            <View className="flex-row gap-2">
              <Button
                label={expanded ? gt`Hide output` : gt`Output`}
                size="compact"
                tone="secondary"
                onPress={() => setOpenId(expanded ? null : job.id)}
              />
              {props.canStop && canStopGentleJob(job) ? (
                <Button
                  label={stopRequested ? gt`Stopping…` : gt`Stop`}
                  size="compact"
                  tone="danger"
                  disabled={stopRequested}
                  onPress={() => void stopJob(job)}
                />
              ) : null}
            </View>
            {expanded ? (
              <JobOutput
                output={output?.output ?? null}
                truncated={output?.truncated === true}
                error={error}
              />
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

function JobStatus(props: { readonly job: GentleDesktopJob; readonly stopping: boolean }) {
  const { job } = props;
  if (props.stopping) return <T>Stopping…</T>;
  switch (job.status) {
    case "running":
      return <T>Running</T>;
    case "stopped":
      return <T>Stopped</T>;
    case "failed":
      return <T>Failed</T>;
    case "exited":
      return job.exitCode === undefined || job.exitCode === null ? (
        <T>Finished</T>
      ) : (
        <T>
          Finished with code <Var>{job.exitCode}</Var>
        </T>
      );
  }
}

export function JobOutput(props: {
  readonly output: string | null;
  readonly truncated: boolean;
  readonly error: string | null;
}) {
  return (
    <View className="gap-1">
      {props.error !== null ? (
        <Text
          selectable
          accessibilityRole="alert"
          className="font-sans text-sm text-danger-foreground"
        >
          {props.error}
        </Text>
      ) : null}
      {props.output === null ? (
        props.error === null ? (
          <Text className="font-sans text-xs text-foreground-secondary">
            <T>Loading…</T>
          </Text>
        ) : null
      ) : (
        <>
          {props.truncated ? (
            <Text className="font-sans text-xs text-foreground-secondary">
              <T>Showing the last lines only.</T>
            </Text>
          ) : null}
          <Text selectable className="font-mono text-xs text-foreground">
            {props.output === "" ? <T>No output yet.</T> : props.output}
          </Text>
        </>
      )}
    </View>
  );
}
