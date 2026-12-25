import { describe, expect, test } from "bun:test";
import { faultOf, formContent, formOf } from "./forms";

const booking = {
  subtype: "elicitation",
  mcp_server_name: "lab",
  message: "Which table do you want?",
  mode: "form",
  requested_schema: {
    type: "object",
    required: ["name", "guests"],
    properties: {
      name: { type: "string", title: "Name", description: "For the booking", minLength: 2 },
      email: { type: "string", format: "email" },
      guests: { type: "integer", title: "Guests", minimum: 1, maximum: 8, default: 2 },
      window: { type: "boolean", default: true },
      room: { type: "string", enum: ["a", "b"], enumNames: ["Garden", "Hall"] },
      extras: {
        type: "array",
        maxItems: 1,
        items: { anyOf: [{ const: "cake", title: "Cake" }, { const: "music" }] },
      },
      day: { type: "string", format: "date" },
      nested: { type: "object" },
    },
  },
  property_order: ["guests", "name", "gone"],
};

const form = formOf(booking);
const field = (name: string) => {
  const found = form.fields.find((entry) => entry.name === name);
  if (found === undefined) {
    throw new Error(name);
  }
  return found;
};
const why = (name: string, value: Parameters<typeof faultOf>[1]) => faultOf(field(name), value)?.why ?? null;

describe("the form of an MCP server", () => {
  test("keeps the server's order, names, choices and first values, and leaves out what cannot be filled in", () => {
    expect(form).toMatchObject({
      server: "lab",
      message: "Which table do you want?",
      page: false,
      url: null,
    });
    expect(form.fields.map(({ name }) => name)).toEqual([
      "guests",
      "name",
      "email",
      "window",
      "room",
      "extras",
      "day",
    ]);
    expect(field("name")).toMatchObject({
      title: "Name",
      about: "For the booking",
      required: true,
      least: 2,
    });
    expect(field("guests")).toMatchObject({ kind: "number", whole: true, start: "2" });
    expect(field("window")).toMatchObject({ title: "window", kind: "boolean", start: true });
    expect(field("room").options).toEqual([
      { value: "a", label: "Garden" },
      { value: "b", label: "Hall" },
    ]);
    expect(field("extras").options.map(({ label }) => label)).toEqual(["Cake", "music"]);
  });

  test("says what is wrong with a value", () => {
    expect(why("name", undefined)).toBe("missing");
    expect(why("name", "  ")).toBe("missing");
    expect(why("name", "A")).toBe("short");
    expect(why("name", "x".repeat(20_001))).toBe("long");
    expect(why("name", 3)).toBe("format");
    expect(why("email", "")).toBeNull();
    expect(why("email", "ada")).toBe("format");
    expect(why("email", "ada@example.org")).toBeNull();
    expect(["x", "2.5", "0", "9", "8"].map((value) => why("guests", value))).toEqual([
      "number",
      "whole",
      "small",
      "large",
      null,
    ]);
    expect(why("room", "c")).toBe("format");
    expect(why("extras", ["cake", "music"])).toBe("many");
    expect(why("extras", ["pie"])).toBe("format");
    expect(why("day", "2026-13-40")).toBe("format");
    expect(why("day", "2026-12-25")).toBeNull();
  });

  test("gives the server typed values, only for its own fields, and nothing at all when one is wrong", () => {
    const values = { name: "Ada", guests: "3", window: false, room: "b", extras: [], other: "x", email: "" };
    expect(formContent(form.fields, values)).toEqual({ guests: 3, name: "Ada", window: false, room: "b" });
    expect(formContent(form.fields, { ...values, guests: "99" })).toBeNull();
    expect(formContent(form.fields, {})).toBeNull();
    const again = formContent(form.fields, values);
    expect(again === null ? null : formContent(form.fields, again)).toEqual(again);
  });

  test("a form with endless names, choices and first values is read at once", () => {
    const names = Array.from({ length: 200_000 }, (_, at) => `n${at}`);
    const extras = { type: "array", items: { enum: ["a", "b"] }, default: Array(1_000_000).fill("z") };
    const started = performance.now();
    const read = formOf({
      requested_schema: {
        required: [...names].reverse(),
        properties: { extras, ...Object.fromEntries(names.map((name) => [name, { type: "string" }])) },
      },
      property_order: [...names].reverse(),
    });
    expect(read.fields).toHaveLength(50);
    expect(read.fields[0]?.name).toBe("n199999");
    const mail = { ...field("email"), required: true };
    for (let at = 0; at < 50; at++) {
      expect(faultOf(mail, `a@${".".repeat(19_990)}@`)?.why).toBe("format");
    }
    expect(faultOf(field("extras"), ["cake", "cake", "cake"])?.why).toBe("format");
    expect(performance.now() - started).toBeLessThan(2000);
  });

  test("the page to open is shown as the place it leads to", () => {
    const page = (url: string) => formOf({ message: "m", mode: "url", url }).url;
    expect(page("https://bank.example@evil.example/login")).toBeNull();
    expect(page("https://\u202ex@evil.example/nigol")).toBeNull();
    expect(page("https://evil.example/\u202emoc.knab")).toBe("https://evil.example/%E2%80%AEmoc.knab");
  });

  test("a page to open must be a web address", () => {
    const page = (url: unknown) => formOf({ mcp_server_name: "lab", message: "m", mode: "url", url }).url;
    expect(page("https://example.org/a?x=1")).toBe("https://example.org/a?x=1");
    for (const url of ["javascript:alert(1)", "file:///etc/passwd", "example.org", 4, undefined]) {
      expect(page(url)).toBeNull();
    }
    expect(formOf(null)).toEqual({ server: "", message: "", page: false, url: null, fields: [] });
  });
});
