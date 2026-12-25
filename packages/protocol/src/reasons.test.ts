import { describe, expect, test } from "bun:test";
import {
  ERROR_CODES,
  ErrorDetailSchema,
  HubError,
  isReasonKey,
  PARAM_CHARS,
  PARAM_COUNT,
  REASONS,
  reasonDetail,
  reasonText,
  refuse,
  WireErrorSchema,
} from "./index";

describe("the reasons of the hub", () => {
  test("every key is short snake_case with a known code and an English sentence", () => {
    for (const [key, { code, text }] of Object.entries(REASONS)) {
      expect(key).toMatch(/^[a-z][a-z0-9]*(_[a-z0-9]+)*$/);
      expect(key.length).toBeLessThanOrEqual(40);
      expect(ERROR_CODES).toContain(code);
      expect(text.trim()).toBe(text);
      expect(text.length).toBeGreaterThan(0);
    }
  });

  test("a sentence only names params that its reason lists", () => {
    for (const [key, { text, params }] of Object.entries(REASONS)) {
      const named = [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1] ?? "");
      expect({ key, unknown: named.filter((name) => !params.some((param) => param === name)) }).toEqual({
        key,
        unknown: [],
      });
      expect(new Set(params).size).toBe(params.length);
      expect(params.length).toBeLessThanOrEqual(PARAM_COUNT);
    }
  });

  test("the keys that were there before keep their codes", () => {
    expect(REASONS.folder_missing.code).toBe("conflict");
    expect(REASONS.unsafe.code).toBe("conflict");
    expect(REASONS.read_only.code).toBe("conflict");
    expect(REASONS.disk_full.code).toBe("conflict");
    expect(REASONS.gone.code).toBe("not_found");
    expect(REASONS.unsent_full.code).toBe("conflict");
    expect(REASONS.hub_full.code).toBe("conflict");
  });

  test("a refusal carries the code, the sentence, the key and the names", () => {
    const refusal = refuse("pool_limit", { host: "atolye", limit: 2 });
    expect(refusal).toBeInstanceOf(HubError);
    expect(refusal.toWire()).toEqual({
      code: "conflict",
      retry: false,
      message:
        "the limit of 2 containers per person on atolye is reached; remove one or ask an admin to raise it",
      detail: { problem: "pool_limit", params: { host: "atolye", limit: 2 } },
    });
    expect(refuse("space_gone").toWire()).toEqual({
      code: "not_found",
      retry: false,
      message: "no such space",
      detail: { problem: "space_gone" },
    });
  });

  test("a site may keep its own sentence, retry flag and file ids", () => {
    const refusal = refuse(
      "machine_away",
      { machine: "atolye" },
      { message: "connect ECONNREFUSED", retry: false },
    );
    expect(refusal.message).toBe("connect ECONNREFUSED");
    expect(refusal.retry).toBe(false);
    expect(refuse("machine_away", { machine: "atolye" }).retry).toBe(true);
    expect(refuse("gone", {}, { ids: ["f_1"] }).detail).toEqual({ problem: "gone", ids: ["f_1"] });
  });

  test("long names are cut for the wire, not in the sentence, and nothing unlisted is sent", () => {
    const names = "a-long-container-name, ".repeat(40);
    const refusal = refuse("has_containers", { names });
    expect(refusal.message).toContain(names);
    const sent = refusal.detail?.params?.names;
    expect(String(sent).length).toBeLessThanOrEqual(PARAM_CHARS);
    expect(WireErrorSchema.safeParse(refusal.toWire()).success).toBe(true);
    const extra = { machine: "atolye", secret: "x" };
    expect(reasonDetail("machine_away", extra)).toEqual({
      problem: "machine_away",
      params: { machine: "atolye" },
    });
  });

  test("the wire keeps the params and refuses too many or too long ones", () => {
    const refusal = refuse("machine_away", { machine: "atolye" });
    expect(HubError.fromWire(WireErrorSchema.parse(refusal.toWire())).detail).toEqual(refusal.detail);
    const many = Object.fromEntries(Array.from({ length: PARAM_COUNT + 1 }, (_, at) => [`p${at}`, at]));
    expect(ErrorDetailSchema.safeParse({ problem: "x", params: many }).success).toBe(false);
    expect(
      ErrorDetailSchema.safeParse({ problem: "x", params: { a: "b".repeat(PARAM_CHARS + 1) } }).success,
    ).toBe(false);
  });

  test("a name with braces is not read as a placeholder", () => {
    expect(reasonText("type_team", { name: "{name} $& {limit}" })).toBe(
      'type "{name} $& {limit}" to delete this team',
    );
  });

  test("only real keys are keys", () => {
    expect(isReasonKey("machine_away")).toBe(true);
    expect(isReasonKey("toString")).toBe(false);
  });
});
