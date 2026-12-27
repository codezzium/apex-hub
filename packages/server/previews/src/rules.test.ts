import { describe, expect, test } from "bun:test";
import { localAddress } from "@apex-hub/protocol";
import { labelFrom, previewAddress } from "./address";
import { createLearned } from "./learned";
import { gateOf, learnedRules, PatternError, plainPath, shownPatterns } from "./rules";
import { createViewers, VISIT_COOKIE, withoutVisit } from "./viewers";

const shown = (page: string, seen: Record<string, string>): readonly string[] =>
  shownPatterns({ scope: "page", rules: learnedRules(page, new Map(Object.entries(seen))) });

describe("a link in the chat", () => {
  test("is a site on the machine when it names this computer, a port from 1024 up and plain http", () => {
    expect(localAddress("http://127.0.0.1:8090/tr/games/x/?a=1#b")).toEqual({
      port: 8090,
      path: "/tr/games/x/?a=1#b",
    });
    for (const host of ["localhost", "0.0.0.0", "[::1]", "127.0.1.1", "LOCALHOST"]) {
      expect(localAddress(`http://${host}:3000`)).toEqual({ port: 3000, path: "/" });
    }
    for (const other of [
      "https://localhost:3000/",
      "http://localhost/",
      "http://localhost:80/",
      "http://localhost:1023/",
      "http://example.com:3000/",
      "http://localhost.example.com:3000/",
      "http://me:secret@localhost:3000/",
      "http://10.0.0.5:3000/",
      "localhost:3000",
      `http://localhost:3000/${"a".repeat(3000)}`,
    ]) {
      expect(localAddress(other)).toBeNull();
    }
  });
});

describe("the address of a preview", () => {
  test("stands below the domain that was set, with the machine and the port in its name", () => {
    const address = previewAddress("https://*.Preview.example.com/");
    expect(address.origin("deniz", 8090, "https://hub.example.com")).toBe(
      "https://deniz-8090.preview.example.com",
    );
    expect(address.origin("deniz", "*", "https://hub.example.com")).toBe(
      "https://deniz-*.preview.example.com",
    );
    expect(address.read("deniz-8090.preview.example.com")).toEqual({ label: "deniz", port: 8090 });
    expect(address.read("dev-box-2-8090.preview.example.com")).toEqual({ label: "dev-box-2", port: 8090 });
    for (const host of [
      "preview.example.com",
      "deniz.preview.example.com",
      "deniz-80.preview.example.com",
      "deniz-70000.preview.example.com",
      "-8090.preview.example.com",
      "a.deniz-8090.preview.example.com",
      "deniz-8090.example.com",
      "deniz-8090.localhost",
    ]) {
      expect(address.read(host)).toBeNull();
    }
  });

  test("needs no setting on the computer that runs the hub, and there is none elsewhere", () => {
    const address = previewAddress("");
    expect(address.origin("deniz", 8090, "http://127.0.0.1:8792")).toBe("http://deniz-8090.localhost:8792");
    expect(address.origin("deniz", 8090, "http://localhost")).toBe("http://deniz-8090.localhost");
    expect(address.read("deniz-8090.localhost")).toEqual({ label: "deniz", port: 8090 });
    expect(address.origin("deniz", 8090, "https://hub.example.com")).toBeNull();
    expect(address.origin("deniz", 8090, "http://192.168.1.4:8792")).toBeNull();
    expect(address.origin("deniz", 8090, "http://127.0.0.1:8792/x")).toBeNull();
    expect(address.origin("deniz", 8090, "nonsense")).toBeNull();
  });

  test("is refused when it is not a domain with a star before it", () => {
    for (const wrong of [
      "https://example.com",
      "https://*.",
      "https://*.exa mple.com",
      "http://*.example.com",
      "*.example.com",
      "https://*.example.com/path",
      "https://a*.example.com",
    ]) {
      expect(() => previewAddress(wrong)).toThrow("must look like");
    }
  });

  test("makes a name for every machine", () => {
    expect(labelFrom("Deniz")).toBe("deniz");
    expect(labelFrom("Işıl'ın Büyük Şeyi")).toBe("isil-in-buyuk-seyi");
    expect(labelFrom("---")).toBe("machine");
    expect(labelFrom("日本")).toBe("machine");
    expect(labelFrom("a".repeat(80))).toHaveLength(40);
  });
});

