import { describe, expect, it } from "vite-plus/test";

import { gentlePermissionModeFor } from "@t3tools/contracts/gentleDesktop";

import { gentleNotesSummary } from "./gentleDesktop.ts";

describe("gentlePermissionModeFor", () => {
  it("maps the access mode to the Gentle mode the server sets, never super-yolo", () => {
    expect(gentlePermissionModeFor("approval-required")).toBe("normal");
    expect(gentlePermissionModeFor("auto-accept-edits")).toBe("auto");
    expect(gentlePermissionModeFor("auto")).toBe("normal");
    expect(gentlePermissionModeFor("full-access")).toBe("yolo");
  });
});

describe("gentleNotesSummary", () => {
  it("joins Gentle's notes and takes the most serious level", () => {
    expect(
      gentleNotesSummary([
        { level: "info", text: "Applied fast." },
        { level: "warning", text: "One agent kept its model." },
      ]),
    ).toEqual({ level: "warning", text: "Applied fast.\nOne agent kept its model." });
  });

  it("has no text and the info level without notes", () => {
    expect(gentleNotesSummary([])).toEqual({ level: "info", text: "" });
  });
});
