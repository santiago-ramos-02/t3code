import { useAtomValue } from "@effect/atom-react";
import { gentleDesktopSupports } from "@t3tools/client-runtime/state/gentle-desktop";
import {
  gentleCredentialGroups,
  gentleCredentialsReloadHeadline,
} from "@t3tools/client-runtime/state/gentle-desktop-session";
import type {
  EnvironmentId,
  GentleDesktopAuthProvider,
  GentleDesktopCredentialsReload,
  GentleDesktopSessionState,
  ThreadId,
} from "@t3tools/contracts";
import { T, useMessages } from "gt-react";
import { KeyRoundIcon, RefreshCwIcon } from "lucide-react";
import { useState } from "react";

import { gentleDesktopEnvironment } from "~/state/gentleDesktop";
import { MenuItem, MenuSeparator, MenuSub, MenuSubPopup, MenuSubTrigger } from "../../../ui/menu";
import { Spinner } from "../../../ui/spinner";
import { useComposerMenuProps } from "../../composerEventScope";
import { useGentleSessionCall } from "./useGentleSessionCall";

/** Whether the session can list its providers' credentials, and the user may ask it to. */
export function showsGentleCredentials(state: GentleDesktopSessionState, permitted: boolean) {
  return permitted && gentleDesktopSupports(state, "get_auth_status");
}

interface CredentialsSnapshot {
  readonly providers: ReadonlyArray<GentleDesktopAuthProvider>;
  readonly truncated: boolean;
}

/** Pi's provider credentials for this session, read when the submenu opens, with a reload. */
export function GentleCredentialsMenu(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly state: GentleDesktopSessionState;
}) {
  const { environmentId, threadId, state } = props;
  const resolve = useMessages();
  const floatingLayer = useComposerMenuProps();
  const permitted = useAtomValue(gentleDesktopEnvironment.call.permissionAtom(environmentId));
  const run = useGentleSessionCall({ environmentId, threadId });
  const [snapshot, setSnapshot] = useState<CredentialsSnapshot | null>(null);
  const [pending, setPending] = useState<"load" | "reload" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<GentleDesktopCredentialsReload | null>(null);
  const canReload = gentleDesktopSupports(state, "reload_credentials");
  if (!showsGentleCredentials(state, permitted)) return null;

  const load = async () => {
    if (pending !== null) return;
    setPending("load");
    const result = await run({ method: "get_auth_status" }, (answer) =>
      answer.method === "get_auth_status" ? answer.data : null,
    );
    setPending(null);
    if (result._tag === "interrupted") return;
    if (result._tag === "failed") {
      setError(result.message);
      return;
    }
    setError(null);
    setSnapshot(result.data);
  };

  const reload = async () => {
    if (pending !== null) return;
    setPending("reload");
    setOutcome(null);
    const result = await run({ method: "reload_credentials" }, (answer) =>
      answer.method === "reload_credentials" ? answer.data : null,
    );
    setPending(null);
    if (result._tag === "interrupted") return;
    if (result._tag === "failed") {
      setError(result.message);
      return;
    }
    setError(null);
    setOutcome(result.data);
    setSnapshot({ providers: result.data.providers, truncated: result.data.truncated });
  };

  return (
    <MenuSub onOpenChange={(open) => open && void load()}>
      <MenuSubTrigger>
        <KeyRoundIcon aria-hidden /> <T>Credentials</T>
      </MenuSubTrigger>
      <MenuSubPopup {...floatingLayer} className="min-w-64 max-w-sm">
        {snapshot === null ? (
          <div className="flex items-center gap-2 px-2 py-1.5 text-sm" role="status">
            {error === null ? (
              <>
                <Spinner className="size-3.5" /> <T>Reading…</T>
              </>
            ) : null}
          </div>
        ) : snapshot.providers.length === 0 ? (
          <div className="px-2 py-1.5 text-sm">
            <T>This session knows no providers.</T>
          </div>
        ) : (
          <CredentialList groups={gentleCredentialGroups(snapshot.providers, resolve)} />
        )}
        {snapshot?.truncated === true ? (
          <div className="px-2 py-1 text-muted-foreground text-xs">
            <T>Only the first providers are listed.</T>
          </div>
        ) : null}
        {error === null ? null : (
          <div className="px-2 py-1.5 text-destructive text-sm" role="alert">
            {error}
          </div>
        )}
        {outcome === null ? null : (
          <div className="px-2 py-1.5 text-sm" role="status">
            {gentleCredentialsReloadHeadline(outcome, resolve)}
          </div>
        )}
        {canReload ? (
          <>
            <MenuSeparator />
            <MenuItem
              disabled={pending !== null}
              closeOnClick={false}
              onClick={() => void reload()}
            >
              {pending === "reload" ? (
                <Spinner className="size-3.5" />
              ) : (
                <RefreshCwIcon aria-hidden />
              )}{" "}
              <T>Reload credentials</T>
            </MenuItem>
          </>
        ) : null}
      </MenuSubPopup>
    </MenuSub>
  );
}

/** Configured providers as rows, then every unconfigured one named in a single muted line. */
function CredentialList(props: { readonly groups: ReturnType<typeof gentleCredentialGroups> }) {
  const { configured, notConfigured } = props.groups;
  return (
    <div className="px-1 py-0.5">
      {configured.length === 0 ? null : (
        <ul>
          {configured.map((provider) => (
            <li
              key={provider.provider}
              className="flex items-baseline gap-3 rounded-sm px-1 py-1 text-sm"
            >
              <span className="min-w-0 flex-1 truncate">{provider.name}</span>
              <span className="shrink-0 text-xs">{provider.detail}</span>
            </li>
          ))}
        </ul>
      )}
      {notConfigured === null ? null : (
        <p className="px-1 py-1 text-muted-foreground text-xs">
          <span className="font-medium">{notConfigured.label}</span>: {notConfigured.names}
        </p>
      )}
    </div>
  );
}
