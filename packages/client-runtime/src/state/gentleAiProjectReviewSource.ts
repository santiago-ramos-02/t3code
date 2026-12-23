import type { GentleAiReviewMode } from "@t3tools/contracts/gentleAiApi";
import { msg } from "gt-i18n";

/**
 * Which setting decides review in one project, in words: gentle-ai reports the effective mode and
 * the source that set it (`clone_local`, `global`, or `default` when nobody chose). Resolve the
 * result with the app's `useMessages()`.
 */
export function gentleAiReviewCloneSource({ status }: GentleAiReviewMode) {
  const on = status.effective === "on";
  switch (status.source) {
    case "clone_local":
      return on ? msg("On, chosen for this project.") : msg("Off in this project only.");
    case "global":
      return on
        ? msg("On, from the setting for every project.")
        : msg("Off for all projects. Turn on review for all projects first.");
    default:
      return on ? msg("On by default. Nobody has chosen yet.") : msg("Off.");
  }
}
