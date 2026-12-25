import { afterEach, describe, expect, test } from "bun:test";
import { HubError } from "@apex-hub/protocol";
import { createFiles, type FilePort, type KeptFile, type UploadEvents } from "@apex-hub/web-chat";
import type { StorageEvents } from "./drafts";
import { browserFiles, FILE_KEEP_MS } from "./kept-files";

afterEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

const fileId = (n: number): string => `0d9f8c1e-1111-4222-8333-${String(n).padStart(12, "0")}`;
const kept = (n: number, change: Partial<KeptFile> = {}): KeptFile => ({
  id: fileId(n),
  name: `${n}.pdf`,
  size: 2048,
  mediaType: "application/pdf",
  image: false,
  sessionId: "s1",
  addedAt: 1000 + n,
  uploadedAt: 2000 - n,
  ...change,
});
const names = (port: FilePort, sessionId = "s1"): string[] => port.list(sessionId).map((chip) => chip.name);
const key = (n: number, sessionId = "s1", userId = "u1"): string =>
  `apex.file.v1:${userId}:${sessionId}:${fileId(n)}`;

class Tabs {
  private readonly listeners = new Map<string, Set<(event: StorageEvent) => void>>();
  private readonly late: (() => void)[] = [];

  events(tab: string): StorageEvents {
    const own = new Set<(event: StorageEvent) => void>();
    this.listeners.set(tab, own);
    return {
      addEventListener: (_type, listener) => own.add(listener),
      removeEventListener: (_type, listener) => own.delete(listener),
    };
  }

