import { afterEach, describe, expect, test } from "bun:test";
import { createI18n, LOCALES } from "@apex-hub/web-kit";
import { act, StrictMode, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { closeMentions, MentionMenu, type MentionPort, mentionAt, putMention, useMentions } from "./mentions";
import { CHAT_STRINGS } from "./strings";

let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const i18n = (() => {
  const value = createI18n("tr");
  for (const l of LOCALES) {
    value.add("chat", l, CHAT_STRINGS[l]);
  }
  return value;
})();

const nothing = (): void => undefined;

function mount(): HTMLElement {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  return container;
}

const split = (marked: string): { readonly text: string; readonly caret: number } => ({
  text: marked.replace("|", ""),
  caret: marked.indexOf("|"),
});

function spot(marked: string): readonly [word: string, query: string, quoted: boolean] | null {
  const { text, caret } = split(marked);
  const at = mentionAt(text, caret);
  return at === null ? null : [text.slice(at.from, at.to), at.query, at.quoted];
}

function put(marked: string, path: string): string {
  const { text, caret } = split(marked);
  const at = mentionAt(text, caret);
  if (at === null) {
    throw new Error(`no mention in ${marked}`);
  }
  const next = putMention(text, at, path);
  return `${next.text.slice(0, next.caret)}|${next.text.slice(next.caret)}`;
}

describe("the mention the caret stands in", () => {
  test("starts the text or follows white space, as claude reads it, not a bracket or a quote", () => {
    const before = ["", "look at ", "one\n", "\t"];
    expect(before.map((start) => spot(`${start}@src/in|`))).toEqual(
      before.map(() => ["@src/in", "src/in", false]),
    );
    const inside = ["(", "see [", "{", "<", '"', "say '", "`", "“", '="'];
    expect(inside.map((start) => spot(`${start}@src/in|`))).toEqual(inside.map(() => null));
    expect(spot("@|")).toEqual(["@", "", false]);
  });

  test("is no e-mail address and no @ inside a word", () => {
    const texts = [
      "dev@example|",
      "mail dev@example.com|",
      "<dev@example|>",
      '"John Doe"@example|',
      "dev's'@example|",
      "packages/@shop/ui|",
      "@src/index.ts dev@example|",
      "",
      "src|",
    ];
    expect(texts.map(spot)).toEqual(texts.map(() => null));
    expect(spot("@packages/@shop/u|")).toEqual(["@packages/@shop/u", "packages/@shop/u", false]);
  });

  test("ends at a space, a closing sign or a new line, and does not begin before the @", () => {
    const texts = ["|@src", "@src |", "@src a|", "@src\n|", "@src\nsrc|", "(@src)|", "(@app/(shop)/a)|"];
    const quoted = ['"@src"|', "'@src'|", "‘@src’|", "`@src`|", "“@src”|"];
    expect([...texts, ...quoted].map(spot)).toEqual([...texts, ...quoted].map(() => null));
  });

  test("reaches over the rest of the word, but not over what belongs to the sentence", () => {
    const cases = [
      ["look at @src/in|dex.ts now", "@src/index.ts"],
      ["look at @src/in|dex.ts, please", "@src/index.ts"],
      ["is it @src/in|?!", "@src/in"],
      ["(see @src/in|dex.ts).", "@src/index.ts"],
      ["f('see @src/in|dex.ts')", "@src/index.ts"],
      ["@app/(sh|op)/[[...slug]]/page.tsx.", "@app/(shop)/[[...slug]]/page.tsx"],
      ["@it's/wh|at", "@it's/what"],
      ['@|"hello world"', "@"],
    ] as const;
    expect(cases.map(([marked]) => spot(marked)?.[0])).toEqual(cases.map(([, word]) => word));
    expect(spot("look at @src/in|dex.ts")?.[1]).toBe("src/in");
  });

  test('@" goes on over spaces until its quote is closed', () => {
    expect(spot('see @"|')).toEqual(['@"', "", true]);
    expect(spot('see @"docs/my fi|')).toEqual(['@"docs/my fi', "docs/my fi", true]);
    const closed = ['@"docs/my file"|', '@"docs/my file" |', '@"docs/my file".|', '@"docs\nmy|'];
    expect(closed.map(spot)).toEqual(closed.map(() => null));
  });

  test('@" reaches to its closing quote, and without one only to the end of the word', () => {
    const cases = [
      ['see @"docs/my| file.txt" please', '@"docs/my file.txt"'],
      ['see @"|" please', '@""'],
      ['see @"docs/my |"', '@"docs/my "'],
      ['see @"docs/my| and more', '@"docs/my'],
      ['see @"docs/my fi|le and more', '@"docs/my file'],
      ['see @"docs/my| and he said "hello"', '@"docs/my'],
      ['see @"docs/my| and @"docs/other file"', '@"docs/my'],
      ['see @"docs/my|\nand a 5" pipe', '@"docs/my'],
      ['(see @"docs/my|)', '@"docs/my'],
    ] as const;
    expect(cases.map(([marked]) => spot(marked)?.[0])).toEqual(cases.map(([, word]) => word));
  });

  test("is the nearest one, also when an earlier quote was never closed", () => {
    expect(spot("@README.md and @src|")).toEqual(["@src", "src", false]);
    expect(spot('look at @"my docs/ and @src/i|')).toEqual(["@src/i", "src/i", false]);
    expect(spot("@src/a.ts @src/b|")).toEqual(["@src/b", "src/b", false]);
  });
});

describe("a picked path", () => {
  test("takes the place of the whole word, and a file is followed by one space", () => {
    expect(put("@|", "README.md")).toBe("@README.md |");
    expect(put("look at @src/in|", "src/index.ts")).toBe("look at @src/index.ts |");
    expect(put("look at @src/in|dex.tsx now", "src/index.ts")).toBe("look at @src/index.ts |now");
    expect(put("one\n@in|\ntwo", "src/index.ts")).toBe("one\n@src/index.ts |\ntwo");
    expect(put("(see @in|)", "src/index.ts")).toBe("(see @src/index.ts |)");
  });

  test("of a folder leaves the caret in it, without a space", () => {
    expect(put("look at @sr| now", "src/")).toBe("look at @src/| now");
    expect(put("look at @src/|", "src/cart/")).toBe("look at @src/cart/|");
  });

  test("is quoted when it holds more than plain letters, digits and . _ - /", () => {
    const plain = ["src/index.ts", ".env.example", "a_b/c-d.e2e.ts", "Makefile"];
    expect(plain.map((path) => put("@|", path))).toEqual(plain.map((path) => `@${path} |`));
    const special = [
      "docs/opening hours.md",
      "docs/iade-koşulları.md",
      "app/[id]/page.tsx",
      "a@2x.png",
      "a,b",
    ];
    expect(special.map((path) => put("@|", path))).toEqual(special.map((path) => `@"${path}" |`));
  });

  test("of a quoted folder is closed when the message goes out, because claude needs the second quote", () => {
    const cases = [
      ['look at @"my docs/', 'look at @"my docs/"'],
      ['@"my docs/ and tell me', '@"my docs/" and tell me'],
      ['@"my docs/\n@"iade koşulları/', '@"my docs/"\n@"iade koşulları/"'],
      ['@"my docs/prices.md" and @src/', '@"my docs/prices.md" and @src/'],
      ['he said "@a/b/" and @"x/"', 'he said "@a/b/" and @"x/"'],
      ['mail a@"b/', 'mail a@"b/'],
    ] as const;
    expect(cases.map(([text]) => closeMentions(text))).toEqual(cases.map(([, sent]) => sent));
  });

  test("of a quoted folder keeps the quote open, and the next pick closes it", () => {
    expect(put("see @my| please", "my docs/")).toBe('see @"my docs/| please');
    expect(put('see @"my docs/| please', "my docs/price list.md")).toBe(
      'see @"my docs/price list.md" |please',
    );
    expect(put('see @"my docs/old| list.md" please', "my docs/old/")).toBe('see @"my docs/old/| please');
    expect(put('see @"my docs/|', "src/index.ts")).toBe("see @src/index.ts |");
  });

  test("that holds a quote itself is written as it is, for a quoted one would end too early", () => {
    expect(put("@say|", 'say "hi".md')).toBe('@say "hi".md |');
  });

  test("ends the mention for a file, and goes on for a folder", () => {
    const files = ["src/index.ts", "docs/opening hours.md", "app/(shop)/page.tsx", 'say "hi".md'];
    expect(files.map((path) => spot(put("see @|, please", path)))).toEqual(files.map(() => null));
    const folders = ["src/", "my docs/", "app/(shop)/", "packages/@shop/", "ödemeler/"];
    expect(folders.map((path) => spot(put("see @| please", path))?.[1])).toEqual(folders);
  });
});

interface Question {
  readonly sessionId: string;
  readonly query: string;
  answer(...paths: string[]): Promise<void>;
  refuse(): Promise<void>;
}

function desk(): { readonly port: MentionPort; readonly asked: Question[]; queries(): string[] } {
  const asked: Question[] = [];
  return {
    asked,
    queries: () => asked.map(({ query }) => query),
    port: {
      files: (sessionId, query) => {
        const { promise, resolve, reject } = Promise.withResolvers<readonly string[]>();
        asked.push({
          sessionId,
          query,
          answer: (...paths) => act(async () => resolve(paths)),
          refuse: () => act(async () => reject(new Error("claude is not running"))),
        });
        return promise;
      },
    },
  };
}

function Probe({
  port,
  sessionId,
  query,
  seen,
}: {
  readonly port: MentionPort | undefined;
  readonly sessionId: string;
  readonly query: string | null;
  readonly seen: string[];
}) {
  const { paths, fresh } = useMentions(port, sessionId, query);
  const shown = paths === null ? "silent" : `[${paths.join(" ")}]${fresh ? "" : " old"}`;
  seen.push(shown);
  return <output>{shown}</output>;
}

function look(port: MentionPort | undefined, strict = false) {
  const container = mount();
  const seen: string[] = [];
  return {
    seen,
    shown: () => container.textContent,
    ask: (query: string | null, sessionId = "s1") => {
      const probe = <Probe port={port} sessionId={sessionId} query={query} seen={seen} />;
      act(() => root?.render(strict ? <StrictMode>{probe}</StrictMode> : probe));
    },
  };
}

describe("the files for a query", () => {
  test("are asked for at once and stay silent until the answer is there", async () => {
    const { port, asked } = desk();
    const { ask, shown } = look(port);
    ask(null);
    expect([asked.length, shown()]).toEqual([0, "silent"]);
    ask("");
    expect(asked.map(({ sessionId, query }) => [sessionId, query])).toEqual([["s1", ""]]);
    expect(shown()).toBe("silent");
    await asked[0]?.answer("docs/", "README.md");
    expect(shown()).toBe("[docs/ README.md]");
  });

  test("come one question at a time, and only the newest query waits", async () => {
    const { port, asked, queries } = desk();
    const { ask, shown } = look(port);
    for (const query of ["s", "sr", "src"]) {
      ask(query);
    }
    expect(queries()).toEqual(["s"]);
    await asked[0]?.answer("late.ts");
    expect(shown()).toBe("silent");
    expect(queries()).toEqual(["s", "src"]);
    await asked[1]?.answer("src/index.ts");
    expect(shown()).toBe("[src/index.ts]");
    expect(queries()).toEqual(["s", "src"]);
  });

  test("keep the last answer on screen, as an old one, until the next one is there", async () => {
    const { port, asked } = desk();
    const { ask, seen, shown } = look(port);
    ask("s");
    await asked[0]?.answer("a.ts");
    const from = seen.length;
    ask("sr");
    expect(shown()).toBe("[a.ts] old");
    await asked[1]?.answer("b.ts");
    ask("srx");
    await asked[2]?.answer();
    expect(shown()).toBe("[]");
    expect(new Set(seen.slice(from))).toEqual(new Set(["[a.ts] old", "[b.ts]", "[b.ts] old", "[]"]));
  });

  test("stay old while only a query in between is answered", async () => {
    const { port, asked, queries } = desk();
    const { ask, shown } = look(port);
    ask("s");
    await asked[0]?.answer("a.ts");
    ask("sr");
    ask("src");
    await asked[1]?.answer("between.ts");
    expect([shown(), ...queries()]).toEqual(["[a.ts] old", "s", "sr", "src"]);
    await asked[2]?.answer("src/index.ts");
    expect(shown()).toBe("[src/index.ts]");
    ask("sr");
    expect([shown(), queries().length]).toEqual(["[between.ts]", 3]);
  });

  test("come back from memory while the list is open, and are asked again after it was closed", async () => {
    const { port, asked, queries } = desk();
    const { ask, seen, shown } = look(port);
    ask("s");
    await asked[0]?.answer("a.ts");
    ask("sr");
    await asked[1]?.answer("b.ts");
    const from = seen.length;
    ask("s");
    expect(seen.slice(from)).toEqual(["[a.ts]"]);
    ask("sx");
    expect(shown()).toBe("[a.ts] old");
    ask("sr");
    expect(shown()).toBe("[b.ts]");
    expect(queries()).toEqual(["s", "sr", "sx"]);
    await asked[2]?.answer("x.ts");
    expect(shown()).toBe("[b.ts]");
    expect(queries()).toEqual(["s", "sr", "sx"]);
    const open = seen.length;
    ask(null);
    ask("s");
    expect(seen.slice(open)).toEqual(["silent", "silent"]);
    expect(queries()).toEqual(["s", "sr", "sx", "s"]);
  });

  test("of another session never show, and the new session does not wait for them", async () => {
    const { port, asked } = desk();
    const { ask, shown } = look(port);
    ask("s", "one");
    await asked[0]?.answer("one.ts");
    ask("sr", "one");
    ask("sr", "two");
    expect(shown()).toBe("silent");
    expect(asked.map(({ sessionId, query }) => `${sessionId} ${query}`)).toEqual([
      "one s",
      "one sr",
      "two sr",
    ]);
    await asked[1]?.answer("one-more.ts");
    expect(shown()).toBe("silent");
    await asked[2]?.answer("two.ts");
    expect(shown()).toBe("[two.ts]");
  });

  test("stay silent when the port refuses, and the next query asks again", async () => {
    const { port, asked, queries } = desk();
    const { ask, shown } = look(port);
    ask("s");
    await asked[0]?.answer("a.ts");
    ask("sr");
    await asked[1]?.refuse();
    expect(shown()).toBe("silent");
    ask("src");
    expect(queries()).toEqual(["s", "sr", "src"]);
    await asked[2]?.answer("src/index.ts");
    expect(shown()).toBe("[src/index.ts]");
    ask("sr");
    expect(queries()).toEqual(["s", "sr", "src", "sr"]);
  });

  test("do not break the page when there is nobody to ask", async () => {
    const none = look(undefined);
    none.ask("s");
    expect(none.shown()).toBe("silent");
    act(() => root?.unmount());
    const broken = look({
      files: () => {
        throw new Error("the hub client is closed");
      },
    });
    broken.ask("s");
    await act(async () => undefined);
    expect(broken.shown()).toBe("silent");
  });

  test("are not asked for any more once the list or the page is closed", async () => {
    const { port, asked, queries } = desk();
    const { ask, shown } = look(port);
    ask("s");
    ask("sr");
    ask(null);
    await asked[0]?.answer("a.ts");
    expect([shown(), ...queries()]).toEqual(["silent", "s"]);
    ask("x");
    ask("xy");
    act(() => root?.unmount());
    await asked[1]?.answer("x.ts");
    expect(queries()).toEqual(["s", "x"]);
  });

  test("leave out the folder the person is in, not the folders with the same name", async () => {
    const { port, asked } = desk();
    const { ask, shown } = look(port);
    ask("src/");
    await asked[0]?.answer("src/", "packages/ui/src/", "src/index.ts");
    expect(shown()).toBe("[packages/ui/src/ src/index.ts]");
    ask("README.md");
    await asked[1]?.answer("README.md");
    expect(shown()).toBe("[README.md]");
  });

  test("are asked for once in strict mode, where every effect runs twice", async () => {
    const { port, asked } = desk();
    const { ask, shown } = look(port, true);
    ask("s");
    expect(asked.length).toBe(1);
    await asked[0]?.answer("a.ts");
    expect(shown()).toBe("[a.ts]");
  });
});

const LONG = `packages/warehouse/src/${"reports/".repeat(20)}`;
const PATHS = ["src/cart/", "README.md", "docs/opening hours.md", `${LONG}how-many.test.ts`];

function menu(active: number, paths: readonly string[] = PATHS) {
  const picked: string[] = [];
  const pointed: number[] = [];
  const container = root === null ? mount() : (document.body.firstElementChild ?? document.body);
  act(() =>
    root?.render(
      <MentionMenu
        i18n={i18n}
        id="m"
        paths={paths}
        active={active}
        onActive={(index) => pointed.push(index)}
        onPick={(path) => picked.push(path)}
      />,
    ),
  );
  const rows = [...container.querySelectorAll<HTMLElement>("[role=option]")];
  return { box: container.querySelector<HTMLElement>("[role=listbox]"), container, rows, picked, pointed };
}

describe("the list", () => {
  test("is a listbox that looks like the one of the commands and says which row is active", () => {
    const { box, rows } = menu(1);
    expect([box?.id, box?.className, box?.getAttribute("aria-label")]).toEqual([
      "m",
      "menu slash",
      "Dosyalar ve klasörler",
    ]);
    expect(rows.map((row) => row.id)).toEqual(["m-0", "m-1", "m-2", "m-3"]);
    expect(rows.map((row) => row.getAttribute("aria-label"))).toEqual(PATHS);
    expect(rows.map((row) => row.getAttribute("aria-selected"))).toEqual(["false", "true", "false", "false"]);
    expect(rows.map((row) => row.dataset.highlighted)).toEqual([undefined, "", undefined, undefined]);
    expect(rows.map((row) => row.className)).toEqual(rows.map(() => "menu-item slash-item"));
  });

  test("shows an icon, the name, and the folder it is in when there is one", () => {
    const { rows } = menu(0);
    expect(rows.map((row) => row.querySelector(".mention-name")?.textContent)).toEqual([
      "cart/",
      "README.md",
      "opening hours.md",
      "how-many.test.ts",
    ]);
    expect(rows.map((row) => row.querySelector(".mention-folder")?.textContent)).toEqual([
      "src/",
      undefined,
      "docs/",
      LONG,
    ]);
    expect(rows.map((row) => row.querySelectorAll("svg").length)).toEqual([1, 1, 1, 1]);
    expect(rows.map((row) => row.querySelector(".lucide-folder") !== null)).toEqual([
      true,
      false,
      false,
      false,
    ]);
  });

  test("cuts a long folder at its start: the line runs from the right, its text from the left", async () => {
    const { rows } = menu(0);
    const folder = rows[3]?.querySelector(".slash-desc.mention-folder");
    expect(folder?.firstElementChild?.outerHTML).toBe(`<bdi dir="ltr">${LONG}</bdi>`);
    const css = await Bun.file(new URL("./styles.css", import.meta.url)).text();
    expect(css).toMatch(/\.mention-folder \{[^}]*direction: rtl;/);
    expect(css).toMatch(/\.mention-name \{[^}]*max-width: calc\(100% - /);
    const slash = await Bun.file(new URL("./styles.css", import.meta.url)).text();
    expect(slash).toMatch(
      /\.slash-desc \{[^}]*min-width: 0;[^}]*overflow: hidden;[^}]*text-overflow: ellipsis;/,
    );
  });

  test("takes a click, and Enter or a space on a row, without moving the focus", () => {
    const { box, rows, picked, pointed } = menu(0);
    const press = (key: string) => new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    const besides = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    act(() => {
      rows[0]?.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
      rows[2]?.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
      rows[2]?.dispatchEvent(down);
      box?.dispatchEvent(besides);
      rows[2]?.click();
      rows[1]?.dispatchEvent(press("Enter"));
      rows[0]?.dispatchEvent(press(" "));
      rows[3]?.dispatchEvent(press("a"));
    });
    expect([down.defaultPrevented, besides.defaultPrevented]).toEqual([true, true]);
    expect(pointed).toEqual([2]);
    expect(picked).toEqual(["docs/opening hours.md", "README.md", "src/cart/"]);
  });

  test("brings the active row into view, also when another path takes its place", () => {
    const { box, rows } = menu(0);
    if (box === null) {
      throw new Error("no list");
    }
    Object.defineProperty(box, "clientHeight", { configurable: true, value: 60 });
    rows.forEach((row, index) => {
      Object.defineProperty(row, "offsetTop", { configurable: true, value: index * 32 });
      Object.defineProperty(row, "offsetHeight", { configurable: true, value: 32 });
    });
    menu(3);
    expect(box.scrollTop).toBe(68);
    menu(2);
    expect(box.scrollTop).toBe(64);
    menu(0);
    expect(box.scrollTop).toBe(0);
    box.scrollTop = 50;
    menu(0);
    expect(box.scrollTop).toBe(50);
    menu(0, ["README.md", "src/cart/"]);
    expect(box.scrollTop).toBe(32);
  });

  test("is not there when nothing matches", () => {
    expect(menu(0, []).container.innerHTML).toBe("");
    expect(menu(0).rows.length).toBe(4);
    expect(menu(0, []).container.innerHTML).toBe("");
  });
});

