import { expect, test } from "bun:test";
import { HubError, WireErrorSchema } from "./errors";

test("a very long text is cut before it goes out, so the other side can still read the error", () => {
  const sent = new HubError("conflict", "x".repeat(50_000), false, { problem: "claude_said_no" });
  expect(WireErrorSchema.parse(sent.toWire()).message).toHaveLength(2000);
});

test("an error comes out of the wire as it went in, with its detail", () => {
  const sent = new HubError("not_found", "a file is gone", false, { problem: "gone", ids: ["a", "b"] });
  const back = HubError.fromWire(WireErrorSchema.parse(JSON.parse(JSON.stringify(sent.toWire()))));
  expect([back.code, back.message, back.retry, back.detail]).toEqual([
    "not_found",
    "a file is gone",
    false,
    { problem: "gone", ids: ["a", "b"] },
  ]);
  expect(new HubError("throttled").toWire()).toEqual({ code: "throttled", retry: false });
  expect(HubError.fromWire({ code: "throttled", retry: false }).message).toBe("throttled");
});