describe("what a page needs", () => {
  test("holds the frame its script put in, and the folders of what both load", () => {
    expect(
      shown("/tr/games/crates/", {
        "/static/core/css/app.css": "style",
        "/static/core/js/app.js": "script",
        "/play/crates/": "iframe",
        "/play/crates/assets/index.js": "script",
        "/play/crates/levels/1.json": "empty",
        "/covers/a/1.webp": "image",
        "/covers/b/1.webp": "image",
        "/covers/c/1.webp": "image",
        "/api/scores/": "empty",
      }),
    ).toEqual([
      "/tr/games/crates/",
      "/play/crates/*",
      "/covers/*",
      "/static/core/css/*",
      "/static/core/js/*",
      "/api/scores/",
    ]);
  });

  test("never opens the whole site or the pages beside it", () => {
    expect(shown("/", { "/app.js": "script", "/embed": "iframe", "/favicon.ico": "image" })).toEqual([
      "/",
      "/embed",
      "/app.js",
      "/favicon.ico",
    ]);
    expect(shown("/admin/report", { "/admin/logo.png": "image", "/admin/frame/": "iframe" })).toEqual([
      "/admin/report",
      "/admin/frame/*",
      "/admin/logo.png",
    ]);
    expect(
      shown("/docs/a/x", { "/docs/b/1.png": "image", "/docs/c/1.png": "image", "/docs/d/1.png": "image" }),
    ).toEqual(["/docs/a/x", "/docs/b/*", "/docs/c/*", "/docs/d/*"]);
    expect(shown("/x", { "/a/1.js": "script", "/b/1.js": "script", "/c/1.js": "script" })).toEqual([
      "/x",
      "/a/*",
      "/b/*",
      "/c/*",
    ]);
  });

  test("lets a page through a folder of pictures only when it was asked for as a page", () => {
    const rules = learnedRules(
      "/p",
      new Map([
        ["/media/a.png", "image"],
        ["/play/x/", "iframe"],
      ]),
    );
    const pass = gateOf({ scope: "page", rules });
    expect(pass("/p")).toBe("all");
    expect(pass("/p/")).toBeNull();
    expect(pass("/media/b.png")).toBe("no-pages");
    expect(pass("/play/x/deep/file")).toBe("all");
    expect(pass("/play/y/")).toBeNull();
    expect(pass("/")).toBeNull();
  });

  test("is learned from the page and from the frames in it, never from another page", () => {
    let now = 1000;
    const learned = createLearned(() => now);
    const note = (path: string, dest: string, referer: string | null) =>
      learned.note("m:8090", { path, dest, referer });
    note("/a", "document", null);
    note("/b", "document", "/a");
    note("/a.css", "style", "/a");
    note("/font.woff2", "font", "/a.css");
    note("/frame/", "iframe", "/a");
    note("/frame/x.js", "script", "/frame/");
    note("/b.js", "script", "/b");
    note("/lost.js", "script", null);
    expect([...(learned.page("m:8090", "/a")?.keys() ?? [])]).toEqual([
      "/a.css",
      "/font.woff2",
      "/frame/",
      "/frame/x.js",
    ]);
    expect([...(learned.page("m:8090", "/b")?.keys() ?? [])]).toEqual(["/b.js"]);
    expect(learned.page("m:8091", "/a")).toBeNull();
    expect(learned.page("m:8090", "/frame/")).toBeNull();
    now += 7 * 60 * 60 * 1000;
    expect(learned.page("m:8090", "/a")).toBeNull();
  });
});

