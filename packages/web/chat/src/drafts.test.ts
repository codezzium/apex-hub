import { describe, expect, test } from "bun:test";
import { memoryDrafts, restoreDraft, sameDraft } from "./drafts";

describe("drafts", () => {
  test("a refused message comes back alone, in front of newer text, and never twice", () => {
    const port = memoryDrafts();
    restoreDraft(port, "s1", "reddedilen");
    expect(port.read("s1")).toBe("reddedilen");
    restoreDraft(port, "s1", "reddedilen");
    expect(port.read("s1")).toBe("reddedilen");
    port.write("s2", "sonradan yazılan");
    restoreDraft(port, "s2", "reddedilen");
    restoreDraft(port, "s2", "reddedilen");
    expect(port.read("s2")).toBe("reddedilen\n\nsonradan yazılan");
    port.write("s3", "   ");
    restoreDraft(port, "s3", "reddedilen");
    expect(port.read("s3")).toBe("reddedilen");
  });

  test("memory drafts tell every watcher about each write until it stops watching", () => {
    const port = memoryDrafts();
    const seen: string[] = [];
    const stop = port.watch((sessionId, text) => seen.push(`${sessionId}=${text}`));
    port.write("s1", "yazı");
    port.write("s1", " ");
    stop();
    port.write("s1", "sonra");
    expect(seen).toEqual(["s1=yazı", "s1= "]);
    expect(port.read("s1")).toBe("sonra");
  });

  test("blank texts count as the same draft", () => {
    expect([sameDraft("", "  "), sameDraft("a", "a"), sameDraft("a", "a "), sameDraft("", "a")]).toEqual([
      true,
      true,
      false,
      false,
    ]);
  });
});
