import { afterEach, describe, expect, test } from "bun:test";
import type { UploadedFile } from "@apex-hub/protocol";
import { browserOutbox, sendOnLeave } from "./outbox";

afterEach(() => localStorage.clear());

const report: UploadedFile = {
  id: "0d9f8c1e-1111-4222-8333-444455556666",
  name: "rapor.pdf",
  size: 2048,
  mediaType: "application/pdf",
  image: false,
};

describe("browser outbox", () => {
  test("a message keeps its files over a reload and hands their ids over when the page closes", () => {
    const outbox = browserOutbox(localStorage, "u1");
    const entry = { sessionId: "s1", opId: "a", text: "", files: [report], at: 1 };
    outbox.save(entry);
    localStorage.setItem(
      "apex.outbox.v1:u1:bozuk",
      JSON.stringify({ ...entry, opId: "bozuk", files: [{ id: "x" }] }),
    );
    expect(outbox.load()).toEqual([entry]);
    const bodies: unknown[] = [];
    sendOnLeave(outbox.load(), (_input, init) => {
      bodies.push(JSON.parse(String(init.body)));
      return Promise.resolve(null);
    });
    expect(bodies).toEqual([{ args: { sessionId: "s1", text: "", files: [report.id] }, opId: "a" }]);
  });

  test("keeps each person's unsent messages apart, in the order they were written, and drops broken ones", () => {
    const mine = browserOutbox(localStorage, "u1");
    const theirs = browserOutbox(localStorage, "u2");
    mine.save({ sessionId: "s1", opId: "b", text: "iki", at: 20 });
    mine.save({ sessionId: "s1", opId: "a", text: "bir", at: 10 });
    theirs.save({ sessionId: "s9", opId: "c", text: "başkası", at: 5 });
    localStorage.setItem("apex.outbox.v1:u1:bozuk", "{");
    expect(mine.load().map((entry) => entry.text)).toEqual(["bir", "iki"]);
    expect(localStorage.getItem("apex.outbox.v1:u1:bozuk")).toBeNull();
    mine.remove("a");
    expect(mine.load().map((entry) => entry.opId)).toEqual(["b"]);
    expect(theirs.load().map((entry) => entry.opId)).toEqual(["c"]);
  });

  test("on leaving, unsent messages go out with keepalive within the size the browser allows", () => {
    const calls: { input: string; init: RequestInit }[] = [];
    const sent = sendOnLeave(
      [
        { sessionId: "s1", opId: "a", text: "kısa", at: 1 },
        { sessionId: "s1", opId: "b", text: "x".repeat(70_000), at: 2 },
        { sessionId: "s2", opId: "c", text: "bir daha", at: 3 },
      ],
      (input, init) => {
        calls.push({ input, init });
        return Promise.resolve(null);
      },
    );
    expect(sent).toBe(2);
    expect(calls.map((call) => call.input)).toEqual(["/api/op/sessions.send", "/api/op/sessions.send"]);
    expect(calls.every((call) => call.init.keepalive === true && call.init.method === "POST")).toBe(true);
    expect(calls.map((call) => JSON.parse(String(call.init.body)))).toEqual([
      { args: { sessionId: "s1", text: "kısa" }, opId: "a" },
      { args: { sessionId: "s2", text: "bir daha" }, opId: "c" },
    ]);
  });
});
