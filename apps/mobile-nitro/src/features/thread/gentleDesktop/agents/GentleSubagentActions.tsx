import { GENTLE_NO_THREAD } from "@t3tools/client-runtime/state/gentle-desktop";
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
import {
  EnvironmentId,
  type GentleDesktopJob,
  type GentleDesktopSubagentThreadItem,
} from "@t3tools/contracts";
import { msg } from "gt-i18n";
import { useState, type ReactNode } from "react";
import { ScrollView, ScrollViewContent, Text, View } from "nitro-ui-renderer";

import monoFont from "../../../../assets/fonts/MesloLGS-NF-Regular.ttf";
import { useMessages } from "../../../../i18n/messages.ts";
import { useGentleDesktopState } from "../../../../state/gentleDesktop.ts";
import { Button } from "../../../../ui/Button.tsx";
import { useTheme } from "../../../../ui/theme.ts";
import {
  useGentleCall,
  useGentleJobOutput,
  useGentleSubagentTranscript,
} from "./useGentleAgentReads.ts";

type PanelView = "transcript" | "jobs";

/**
 * What a Gentle subagent's thread offers beside "Open parent": a button for the bar and the panel
 * it opens above the bar, with the subagent's live transcript, a Stop while it is queued or
 * running, and the session's background jobs with their output. Both are null for any other
 * thread, or for a session whose Gentle Shell lacks the methods.
 */
export function useGentleSubagentBar(input: {
  readonly environmentId: EnvironmentId | null;
  readonly projection: GentleSubagentProjection | null;
}): { readonly action: ReactNode; readonly panel: ReactNode } {
  const target =
    input.environmentId === null || input.projection === null
      ? null
      : deriveGentleSubagentBarTarget(input.projection);
  return useBarForTarget(input.environmentId ?? NO_ENVIRONMENT, target);
}

function useBarForTarget(environmentId: EnvironmentId, target: GentleSubagentBarTarget | null) {
  const m = useMessages();
  // Hooks run for every thread; a target of null makes the state hook ignore the placeholder.
  const rootThreadId = target?.rootThreadId ?? GENTLE_NO_THREAD;
  const state = useGentleDesktopState({
    environmentId,
    threadId: rootThreadId,
    enabled: target !== null,
  });
  const call = useGentleCall(environmentId, rootThreadId);
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<PanelView>("transcript");
  const [stop, setStop] = useState<GentleStopProgress>("idle");
  const [notice, setNotice] = useState<string | null>(null);

  if (target === null) return { action: null, panel: null };
  const controls = deriveGentleSubagentControls({ state, target, stop });
  if (!controls.canReadTranscript && !controls.stoppable && !controls.canReadJobs) {
    return { action: null, panel: null };
  }
  const shown: PanelView =
    controls.canReadTranscript && (view === "transcript" || !controls.canReadJobs)
      ? "transcript"
      : "jobs";

  const requestStop = async () => {
    if (target.agentId === null) return;
    setStop("stopping");
    setNotice(null);
    const settled = await call({ method: "cancel_subagent", params: { id: target.agentId } });
    if (settled.kind === "answered") {
      setStop(gentleStopProgressAfterCancel(readGentleCancelledAgent(settled.result)));
    } else if (settled.kind === "failed") {
      setStop("idle");
      setNotice(gentleDesktopErrorMessage(settled.error, m));
    }
  };

  return {
    action: (
      <Button
        label={
          open ? m(msg("Hide")) : controls.canReadTranscript ? m(msg("Transcript")) : m(msg("Jobs"))
        }
        tone="secondary"
        compact
        onPress={() => setOpen(!open)}
      />
    ),
    panel: open ? (
      <Panel
        environmentId={environmentId}
        target={target}
        controls={controls}
        shown={shown}
        notice={notice}
        onShow={setView}
        onStop={() => void requestStop()}
        onNotice={setNotice}
      />
    ) : null,
  };
}

/** Stands in while there is no Gentle subagent; the state hook ignores it when disabled. */
const NO_ENVIRONMENT = EnvironmentId.make("gentle-desktop-no-environment");

