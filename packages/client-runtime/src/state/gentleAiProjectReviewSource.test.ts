import type { GentleAiReviewMode } from "@t3tools/contracts/gentleAiApi";
import { mSource } from "gt-i18n";
import { describe, expect, it } from "vite-plus/test";

import { gentleAiReviewCloneSource } from "./gentleAiProjectReviewSource.ts";

const mode = (
  global: string,
  clone_local: string,
  effective: string,
  source: string,
): GentleAiReviewMode => ({ scope: "both", status: { global, clone_local, effective, source } });

const words = (value: GentleAiReviewMode) => mSource(gentleAiReviewCloneSource(value));

describe("gentleAiReviewCloneSource", () => {
  it("names the setting that decided the mode", () => {
    expect(words(mode("on", "off", "off", "clone_local"))).toBe("Off in this project only.");
    expect(words(mode("on", "", "on", "global"))).toBe("On, from the setting for every project.");
    expect(words(mode("", "", "on", "default"))).toBe("On by default. Nobody has chosen yet.");
  });

  it("points a project that cannot review to the setting for every project", () => {
    expect(words(mode("off", "", "off", "global"))).toBe(
      "Off for all projects. Turn on review for all projects first.",
    );
  });
});
