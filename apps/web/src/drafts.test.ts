import { describe, expect, test } from "bun:test";
import { restoreDraft } from "@apex-hub/web-chat";
import { browserDrafts, DRAFT_KEEP_MS, type StorageEvents } from "./drafts";

class MemoryStorage {
  readonly values = new Map<string, string>();
  full = false;

  get length(): number {
    return this.values.size;
  }

  key(index: number): string | null {
    return [...this.values.keys()][index] ?? null;
  }

  getItem(name: string): string | null {
    return this.values.get(name) ?? null;
  }

  setItem(name: string, value: string): void {
    if (this.full) {
      throw new Error("QuotaExceededError");
    }
    this.values.set(name, value);
  }

  removeItem(name: string): void {
    this.values.delete(name);
  }
}

class Events implements StorageEvents {
  readonly listeners = new Set<(event: StorageEvent) => void>();

  addEventListener(_type: "storage", listener: (event: StorageEvent) => void): void {
    this.listeners.add(listener);
  }

  removeEventListener(_type: "storage", listener: (event: StorageEvent) => void): void {
    this.listeners.delete(listener);
  }

  fire(key: string | null, newValue: string | null): void {
    for (const listener of this.listeners) {
      listener(new StorageEvent("storage", { key, newValue }));
    }
  }
}

describe("browser drafts", () => {
  test("keep each person's text per session for thirty days and drop blank ones", () => {
    const storage = new MemoryStorage();
    let now = 1_000_000;
    const ayse = browserDrafts(storage, "u1", null, () => now);
    const mert = browserDrafts(storage, "u2", null, () => now);
    ayse.write("s1", "yarım mesaj");
    expect([ayse.read("s1"), mert.read("s1"), ayse.read("s2")]).toEqual(["yarım mesaj", "", ""]);
    expect([...storage.values.keys()]).toEqual(["apex.draft.v1:u1:s1"]);
    ayse.write("s1", "  \n ");
    expect(storage.values.size).toBe(0);

    ayse.write("s1", "eski");
    mert.write("s9", "yeni");
    now += DRAFT_KEEP_MS + 1;
    mert.write("s8", "taze");
    expect(ayse.read("s1")).toBe("");
    expect(storage.values.has("apex.draft.v1:u1:s1")).toBe(false);
    mert.prune();
    expect([...storage.values.keys()]).toEqual(["apex.draft.v1:u2:s8"]);
  });

  test("a full or broken storage and junk values never throw", () => {
    const storage = new MemoryStorage();
    const drafts = browserDrafts(storage, "u1", null);
    storage.full = true;
    expect(() => drafts.write("s1", "sığmadı")).not.toThrow();
    expect(drafts.read("s1")).toBe("sığmadı");
    expect(storage.values.size).toBe(0);
    storage.full = false;
    storage.values.set("apex.draft.v1:u1:s2", "{bozuk");
    storage.values.set("apex.draft.v1:u1:s3", JSON.stringify({ text: 5, at: Date.now() }));
    expect([drafts.read("s2"), drafts.read("s3")]).toEqual(["", ""]);
    expect(storage.values.size).toBe(0);
  });

  test("every write reaches this page's watchers as typed, until they stop watching", () => {
    const events = new Events();
    const drafts = browserDrafts(new MemoryStorage(), "u1", events);
    const seen: string[] = [];
    const stop = drafts.watch((sessionId, text) => seen.push(`${sessionId}=${text}`));
    drafts.write("s1", "bu sayfa");
    drafts.write("s1", "  ");
    drafts.write("s2", "");
    expect(seen).toEqual(["s1=bu sayfa", "s1=  ", "s2="]);
    stop();
    drafts.write("s1", "sonra");
    events.fire("apex.draft.v1:u1:s1", null);
    expect(seen).toHaveLength(3);
    expect(events.listeners.size).toBe(0);
  });

  test("another tab's change of this person's drafts is passed on, other keys are not", () => {
    const events = new Events();
    const storage = new MemoryStorage();
    const drafts = browserDrafts(storage, "u1", events);
    const seen: string[] = [];
    const stop = drafts.watch((sessionId, text) => seen.push(`${sessionId}=${text}`));
    const elsewhere = (key: string, text: string | null): void => {
      const value = text === null ? null : JSON.stringify({ text, at: Date.now() });
      if (value === null) {
        storage.removeItem(key);
      } else {
        storage.setItem(key, value);
      }
      events.fire(key, value);
    };
    elsewhere("apex.draft.v1:u1:s1", "öteki sekme");
    elsewhere("apex.draft.v1:u1:s1", null);
    elsewhere("apex.draft.v1:u2:s1", "başkası");
    elsewhere("apex.outbox.v1:u1:x", "{}");
    events.fire(null, null);
    expect(seen).toEqual(["s1=öteki sekme", "s1="]);
    stop();
    events.fire("apex.draft.v1:u1:s1", null);
    expect(seen).toHaveLength(2);
  });

  test("text the full storage could not keep is still read back, so a returned message is put in front of it", () => {
    const storage = new MemoryStorage();
    const drafts = browserDrafts(storage, "u1", null);
    storage.full = true;
    drafts.write("s1", "sonradan yazılan");
    expect(drafts.read("s1")).toBe("sonradan yazılan");
    restoreDraft(drafts, "s1", "reddedilen");
    expect(drafts.read("s1")).toBe("reddedilen\n\nsonradan yazılan");
    storage.full = false;
    drafts.write("s1", "");
    expect(drafts.read("s1")).toBe("");
  });

  test("a late storage event never brings back an older text than the one stored now", () => {
    const events = new Events();
    const storage = new MemoryStorage();
    const drafts = browserDrafts(storage, "u1", events);
    const seen: string[] = [];
    drafts.watch((sessionId, text) => seen.push(`${sessionId}=${text}`));
    storage.setItem("apex.draft.v1:u1:s1", JSON.stringify({ text: "şimdiki", at: Date.now() }));
    events.fire("apex.draft.v1:u1:s1", JSON.stringify({ text: "eski", at: Date.now() }));
    storage.removeItem("apex.draft.v1:u1:s1");
    events.fire("apex.draft.v1:u1:s1", JSON.stringify({ text: "daha eski", at: Date.now() }));
    expect(seen).toEqual(["s1=şimdiki", "s1="]);
  });
});
