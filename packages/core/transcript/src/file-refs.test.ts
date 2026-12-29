import { expect, test } from "bun:test";
import { fileRef, linkRef, sentFiles, toolFile, toolLabel, unixPath } from "./file-refs";
import { toolSummary } from "./present";

const at = (path: string, line: number | null = null) => ({ path, line });

test("text is a file only when it looks like one", () => {
  const same = [
    "/home/dev/shop/panel-limit.md",
    "~/.claude/CLAUDE.md",
    "app/[locale]/(dashboard)/page.tsx",
    ".env",
    ".env.local",
    "Dockerfile",
    "rapor.docx",
    "/home/dev/çalışma/ödeme şu.md",
    "/home/dev/files/07 12 2026/Cihaz durumu 07.12.2026 - eksikler.xlsx",
    "/home/dev/raporlar/Ayşe'nin notu – özet & plan.md",
    "../shop/cart.ts",
    "./cart.ts",
    "/etc/hosts",
    "src/shop/cart",
    "docs/ödeme planı.md",
    "büyük.bin",
    "/home/dev/yedek dosyası/kasım.qcow2",
  ];
  expect(same.map(fileRef)).toEqual(same.map((path) => at(path)));
  expect(fileRef("src/shop/web/files.py:42")).toEqual(at("src/shop/web/files.py", 42));
  expect(fileRef("src/shop/web/files.py:42:7")).toEqual(at("src/shop/web/files.py", 42));
  expect(fileRef("cart.ts:42-51")).toEqual(at("cart.ts", 42));
  expect(fileRef("README.md#L7")).toEqual(at("README.md", 7));
  expect(fileRef("README.md#L7-L9")).toEqual(at("README.md", 7));
  expect(fileRef("/home/dev/my app/not şu.md:4")).toEqual(at("/home/dev/my app/not şu.md", 4));
});

test("commands, addresses, words and folders are no files", () => {
  const none = [
    "",
    "/",
    "~",
    "delete",
    "os.path",
    "self.db",
    ".log-pin-in",
    "and/or",
    "12:30",
    "src/shop/",
    "/home/dev/my app",
    "git add foo.py",
    "git add src/foo.py",
    "bun test/run.ts --only x.md",
    "docs/ödeme planı",
    "rm -rf /tmp/x.md",
    "/usr/bin/python -m tool.py",
    "/usr/bin/python --version x.md",
    "/sessions/{id}/send",
    "https://example.com/a.md",
    `/home/${"a".repeat(1100)}.md`,
  ];
  expect(none.filter((text) => fileRef(text) !== null)).toEqual([]);
});

test("a link is a file unless it is an address, a part of the page or hides signs", () => {
  expect(linkRef("docs/k%C4%B1lavuz%20bir.md")).toEqual(at("docs/kılavuz bir.md"));
  expect(linkRef("/home/x/a.py:12")).toEqual(at("/home/x/a.py", 12));
  expect(linkRef("src/cart.ts#L4-L9")).toEqual(at("src/cart.ts", 4));
  expect(linkRef("file:///home/x/a.py")).toEqual(at("/home/x/a.py"));
  expect(linkRef("100%.md")).toEqual(at("100%.md"));
  const none = [
    "https://a.b/c.md",
    "HTTP://a.b/c",
    "mailto:a@b.c",
    "javascript:alert(1)",
    "data:text/html,x",
    "//evil.example.com/a.md",
    "#top",
    "?a=1",
    "",
    "a%00b.md",
    "a%E2%80%AEdm.exe",
  ];
  expect(none.filter((href) => linkRef(href) !== null)).toEqual([]);
});

test("a tool names its file in full, and only a tool that works on one", () => {
  const long = `/home/dev/${"a".repeat(300)}.md`;
  expect(toolFile("Read", { file_path: long })).toBe(long);
  expect(toolFile("NotebookEdit", { notebook_path: "/srv/a.ipynb" })).toBe("/srv/a.ipynb");
  expect(toolFile("Bash", { file_path: "/srv/a.md" })).toBeNull();
  expect([null, {}, { file_path: 3 }, { file_path: "" }].map((input) => toolFile("Edit", input))).toEqual([
    null,
    null,
    null,
    null,
  ]);
});

test("a path of Windows gets the name the shell on that machine gives it", () => {
  expect(unixPath("D:\\Oyunlar\\köy game")).toBe("/d/Oyunlar/köy game");
  expect(unixPath("c:/Users/me")).toBe("/c/Users/me");
  for (const path of ["/srv/app", "C:", "notes/a:/b", "\\\\server\\share", "a\\b"]) {
    expect(unixPath(path)).toBe(path);
  }
  expect(fileRef("D:\\Oyunlar\\game\\main.ts:12")).toEqual(at("/d/Oyunlar/game/main.ts", 12));
  expect(linkRef("D:/Oyunlar/alt%20klas%C3%B6r/yeni.md")).toEqual(at("/d/Oyunlar/alt klasör/yeni.md"));
  expect(linkRef("file:///C:/Users/me/a.md#L3")).toEqual(at("/c/Users/me/a.md", 3));
  expect(toolFile("Edit", { file_path: "D:\\Oyunlar\\a.ts" })).toBe("/d/Oyunlar/a.ts");
});

test("files that claude sends are named once each, by both names of the tool", () => {
  const input = { files: ["D:\\Oyun\\a.jpg", "/srv/b.pdf", "/srv/b.pdf", 3, ""], caption: " İki dosya " };
  for (const name of ["mcp__apex-hub__send_files", "SendUserFile"]) {
    expect(sentFiles(name, input)).toEqual({
      files: [
        { path: "/d/Oyun/a.jpg", name: "a.jpg" },
        { path: "/srv/b.pdf", name: "b.pdf" },
      ],
      caption: "İki dosya",
    });
    expect([toolLabel(name), toolSummary(name, input)]).toEqual(["Send", "a.jpg, b.pdf"]);
    expect([toolFile(name, input), toolFile(name, { files: ["/srv/b.pdf"] })]).toEqual([null, "/srv/b.pdf"]);
  }
  expect(sentFiles("Bash", input)).toBeNull();
  expect([null, {}, { files: [] }, { files: [7] }].map((given) => sentFiles("SendUserFile", given))).toEqual([
    null,
    null,
    null,
    null,
  ]);
  expect(toolLabel("Bash")).toBe("Bash");
});
