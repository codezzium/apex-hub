const HASH = "a".repeat(40);
const TRACKED = [
  ["src/cart/total.ts", "M", 5, 1],
  ["src/cart/index.ts", "M", 1, 0],
  ["docs/ödeme planı.md", "A", 3, 0],
  ["public/logo.png", "M", null, null],
  ["src/old-prices.ts", "D", 0, 24],
] as const;
const FRESH = [["src/cart/discount.ts", 420]] as const;
const INNER = ["vendor/theme"] as const;

const PATCHES: Readonly<Record<string, string>> = {
  "src/cart/total.ts": `diff --git a/src/cart/total.ts b/src/cart/total.ts
--- a/src/cart/total.ts
+++ b/src/cart/total.ts
@@ -98,7 +98,11 @@ import { round } from './money';
 
 export function total(items) {
-  let sum = 0;
+  const part0 = items[0].price * items[0].count;
+  const part1 = items[1].price * items[1].count;
+  const part2 = items[2].price * items[2].count;
+  const part3 = items[3].price * items[3].count;
+  const sum = part0 + part1 + part2 + part3;
   return round(sum);
 }
`,
  "src/cart/index.ts": `diff --git a/src/cart/index.ts b/src/cart/index.ts
--- a/src/cart/index.ts
+++ b/src/cart/index.ts
@@ -1,2 +1,3 @@
 export * from "./total";
+export * from "./discount";
 export * from "./lines";
`,
  "docs/ödeme planı.md": `diff --git a/docs/plan.md b/docs/plan.md
new file mode 100644
--- /dev/null
+++ b/docs/plan.md
@@ -0,0 +1,3 @@
+# Ödeme planı
+
+Önce sepet, sonra indirim, en son ödeme.
`,
  "public/logo.png": "Binary files a/public/logo.png and b/public/logo.png differ\n",
};

const removed = (path: string, count: number): string =>
  `--- a/${path}\n+++ /dev/null\n@@ -1,${count} +0,0 @@\n${Array.from({ length: count }, (_, at) => `-export const price${at} = ${at * 10};`).join("\n")}\n`;

const added = (path: string, count: number): string =>
  `--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,${count} @@\n${Array.from({ length: count }, (_, at) => `+export const discount${at} = ${at % 7} * 0.05;`).join("\n")}\n`;

const NO_FILE = "000000";
const FILE = "100644";

export function worktreeAnswer(): string {
  const records = TRACKED.map(([path, letter]) => {
    const before = letter === "A" ? NO_FILE : FILE;
    const now = letter === "D" ? NO_FILE : FILE;
    return `1 ${letter === "A" ? "A." : `.${letter}`} N... ${before} ${now} ${now} ${HASH} ${HASH} ${path}`;
  });
  return [
    "",
    "/apex-worktree",
    "ok",
    "",
    "cart-discount",
    ...records,
    ...FRESH.map(([path]) => `? ${path}`),
    ...INNER.map((path) => `S ${path}`),
    "/0/0",
    ...TRACKED.map(([path, , plus, minus]) => `${plus ?? "-"}\t${minus ?? "-"}\t${path}`),
    "/0/0",
    ...FRESH.map(([path, count]) => `./${path}\0${count}\n`),
    "/end",
    "",
  ].join("\0");
}

export function patchAnswer(path: string): string {
  const fresh = FRESH.find(([name]) => name === path);
  const patch = PATCHES[path] ?? (fresh === undefined ? removed(path, 24) : added(path, fresh[1]));
  return `/apex-patch\0${patch}\0\u0030\0/end\0`;
}

export function entriesAnswer(folder: string): string {
  const entries: Readonly<Record<string, readonly string[]>> = {
    "": ["ddocs", "dsrc", "dtests", "f.gitignore", "fREADME.md", "fpackage.json"],
    "src/": ["dcart", "dcomponents", "dpages", "fapp.tsx", "findex.ts"],
    "src/cart/": ["fdiscount.ts", "findex.ts", "ftotal.ts"],
  };
  return ["/apex-entries", ...(entries[folder] ?? []), "/end", ""].join("\0");
}