  storage(tab: string): Storage {
    const tell = (name: string, newValue: string | null): void => {
      this.late.push(() => {
        for (const [other, own] of this.listeners) {
          if (other !== tab) {
            for (const listener of own) {
              listener(new StorageEvent("storage", { key: name, newValue }));
            }
          }
        }
      });
    };
    return new Proxy(localStorage, {
      get: (target, name) => {
        if (name === "setItem") {
          return (item: string, value: string): void => {
            target.setItem(item, value);
            tell(item, value);
          };
        }
        if (name === "removeItem") {
          return (item: string): void => {
            target.removeItem(item);
            tell(item, null);
          };
        }
        const value: unknown = Reflect.get(target, name, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  }

  arrive(): void {
    for (const event of this.late.splice(0)) {
      event();
    }
  }
}

interface Tab {
  readonly port: FilePort;
  readonly discarded: string[];
  add(n: number): void;
}

function openTab(tabs: Tabs, name: string, from: number): Tab {
  const discarded: string[] = [];
  let next = from;
  let events: UploadEvents | null = null;
  const port = createFiles(
    {
      upload: (_input, given) => {
        events = given;
        return () => undefined;
      },
      discard: (id) => {
        discarded.push(id);
      },
      warm: () => undefined,
    },
    () => fileId(next),
    browserFiles(tabs.storage(name), sessionStorage, "u1", tabs.events(name)),
  );
  return {
    port,
    discarded,
    add(n) {
      next = n;
      port.add("s1", [new File(["x"], `${n}.pdf`)]);
      events?.finished({
        id: fileId(n),
        name: `${n}.pdf`,
        size: 1,
        mediaType: "application/pdf",
        image: false,
      });
    },
  };
}

describe("files kept over a reload", () => {
  test("each person's files come back in the order they were added, and old or broken ones are dropped for everybody", () => {
    const now = 1900 + FILE_KEEP_MS;
    const mine = browserFiles(localStorage, sessionStorage, "u1", null, () => now);
    const theirs = browserFiles(localStorage, sessionStorage, "u2", null, () => now);
    mine.save(kept(3));
    mine.save(kept(2));
    mine.save(kept(4, { sessionId: "s2" }));
    theirs.save(kept(5));
    theirs.save(kept(6, { uploadedAt: 1899 }));
    localStorage.setItem(key(7), "{bozuk");
    localStorage.setItem(key(8), JSON.stringify({ ...kept(8), size: "çok" }));
    localStorage.setItem(key(9), JSON.stringify({ ...kept(9), uploadedAt: undefined }));
    localStorage.setItem(key(10), JSON.stringify({ ...kept(10), addedAt: "dün" }));
    localStorage.setItem("apex.draft.v1:u1:s1", "{bozuk");
    expect(mine.load()).toEqual({ files: [kept(2), kept(3), kept(4, { sessionId: "s2" })], cut: [] });
    expect(Object.keys(localStorage).sort()).toEqual(
      [key(2), key(3), key(4, "s2"), key(5, "s1", "u2"), "apex.draft.v1:u1:s1"].sort(),
    );
    mine.remove("s1", fileId(3));
    expect(mine.load().files.map((file) => file.name)).toEqual(["2.pdf", "4.pdf"]);
  });

  test("a storage that is full or closed never throws, and the file stays in the message box", () => {
    const full: Storage = new Proxy(localStorage, {
      get: (target, name) => {
        if (name === "setItem" || name === "removeItem" || name === "key") {
          return () => {
            throw new Error("QuotaExceededError");
          };
        }
        return name === "length" ? 1 : Reflect.get(target, name, target);
      },
    });
    const port = createFiles(
      {
        upload: (input, events) => {
          events.finished({ ...kept(1), id: input.id });
          return () => undefined;
        },
        discard: () => undefined,
        warm: () => undefined,
      },
      () => fileId(1),
      browserFiles(full, full, "u1", null),
    );
    port.add("s1", [new File(["x"], "1.pdf")]);
    expect(names(port)).toEqual(["1.pdf"]);
    expect(() => port.leave()).not.toThrow();
    expect(port.take("s1")).toHaveLength(1);
  });

  test("a file sent in one tab leaves the other one too and does not come back there, not even after a write from it", () => {
    const tabs = new Tabs();
    const a = openTab(tabs, "a", 1);
    const b = openTab(tabs, "b", 5);
    a.add(1);
    tabs.arrive();
    expect(names(b.port)).toEqual(["1.pdf"]);
    expect(a.port.take("s1").map((file) => file.name)).toEqual(["1.pdf"]);
    b.add(5);
    expect(Object.keys(localStorage)).toEqual([key(5)]);
    tabs.arrive();
    expect([names(a.port), names(b.port)]).toEqual([["5.pdf"], ["5.pdf"]]);
    expect(names(openTab(tabs, "c", 9).port)).toEqual(["5.pdf"]);
    b.port.remove("s1", fileId(5));
    tabs.arrive();
    expect([names(a.port), a.discarded, b.discarded]).toEqual([[], [], [fileId(5)]]);
  });

  test("a storage event that comes late never brings a file back that is gone by now", () => {
    const tabs = new Tabs();
    const a = openTab(tabs, "a", 1);
    const b = openTab(tabs, "b", 5);
    a.add(1);
    a.port.take("s1");
    const seen: string[][] = [];
    b.port.watch(() => seen.push(names(b.port)));
    tabs.arrive();
    expect([seen, names(b.port)]).toEqual([[], []]);
  });

  test("a refused message brings its files back in every tab, the ones the hub lost only where they were sent", () => {
    const tabs = new Tabs();
    const a = openTab(tabs, "a", 1);
    const b = openTab(tabs, "b", 5);
    a.add(1);
    a.add(2);
    const sent = a.port.take("s1");
    tabs.arrive();
    const refusal = new HubError("not_found", "gone", false, { problem: "gone", ids: [fileId(2)] });
    a.port.giveBack("s1", sent, refusal);
    tabs.arrive();
    expect(a.port.list("s1").map((chip) => `${chip.name} ${chip.state}`)).toEqual([
      "1.pdf ready",
      "2.pdf failed",
    ]);
    expect(names(b.port)).toEqual(["1.pdf"]);
  });

  test("uploads that a page left unfinished are told to the next page of the same tab, once", () => {
    const keep = (userId = "u1") => browserFiles(localStorage, sessionStorage, userId, null);
    keep().leave(["s1", "s3"]);
    expect(Object.keys(localStorage)).toEqual([]);
    expect(keep("u2").load().cut).toEqual([]);
    expect(keep().load().cut).toEqual(["s1", "s3"]);
    expect(keep().load().cut).toEqual([]);
    keep().leave(["s1"]);
    keep().leave([]);
    expect(keep().load().cut).toEqual([]);
    sessionStorage.setItem("apex.cut.v1:u1", '{"s1":1}');
    expect(keep().load().cut).toEqual([]);
  });
});
