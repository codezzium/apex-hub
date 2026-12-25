import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { ERROR_CODES, HubError, isReasonKey, REASONS } from "@apex-hub/protocol";
import { ACCOUNTS_STRINGS } from "@apex-hub/web-accounts";
import { ACCOUNTS_PAGE_STRINGS } from "@apex-hub/web-accounts/page";
import { ADMIN_STRINGS } from "@apex-hub/web-admin/page";
import { CHAT_STRINGS } from "@apex-hub/web-chat";
import { createI18n, type I18n, LOCALES, type Locale, problemText, reasonText } from "@apex-hub/web-kit";
import { SIDEBAR_STRINGS } from "@apex-hub/web-sidebar";
import { SPACES_STRINGS } from "@apex-hub/web-spaces";
import { SPACES_PAGE_STRINGS } from "@apex-hub/web-spaces/page";
import { AUTH_STRINGS } from "./auth-strings";
import { loadWords } from "./late";
import { LATER_STRINGS } from "./later-strings";
import { APP_STRINGS } from "./strings";

const i18n = createI18n("en");
await loadWords(i18n);

const placeholders = (text: string): string[] =>
  [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1] ?? "");

const sentences = (l: Locale, key: string): string[] =>
  [`problem.${key}`, `problem.${key}.next`].flatMap((id) => (i18n.has(id, l) ? [i18n.as(l).t(id)] : []));

describe("the words for the hub's reasons", () => {
  test("every reason and every error code has a sentence in every language", () => {
    const missing = LOCALES.flatMap((l) => [
      ...Object.keys(REASONS).flatMap((key) => (i18n.has(`problem.${key}`, l) ? [] : [`${l} ${key}`])),
      ...ERROR_CODES.flatMap((code) => (i18n.has(`problem.code.${code}`, l) ? [] : [`${l} code.${code}`])),
    ]);
    expect(missing).toEqual([]);
  });

  test("both languages say what to do for the same reasons", () => {
    const [first, ...others] = LOCALES;
    for (const key of Object.keys(REASONS)) {
      for (const l of others) {
        expect({ key, l, next: i18n.has(`problem.${key}.next`, l) }).toEqual({
          key,
          l,
          next: i18n.has(`problem.${key}.next`, first),
        });
      }
    }
  });

  test("a sentence only names what the hub sends with its reason", () => {
    const unknown = LOCALES.flatMap((l) =>
      Object.entries(REASONS).flatMap(([key, { params }]) =>
        sentences(l, key)
          .flatMap(placeholders)
          .filter((name) => !params.some((param) => param === name))
          .map((name) => `${l} ${key} {${name}}`),
      ),
    );
    expect(unknown).toEqual([]);
  });

  test("no sentence is a code, is empty, or lacks its full stop", () => {
    const odd = LOCALES.flatMap((l) =>
      [...Object.keys(REASONS), ...ERROR_CODES.map((code) => `code.${code}`)].flatMap((key) =>
        sentences(l, key)
          .filter((text) => !/[.?!:}]$/.test(text) || isReasonKey(text) || !/\s/.test(text))
          .map((text) => `${l} ${key}: ${text}`),
      ),
    );
    expect(odd).toEqual([]);
  });

  test("a refusal of any reason or code never shows a code or the hub's English on a Turkish page", () => {
    const tr = i18n.as("tr");
    for (const [key, { code, text, params }] of Object.entries(REASONS)) {
      const given = Object.fromEntries(params.map((name) => [name, "§"]));
      const said = problemText(tr, new HubError(code, text, false, { problem: key, params: given }));
      expect(said.key).toBe(key);
      expect(said.why).toBe(tr.t(`problem.${key}`, given));
      const bare = problemText(tr, new HubError(code, text, false, { problem: key }));
      expect(bare.why).not.toMatch(/\{\w+\}/);
      expect([bare.why, bare.next]).not.toContain(text);
    }
    for (const code of ERROR_CODES) {
      expect(problemText(tr, new HubError(code, "english words")).why).toBe(tr.t(`problem.code.${code}`));
    }
    expect(problemText(tr, new Error("english words"))).toEqual({
      why: tr.t("problem.code.internal"),
      next: tr.t("problem.code.internal.next"),
    });
    expect(reasonText(tr, { problem: "from_a_newer_hub" }, "machine_offline").why).toBe(
      tr.t("problem.code.machine_offline"),
    );
  });
});

test("an SSH server that is too old is told alike on the card and in the chat, without the hub's own words", () => {
  for (const l of LOCALES) {
    const words = i18n.as(l);
    const raw = "needs the OpenSSH client";
    const probe = words.t("problem.probe_handshake", { host: "ev", detail: raw });
    expect(probe).toBe(words.t("problem.machine_handshake", { machine: "ev", detail: raw }));
    expect(probe).not.toContain(raw);
  }
});

const root = join(import.meta.dir, "..", "..", "..");

function sources(folder: string): string[] {
  return readdirSync(join(root, folder), { recursive: true, encoding: "utf8" })
    .filter((name) => /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) && !name.includes("node_modules"))
    .map((name) => join(root, folder, name));
}

interface Call {
  readonly words: string;
  readonly given: ReadonlySet<string> | null;
}

function argumentsAt(text: string, from: number): readonly string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = "";
  let start = from;
  for (let at = from; at < text.length; at++) {
    const sign = text[at] ?? "";
    if (quote !== "") {
      quote = sign === quote && text[at - 1] !== "\\" ? "" : quote;
    } else if (/["'`]/.test(sign)) {
      quote = sign;
    } else if (/[([{]/.test(sign)) {
      depth += 1;
    } else if (/[)\]}]/.test(sign)) {
      if (depth === 0) {
        return [...parts, text.slice(start, at)];
      }
      depth -= 1;
    } else if (sign === "," && depth === 0) {
      parts.push(text.slice(start, at));
      start = at + 1;
    }
  }
  return parts;
}