const PROJECT: Readonly<Record<string, readonly string[]>> = {
  "": ["docs/", "README.md"],
  "docs/": ["docs/", "docs/opening hours.md", "docs/prices.md"],
};

function Box({ port }: { readonly port: MentionPort }) {
  const [draft, setDraft] = useState({ text: "look at @ please", caret: 9 });
  const at = mentionAt(draft.text, draft.caret);
  const paths = useMentions(port, "s1", at === null ? null : at.query).paths ?? [];
  return (
    <>
      <output>{`${draft.text.slice(0, draft.caret)}|${draft.text.slice(draft.caret)}`}</output>
      <MentionMenu
        i18n={i18n}
        id="box"
        paths={paths}
        active={0}
        onActive={nothing}
        onPick={(path) => at !== null && setDraft(putMention(draft.text, at, path))}
      />
    </>
  );
}

test("from the @ into a folder and to a file in it, one pick after the other", async () => {
  const container = mount();
  const port: MentionPort = { files: async (_sessionId, query) => PROJECT[query] ?? [] };
  await act(async () => root?.render(<Box port={port} />));
  const text = () => container.querySelector("output")?.textContent;
  const paths = () =>
    [...container.querySelectorAll("[role=option]")].map((row) => row.getAttribute("aria-label"));
  const pick = (path: string) =>
    act(async () => container.querySelector<HTMLElement>(`[aria-label="${path}"]`)?.click());
  expect(paths()).toEqual(["docs/", "README.md"]);
  await pick("docs/");
  expect(text()).toBe("look at @docs/| please");
  expect(paths()).toEqual(["docs/opening hours.md", "docs/prices.md"]);
  await pick("docs/opening hours.md");
  expect(text()).toBe('look at @"docs/opening hours.md" |please');
  expect(container.querySelector("[role=listbox]")).toBeNull();
});
