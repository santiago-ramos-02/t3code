import type { GentleProfileOption } from "@t3tools/client-runtime/piGentleComposer";
import { gentlePermissionModeFor, type RuntimeMode } from "@t3tools/contracts";
import { UserRoundXIcon } from "lucide-react";
import { select, T, useGT } from "gt-react";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../../../ui/alert-dialog";
import { Button } from "../../../ui/button";
import {
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
} from "../../../ui/menu";
import type { useComposerMenuProps } from "../../composerEventScope";
import type { GentleThreadProfile } from "./useGentleThreadProfile";

/**
 * The Gentle menu's section for this thread alone: the profile it runs and why, a profile for
 * this session only, and Gentle's permission mode when it is not what the access mode sets.
 * Sits under the Profile group, whose choices are the project's and the global default.
 */
export function GentleThreadMenuGroup({
  thread,
  profiles,
  runtimeMode,
  floatingLayer,
}: {
  readonly thread: GentleThreadProfile;
  readonly profiles: ReadonlyArray<GentleProfileOption>;
  readonly runtimeMode: RuntimeMode;
  readonly floatingLayer: ReturnType<typeof useComposerMenuProps>;
}) {
  const gt = useGT();
  const { binding, drift, busy } = thread;
  const explicitProfile = binding?.kind === "explicit" ? binding.profile : null;
  const canApply = thread.canApply && profiles.length > 0;
  const canClear = thread.canClear && explicitProfile !== null;
  if (binding === undefined && drift === null) return null;
  return (
    <>
      <MenuGroup>
        <MenuGroupLabel>{gt`This thread`}</MenuGroupLabel>
        {binding === undefined ? null : (
          <MenuItem disabled>
            <span className="min-w-0">
              <span className="block truncate">
                {binding.profile ?? gt`No profile, the default routing`}
              </span>
              <span className="block truncate text-muted-foreground text-xs">
                {gt`${select(
                  { kind: binding.kind },
                  {
                    explicit: "Chosen for this thread",
                    inherited: "The profile this thread started with",
                    follow: "Follows the shared profile",
                    other: "Read live from the shared profile",
                  },
                )}`}
              </span>
              {binding.origin === null || binding.kind === "explicit" ? null : (
                <span className="block truncate text-muted-foreground text-xs">
                  {gt`From ${select(
                    { origin: binding.origin },
                    {
                      local: "this clone's pin",
                      repo: "the repository",
                      global: "the global default",
                      other: "this thread",
                    },
                  )}`}
                </span>
              )}
            </span>
          </MenuItem>
        )}
        {canApply ? (
          <MenuSub>
            <MenuSubTrigger disabled={busy !== null}>
              {busy !== null && busy !== "" ? gt`Applying…` : gt`Use a profile in this thread`}
            </MenuSubTrigger>
            <MenuSubPopup {...floatingLayer}>
              <MenuRadioGroup value={explicitProfile ?? ""}>
                {profiles.map((profile) => (
                  <MenuRadioItem
                    key={profile.name}
                    value={profile.name}
                    disabled={busy !== null}
                    closeOnClick
                    onClick={() => thread.apply(profile.name)}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="flex-1 truncate">{profile.name}</span>
                      <MenuRadioItemIndicator />
                    </span>
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </MenuSubPopup>
          </MenuSub>
        ) : null}
        {canClear ? (
          <MenuItem disabled={busy !== null} onClick={thread.clear}>
            <UserRoundXIcon aria-hidden /> {gt`Clear this thread's profile`}
          </MenuItem>
        ) : null}
        {drift === null ? null : (
          <MenuItem disabled>
            <span className="min-w-0">
              <span className="block truncate">{gt`Gentle permission: ${{ mode: drift }}`}</span>
              <span className="block truncate text-muted-foreground text-xs">
                {gt`This thread's access mode sets ${{ mode: gentlePermissionModeFor(runtimeMode) }}`}
              </span>
            </span>
          </MenuItem>
        )}
      </MenuGroup>
      <MenuSeparator />
    </>
  );
}

/** Gentle's own question before a profile applies; shown outside the menu, which closes on a pick. */
export function GentleThreadConfirmDialog({
  thread,
  floatingLayer,
}: {
  readonly thread: GentleThreadProfile;
  readonly floatingLayer: ReturnType<typeof useComposerMenuProps>;
}) {
  const { confirmation, busy } = thread;
  return (
    <AlertDialog
      open={confirmation !== null}
      onOpenChange={(open) => {
        if (!open) thread.dismiss();
      }}
    >
      <AlertDialogPopup {...floatingLayer}>
        <AlertDialogHeader>
          <AlertDialogTitle>{confirmation?.confirmation.title}</AlertDialogTitle>
          <AlertDialogDescription className="whitespace-pre-wrap">
            {confirmation?.confirmation.message}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" size="sm" />}>
            <T>Cancel</T>
          </AlertDialogClose>
          <Button size="sm" disabled={busy !== null} onClick={thread.confirm}>
            <T>Use in this thread</T>
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