function namesIn(params: string): ReadonlySet<string> | null {
  const inside = params.trim();
  if (inside === "") {
    return new Set();
  }
  if (!inside.startsWith("{") || inside.includes("...")) {
    return null;
  }
  const entries = argumentsAt(`${inside.slice(1, -1)})`, 0);
  return new Set(entries.map((entry) => /^\s*(\w+)/.exec(entry)?.[1] ?? "").filter((name) => name !== ""));
}

function callsOfT(text: string): readonly Call[] {
  return [...text.matchAll(/(?<![\w$])t\(/g)].map((match) => {
    const [words = "", params = ""] = argumentsAt(text, (match.index ?? 0) + match[0].length);
    return { words, given: namesIn(params) };
  });
}

function keysIn(words: string, known: readonly string[]): readonly (readonly string[])[] {
  const plain = new Set([...words.matchAll(/"([^"]+)"/g)].map((match) => match[1] ?? ""));
  const made = [...words.matchAll(/`([^`]*)`/g)].map((match) => {
    const shape = (match[1] ?? "").replaceAll(".", "\\.").replace(/\$\{[^}]*\}/g, "[\\w-]+");
    return known.filter((key) => new RegExp(`^${shape}$`).test(key));
  });
  return [...known.filter((key) => plain.has(key)).map((key) => [key]), ...made];
}

describe("how the browser tells a failure", () => {
  const files = [...sources("packages/web"), ...sources("apps/web/src")];
  const read = files.map((file) => ({
    name: relative(root, file).replaceAll("\\", "/"),
    text: readFileSync(file, "utf8"),
  }));
  const using = (pattern: RegExp): string[] =>
    read.filter(({ text }) => pattern.test(text)).map(({ name }) => name);

  test("an error toast goes through the one way that names the action, the reason and what to do", () => {
    expect(using(/toast\.error\(/)).toEqual(["apps/web/src/returned.ts"]);
    const returned = read.find(({ name }) => name === "apps/web/src/returned.ts")?.text ?? "";
    for (const call of returned.split("toast.error(").slice(1)) {
      expect(call).toMatch(/^(words\.)?t\("app\.(returned|expired)"/);
      expect(call.slice(0, 400)).not.toMatch(/\.(code|message)\b/);
    }
  });

  test("no page shows the text or the code of an error", () => {
    expect(using(/\bmessageOf\b|error\.message\b|error\.code\s*[})]|String\(error\)/)).toEqual([]);
  });

  const all: readonly Readonly<Record<Locale, Readonly<Record<string, string>>>>[] = [
    APP_STRINGS,
    LATER_STRINGS,
    AUTH_STRINGS,
    ACCOUNTS_STRINGS,
    ACCOUNTS_PAGE_STRINGS,
    CHAT_STRINGS,
    SIDEBAR_STRINGS,
    SPACES_STRINGS,
    SPACES_PAGE_STRINGS,
    ADMIN_STRINGS,
  ];

  test("every text that has room for a name is given that name, so no {name} is left on a page", () => {
    const wanted = new Map<string, ReadonlySet<string>>();
    for (const strings of all) {
      for (const key of Object.keys(strings.en)) {
        wanted.set(key, new Set(LOCALES.flatMap((l) => placeholders(strings[l][key] ?? ""))));
      }
    }
    const missingIn = ({ words, given }: Call): readonly string[] =>
      given === null
        ? []
        : keysIn(words, [...wanted.keys()]).flatMap((group) => {
            const [first, ...others] = group.map((key) => wanted.get(key) ?? new Set<string>());
            return [...(first ?? [])]
              .filter((hole) => others.every((holes) => holes.has(hole)) && !given.has(hole))
              .map((hole) => `${group[0]} {${hole}}`);
          });
    const left = read.flatMap(({ name, text }) =>
      callsOfT(text).flatMap((call) => missingIn(call).map((hole) => `${name}: ${hole}`)),
    );
    expect(left).toEqual([]);
  });

  test("the check for left-over names sees a missing one", () => {
    const calls = callsOfT(
      'i18n.t(bad ? "a.one" : "a.two", { host, port: at(1, 2) }) + t("a.three") + t("b", rest)',
    );
    expect(calls.map(({ words, given }) => [keysIn(words, ["a.one", "a.two", "a.three"]), given])).toEqual([
      [[["a.one"], ["a.two"]], new Set(["host", "port"])],
      [[["a.three"]], new Set()],
      [[], null],
    ]);
    const made = ["`a.$", "{kind}`"].join("");
    expect(keysIn(made, ["a.one", "a.two", "b.one"])).toEqual([["a.one", "a.two"]]);
  });

  test("no string of the browser has room for a code", () => {
    const holes = all.flatMap((strings) =>
      LOCALES.flatMap((l) =>
        Object.entries(strings[l])
          .filter(([, text]) => /\{(code|message)\}/.test(text))
          .map(([key]) => `${l} ${key}`),
      ),
    );
    expect(holes).toEqual([]);
    const complete = (value: I18n): readonly string[] => value.missing("tr");
    const both = createI18n("tr");
    for (const strings of all) {
      const owner = Object.keys(strings.en)[0]?.split(".")[0] ?? "";
      for (const l of LOCALES) {
        both.add(owner, l, strings[l]);
      }
    }
    expect(complete(both)).toEqual([]);
  });
});
