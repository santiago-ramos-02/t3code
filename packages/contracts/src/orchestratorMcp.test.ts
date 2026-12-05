import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import { OrchestratorMcpDelegateTaskInput } from "./orchestratorMcp.ts";

const decodeDelegateTaskInput = Schema.decodeUnknownSync(OrchestratorMcpDelegateTaskInput);

describe("orchestrator MCP contracts", () => {
  it("accepts an optional Boat machine on delegated task requests", () => {
    const request = decodeDelegateTaskInput({
      task: "Run the suite.",
      machine: "bx_test0001",
    });
    expect(request.machine).toBe("bx_test0001");
    expect(decodeDelegateTaskInput({ task: "Run the suite." }).machine).toBeUndefined();
    expect(() => decodeDelegateTaskInput({ task: "Run the suite.", machine: " " })).toThrow();
  });
});