function Panel(props: {
  readonly environmentId: EnvironmentId;
  readonly target: GentleSubagentBarTarget;
  readonly controls: ReturnType<typeof deriveGentleSubagentControls>;
  readonly shown: PanelView;
  readonly notice: string | null;
  readonly onShow: (view: PanelView) => void;
  readonly onStop: () => void;
  readonly onNotice: (notice: string | null) => void;
}) {
  const theme = useTheme();
  const m = useMessages();
  const { controls, target, shown } = props;
  return (
    <View
      layout={{ gap: 10, padding: 14, borderWidth: 1 }}
      style={{ background: theme.cardAlt, borderColor: theme.borderSubtle, cornerRadius: 24 }}
    >
      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {controls.canReadTranscript && controls.canReadJobs ? (
          <>
            <Button
              label={m(msg("Transcript"))}
              compact
              tone={shown === "transcript" ? "primary" : "secondary"}
              onPress={() => props.onShow("transcript")}
            />
            <Button
              label={m(msg("Jobs"))}
              compact
              tone={shown === "jobs" ? "primary" : "secondary"}
              onPress={() => props.onShow("jobs")}
            />
          </>
        ) : null}
        {shown === "transcript" && controls.stoppable ? (
          <Button
            label={controls.stopping ? m(msg("Stopping…")) : m(msg("Stop subagent"))}
            compact
            tone="danger"
            disabled={controls.stopping}
            onPress={props.onStop}
          />
        ) : null}
      </View>
      {props.notice === null ? null : (
        <Text fontSize={14} color={theme.danger}>
          {props.notice}
        </Text>
      )}
      {/* Nitro defaults to flex: 1, which collapses inside this auto-height panel. */}
      <ScrollView
        contentInsetAdjustmentBehavior="never"
        isNestedScrollingEnabled
        layout={{ flex: 0, maxHeight: 280 }}
      >
        <ScrollViewContent layout={{ gap: 12 }}>
          {shown === "transcript" && target.agentId !== null ? (
            <Transcript
              environmentId={props.environmentId}
              target={target}
              agentId={target.agentId}
              running={controls.live}
            />
          ) : (
            <Jobs
              environmentId={props.environmentId}
              target={target}
              jobs={controls.jobs}
              canStop={controls.canStopJobs}
              onNotice={props.onNotice}
            />
          )}
        </ScrollViewContent>
      </ScrollView>
    </View>
  );
}

function Transcript(props: {
  readonly environmentId: EnvironmentId;
  readonly target: GentleSubagentBarTarget;
  readonly agentId: string;
  readonly running: boolean;
}) {
  const theme = useTheme();
  const m = useMessages();
  const { thread, error, refresh } = useGentleSubagentTranscript({
    environmentId: props.environmentId,
    rootThreadId: props.target.rootThreadId,
    agentId: props.agentId,
    running: props.running,
  });
  return (
    <>
      {error === null ? null : (
        <Text fontSize={14} color={theme.danger}>
          {error}
        </Text>
      )}
      {thread === null ? (
        error === null ? (
          <Text fontSize={14} color={theme.secondary}>
            {m(msg("Loading…"))}
          </Text>
        ) : null
      ) : (
        <>
          {thread.truncated || thread.dropped > 0 ? (
            <Text fontSize={12} color={theme.secondary}>
              {m(msg("Earlier steps are not shown."))}
            </Text>
          ) : null}
          {thread.items.length === 0 ? (
            <Text fontSize={14} color={theme.secondary}>
              {m(msg("No transcript yet."))}
            </Text>
          ) : (
            keyGentleThreadItems(thread.items).map(({ key, item }) => (
              <TranscriptItem key={key} item={item} />
            ))
          )}
        </>
      )}
      <View layout={{ flexDirection: "row", justifyContent: "flex-end" }}>
        <Button label={m(msg("Refresh"))} compact tone="secondary" onPress={refresh} />
      </View>
    </>
  );
}

