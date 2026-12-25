import { describe, expect, test } from "bun:test";
import vectors from "../vectors/v1.json";
import { HubError, isRetryable } from "./errors";
import {
  ClientFrameSchema,
  HubFrameSchema,
  negotiateProtocol,
  PROTOCOL_RANGE,
  parseClientFrame,
  parseHubFrame,
} from "./frames";

describe("client frames", () => {
  test.each(vectors.client.valid.map((v) => [JSON.stringify(v)]))("accepts %s", (raw) => {
    const frame = parseClientFrame(raw);
    expect(frame).not.toBeNull();
    expect(JSON.parse(JSON.stringify(frame))).toEqual(JSON.parse(raw));
  });

  test.each(vectors.client.invalid.map((v) => [JSON.stringify(v)]))("rejects %s", (raw) => {
    expect(parseClientFrame(raw)).toBeNull();
  });

  test("rejects text that is not JSON", () => {
    expect(parseClientFrame("{")).toBeNull();
    expect(parseClientFrame("")).toBeNull();
  });

  test("drops unknown fields so newer browsers stay compatible", () => {
    const parsed = ClientFrameSchema.parse({ t: "unsub", topic: "sidebar", future: 1 });
    expect(parsed).toEqual({ t: "unsub", topic: "sidebar" });
  });
});

describe("hub frames", () => {
  test.each(vectors.hub.valid.map((v) => [JSON.stringify(v)]))("accepts %s", (raw) => {
    const frame = parseHubFrame(raw);
    expect(frame).not.toBeNull();
    expect(JSON.parse(JSON.stringify(frame))).toEqual(JSON.parse(raw));
  });

  test.each(vectors.hub.invalid.map((v) => [JSON.stringify(v)]))("rejects %s", (raw) => {
    expect(parseHubFrame(raw)).toBeNull();
  });

  test("an error result built from HubError round-trips", () => {
    const err = new HubError("delivery_failed", "channel closed");
    const frame = { t: "res", id: 9, ok: false, err: err.toWire() };
    expect(HubFrameSchema.parse(frame)).toEqual({
      t: "res",
      id: 9,
      ok: false,
      err: { code: "delivery_failed", retry: true, message: "channel closed" },
    });
    expect(new HubError("not_found").toWire()).toEqual({ code: "not_found", retry: false });
  });
});

describe("errors", () => {
  test("only transient codes are retryable by default", () => {
    expect(isRetryable("machine_offline")).toBe(true);
    expect(isRetryable("delivery_failed")).toBe(true);
    expect(isRetryable("invalid")).toBe(false);
    expect(isRetryable("internal")).toBe(false);
    expect(new HubError("invalid", "x", true).retry).toBe(true);
  });
});

describe("negotiateProtocol", () => {
  test("picks the highest common version", () => {
    expect(negotiateProtocol([1, 1], [1, 1])).toBe(1);
    expect(negotiateProtocol([1, 4], [2, 3])).toBe(3);
    expect(negotiateProtocol([3, 5], [1, 4])).toBe(4);
  });

  test("returns null without overlap", () => {
    expect(negotiateProtocol([2, 3], [1, 1])).toBeNull();
    expect(negotiateProtocol([1, 1], [2, 2])).toBeNull();
  });

  test("the built-in range covers the current version", () => {
    expect(negotiateProtocol(PROTOCOL_RANGE)).toBe(1);
  });
});
