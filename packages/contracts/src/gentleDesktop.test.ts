import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import {
  GentleDesktopCall,
  GentleDesktopEvent,
  GentleDesktopResult,
  GentleDesktopSessionState,
} from "./gentleDesktop.ts";

const decodeResult = Schema.decodeUnknownSync(GentleDesktopResult);
const decodeCall = Schema.decodeUnknownSync(GentleDesktopCall);
const decodeEvent = Schema.decodeUnknownOption(GentleDesktopEvent);
const decodeState = Schema.decodeUnknownSync(GentleDesktopSessionState);

describe("Gentle desktop contracts", () => {
  it("decodes the answers gentle-shell documents, keeping the method they answer", () => {
    expect(
      decodeResult({
        method: "set_review_mode",
        data: {
          status: "confirmation_required",
          enabled: false,
          scope: "global",
          mode: {
            effective: "enabled",
            source: "default",
            scopes: { global: "unset", clone: "unset" },
          },
          confirmation: { title: "Turn review mode off?", message: "Reviews stop.", token: "9b2e" },
        },
      }),
    ).toMatchObject({ method: "set_review_mode", data: { status: "confirmation_required" } });

    expect(
      decodeResult({
        method: "apply_profile",
        data: {
          profile: "team",
          mode: "session",
          status: "applied",
          notes: [{ level: "info", text: "Applied" }],
        },
      }),
    ).toMatchObject({ method: "apply_profile", data: { status: "applied" } });

    expect(
      decodeResult({
        method: "list_subagents",
        data: {
          agents: [
            {
              id: "m3a1-worker",
              agent: "worker",
              status: "running",
              lastStep: "writing",
              usage: { total: 15234, cost: 0.0421 },
              someFieldAddedLater: true,
            },
          ],
        },
      }),
    ).toEqual({
      method: "list_subagents",
      data: {
        agents: [
          {
            id: "m3a1-worker",
            agent: "worker",
            status: "running",
            lastStep: "writing",
            usage: { total: 15234, cost: 0.0421 },
          },
        ],
      },
    });
  });

  it("rejects an answer that does not match its method", () => {
    expect(() => decodeResult({ method: "get_permission_mode", data: { jobs: [] } })).toThrow();
    expect(() =>
      decodeResult({
        method: "get_permission_mode",
        data: { mode: "root", default_mode: "normal" },
      }),
    ).toThrow();
  });

  it("takes only the parameters Gentle accepts", () => {
    expect(decodeCall({ method: "get_design_canvas" })).toEqual({ method: "get_design_canvas" });
    expect(
      decodeCall({ method: "set_permission_mode", params: { mode: "auto", persist: false } }),
    ).toEqual({ method: "set_permission_mode", params: { mode: "auto", persist: false } });
    expect(() => decodeCall({ method: "cancel_job", params: { id: "" } })).toThrow();
    expect(() => decodeCall({ method: "save_profile", params: {} })).toThrow();
  });

  it("reads pushed events by name and passes over the ones T3 Code does not keep", () => {
    expect(
      decodeEvent({
        event: "review_mode_changed",
        data: {
          mode: {
            effective: "disabled",
            source: "clone",
            scopes: { global: "unset", clone: "disabled" },
          },
        },
      }),
    ).toMatchObject({ value: { data: { mode: { effective: "disabled", source: "clone" } } } });
    expect(decodeEvent({ event: "rate_limit", data: {} })._tag).toBe("None");
  });

  it("keeps the canvas URL out of the session state it pushes", () => {
    expect(
      decodeState({
        available: true,
        capabilities: { methods: [], events: [] },
        designCanvas: {
          running: true,
          slug: "login",
          connectedClients: 1,
          designs: [],
          url: "http://127.0.0.1:4100/token/d/login/",
        },
      }).designCanvas,
    ).toEqual({ running: true, slug: "login", connectedClients: 1, designs: [] });
  });
});