describe("a pattern", () => {
  test("with a star covers everything the star stands for, and only whole paths", () => {
    const pass = gateOf({ scope: "pattern", regex: false, patterns: ["/tr/games/*", "/a.b"] });
    expect(pass("/tr/games/")).toBe("all");
    expect(pass("/tr/games/x/y")).toBe("all");
    expect(pass("/en/tr/games/x")).toBeNull();
    expect(pass("/a.b")).toBe("all");
    expect(pass("/axb")).toBeNull();
    expect(pass("/a.b/c")).toBeNull();
  });

  test("as a regular expression has to fit the whole path", () => {
    const pass = gateOf({
      scope: "pattern",
      regex: true,
      patterns: ["/(tr|en)/games/[a-z-]+/", "^/play/.*$"],
    });
    expect(pass("/tr/games/crates/")).toBe("all");
    expect(pass("/tr/games/crates/admin")).toBeNull();
    expect(pass("/x/tr/games/crates/")).toBeNull();
    expect(pass("/play/anything")).toBe("all");
  });

  test("that cannot be read is named, and one made to hang the hub does not", () => {
    for (const wrong of ["(", "[a", "(?=x)", "(a)\\1", "a{2000}"]) {
      expect(() => gateOf({ scope: "pattern", regex: true, patterns: ["/ok", wrong] })).toThrow(PatternError);
    }
    const pass = gateOf({ scope: "pattern", regex: true, patterns: ["(a|a)*b", "(.*)*(.*)*(.*)*x"] });
    const started = performance.now();
    expect(pass(`/${"a".repeat(2000)}`)).toBeNull();
    expect(performance.now() - started).toBeLessThan(500);
  });

  test("is asked about the path as it reads, and about none that hides another", () => {
    expect(plainPath("/tr/%C5%9Feker/")).toBe("/tr/şeker/");
    for (const wrong of [
      "/a/%2e%2e/b",
      "/a/../b",
      "/a%5Cb",
      "/a;x=1",
      "/a//b",
      "/a%252e",
      "/%",
      "/a%00",
      `/${"a".repeat(2100)}`,
    ]) {
      expect(plainPath(wrong)).toBeNull();
    }
  });
});

describe("the owner's visit", () => {
  test("begins with a ticket that works once, for one address and for a minute", () => {
    let now = 0;
    const viewers = createViewers(() => now);
    const ticket = viewers.ticket("u_1", "a-8090.localhost");
    expect(viewers.enter(ticket, "b-8090.localhost")).toBeNull();
    expect(viewers.enter(ticket, "a-8090.localhost")).toBeNull();
    const visit = viewers.enter(viewers.ticket("u_1", "a-8090.localhost"), "a-8090.localhost");
    const cookies = `x=1; ${VISIT_COOKIE}=${visit}`;
    expect(viewers.who(cookies, "a-8090.localhost")).toBe("u_1");
    expect(viewers.who(cookies, "a-8091.localhost")).toBeNull();
    expect(viewers.who(null, "a-8090.localhost")).toBeNull();
    expect(withoutVisit(cookies)).toBe("x=1");
    const late = viewers.ticket("u_1", "a-8090.localhost");
    now += 61_000;
    expect(viewers.enter(late, "a-8090.localhost")).toBeNull();
    now += 12 * 3_600_000;
    expect(viewers.who(cookies, "a-8090.localhost")).toBeNull();
  });

  test("ends when the person signs out", () => {
    const viewers = createViewers(() => 0);
    const visit = (user: string) => viewers.enter(viewers.ticket(user, "h"), "h");
    const [one, two] = [visit("u_1"), visit("u_2")];
    viewers.forget("u_1");
    expect(viewers.who(`${VISIT_COOKIE}=${one}`, "h")).toBeNull();
    expect(viewers.who(`${VISIT_COOKIE}=${two}`, "h")).toBe("u_2");
  });
});