function TranscriptItem(props: { readonly item: GentleDesktopSubagentThreadItem }) {
  const theme = useTheme();
  const m = useMessages();
  const { item } = props;
  if (item.kind === "tool") {
    const status = item.running ? m(msg("Running")) : item.isError ? m(msg("Failed")) : null;
    return (
      <View layout={{ gap: 4, paddingLeft: 10 }}>
        <Text font={monoFont} fontSize={12} fontWeight="bold" color={theme.foreground}>
          {status === null ? item.name : `${item.name} · ${status}`}
        </Text>
        {item.args === undefined || item.args === "" ? null : (
          <Text font={monoFont} fontSize={12} color={theme.secondary}>
            {item.args}
          </Text>
        )}
        {item.output === undefined || item.output === "" ? null : (
          <Text font={monoFont} fontSize={12} color={theme.foreground}>
            {item.output}
          </Text>
        )}
      </View>
    );
  }
  return (
    <Text
      fontSize={item.kind === "note" ? 12 : 14}
      color={item.kind === "text" ? theme.foreground : theme.secondary}
    >
      {item.text}
    </Text>
  );
}

function Jobs(props: {
  readonly environmentId: EnvironmentId;
  readonly target: GentleSubagentBarTarget;
  readonly jobs: ReadonlyArray<GentleDesktopJob>;
  readonly canStop: boolean;
  readonly onNotice: (notice: string | null) => void;
}) {
  const theme = useTheme();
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
    props.onNotice(null);
    const settled = await call({ method: "cancel_job", params: { id: job.id } });
    if (settled.kind === "failed") {
      setStopping((ids) => {
        const next = new Set(ids);
        next.delete(job.id);
        return next;
      });
      props.onNotice(gentleDesktopErrorMessage(settled.error, m));
    } else if (settled.kind === "answered") {
      // Gentle's next jobs update drops the job from running; a read shows its last output.
      refresh();
    }
  };

  return (
    <>
      <Text fontSize={12} color={theme.secondary}>
        {m(msg("Commands and monitors this Gentle session runs in the background."))}
      </Text>
      {jobs.map((job) => {
        const stopRequested = stopping.has(job.id) && canStopGentleJob(job);
        const expanded = job.id === openId;
        return (
          <View key={job.id} layout={{ gap: 6 }}>
            <Text fontSize={14} fontWeight="medium" color={theme.foreground}>
              {job.label}
            </Text>
            <Text fontSize={12} color={theme.secondary}>
              {jobStatusLabel(job, stopRequested, m)}
            </Text>
            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              <Button
                label={expanded ? m(msg("Hide output")) : m(msg("Output"))}
                compact
                tone="secondary"
                onPress={() => setOpenId(expanded ? null : job.id)}
              />
              {props.canStop && canStopGentleJob(job) ? (
                <Button
                  label={stopRequested ? m(msg("Stopping…")) : m(msg("Stop"))}
                  compact
                  tone="danger"
                  disabled={stopRequested}
                  onPress={() => void stopJob(job)}
                />
              ) : null}
            </View>
            {expanded ? (
              <>
                {error === null ? null : (
                  <Text fontSize={14} color={theme.danger}>
                    {error}
                  </Text>
                )}
                {output === null ? (
                  error === null ? (
                    <Text fontSize={12} color={theme.secondary}>
                      {m(msg("Loading…"))}
                    </Text>
                  ) : null
                ) : (
                  <>
                    {output.truncated ? (
                      <Text fontSize={12} color={theme.secondary}>
                        {m(msg("Showing the last lines only."))}
                      </Text>
                    ) : null}
                    <Text font={monoFont} fontSize={12} color={theme.foreground}>
                      {output.output === "" ? m(msg("No output yet.")) : output.output}
                    </Text>
                  </>
                )}
              </>
            ) : null}
          </View>
        );
      })}
    </>
  );
}

function jobStatusLabel(
  job: GentleDesktopJob,
  stopping: boolean,
  m: ReturnType<typeof useMessages>,
): string {
  if (stopping) return m(msg("Stopping…"));
  switch (job.status) {
    case "running":
      return m(msg("Running"));
    case "stopped":
      return m(msg("Stopped"));
    case "failed":
      return m(msg("Failed"));
    case "exited":
      return job.exitCode === undefined || job.exitCode === null
        ? m(msg("Finished"))
        : m(msg`Finished with code ${{ code: job.exitCode }}`);
  }
}
