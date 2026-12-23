import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { useProject, useThreadShell } from "~/state/entities";

/** Where the thread's files are, or `undefined` without one. */
export function useThreadFolder(threadRef: ScopedThreadRef): string | undefined {
  const { environmentId } = threadRef;
  const shell = useThreadShell(threadRef);
  const projectId = shell?.projectId;
  const project = useProject(projectId ? { environmentId, projectId } : null);
  return shell?.worktreePath ?? project?.workspaceRoot;
}
