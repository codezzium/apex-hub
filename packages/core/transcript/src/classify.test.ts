import { describe, expect, test } from "bun:test";
import { classifyLine } from "./classify";

const line = (value: object): string => JSON.stringify(value);

describe("classifyLine", () => {
  test("acks come from command_lifecycle and from result uuids", () => {
    const queued = classifyLine(line({ type: "command_lifecycle", command_uuid: "u1", state: "queued" }));
    expect(queued.acks).toEqual(["u1"]);
    expect(queued.lifecycle).toEqual({ uuid: "u1", state: "queued" });
    const result = classifyLine(
      line({
        type: "result",
        subtype: "success",
        user_message_uuids: ["u1", "u2", "u1"],
        user_message_uuid: "u3",
      }),
    );
    expect(result.isResult).toBe(true);
    expect(result.acks).toEqual(["u1", "u2", "u3"]);
    expect(result.isError).toBe(false);
  });

  test("reads control requests and responses", () => {
    const request = classifyLine(
      line({
        type: "control_request",
        request_id: "r1",
        request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "ls" } },
      }),
    );
    expect(request.controlRequest).toEqual({
      requestId: "r1",
      subtype: "can_use_tool",
      toolName: "Bash",
      input: { command: "ls" },
      agentId: null,
    });
    expect(
      classifyLine(
        line({
          type: "control_request",
          request_id: "r2",
          request: { subtype: "can_use_tool", tool_name: "Bash", input: {}, agent_id: "a1" },
        }),
      ).controlRequest?.agentId,
    ).toBe("a1");
    const response = classifyLine(
      line({ type: "control_response", response: { subtype: "success", request_id: "r9" } }),
    );
    expect(response.controlResponseFor).toBe("r9");
  });

  test("detects usage limits from events and api errors, but not overage or allowed status", () => {
    const rejected = classifyLine(
      line({
        type: "rate_limit_event",
        rate_limit_info: {
          status: "rejected",
          resetsAt: 100,
          rateLimitType: "five_hour",
          unifiedWindows: {
            five_hour: { status: "rejected", resetsAt: 300 },
            seven_day: { status: "allowed", resetsAt: 900 },
          },
        },
      }),
    );
    expect(rejected.limit).toEqual({ window: "five_hour", resetsAt: 300 });
    const allowed = classifyLine(line({ type: "rate_limit_event", rate_limit_info: { status: "allowed" } }));
    expect(allowed.limit).toBeNull();
    const overage = classifyLine(
      line({ type: "rate_limit_event", rate_limit_info: { status: "rejected", isUsingOverage: true } }),
    );
    expect(overage.limit).toBeNull();
    const endless = classifyLine(
      line({
        type: "rate_limit_event",
        rate_limit_info: { status: "rejected", resetsAt: 100, rateLimitType: "x".repeat(100_000) },
      }),
    );
    expect(endless.limit).toEqual({ window: null, resetsAt: 100 });
    const apiError = classifyLine(line({ type: "assistant", api_error: "usage_limit_reached" }));
    expect(apiError.limit).toEqual({ window: null, resetsAt: null });
  });

  test("marks sub-agent lines and keeps unknown kinds", () => {
    expect(classifyLine(line({ type: "assistant", parent_tool_use_id: "toolu_1" })).lane).toBe("sub");
    expect(classifyLine(line({ type: "assistant", parent_tool_use_id: null })).lane).toBe("main");
    const future = classifyLine(line({ type: "something_new", subtype: "x", session_id: "s" }));
    expect(future).toMatchObject({ kind: "something_new", subtype: "x", sessionId: "s", acks: [] });
  });

  test("a machine cannot speak as the hub or as the person", () => {
    for (const type of ["notice", "user_input", "stderr"]) {
      expect(classifyLine(line({ type, subtype: "sign_in_needed" }))).toMatchObject({
        kind: "raw",
        subtype: null,
        json: null,
      });
    }
  });

  test("non-JSON and non-object lines are raw", () => {
    for (const text of ["", "not json", "[1,2]", "42", "null", '"text"']) {
      const classified = classifyLine(text);
      expect(classified.kind).toBe("raw");
      expect(classified.json).toBeNull();
    }
  });
});
