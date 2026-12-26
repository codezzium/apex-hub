import { describe, expect, test } from "bun:test";
import { saidIn } from "./said";
import { fold, snippet, termsOf, wordsOf } from "./words";

const shown = (body: string, query: string): string =>
  snippet(body, termsOf(query))
    .map(({ text, hit }) => (hit ? `[${text}]` : text))
    .join("");

describe("the words of a message", () => {
  test("letters with and without marks, dots and capitals are the same", () => {
    expect(fold("IŞIĞI Söndür İSTANBUL Çığ")).toBe("isigi sondur istanbul cig");
    expect(wordsOf("Şu ışığı kapat, ŞU IŞIĞI!")).toEqual(["su", "isigi", "kapat"]);
    expect(termsOf("s\u0327oyle")).toEqual(["soyle"]);
  });

  test("folding keeps every place in the text", () => {
    const odd = "İı ẞß 한국어 𝐀 𐐀 Ǆ ﬁ ş́ 👩‍👩‍👧 Ω";
    expect(fold(odd).length).toBe(odd.length);
    expect(fold("한국어")).toBe("한국어");
  });

  test("paths, names and codes are split at their signs", () => {
    expect(wordsOf("packages/server/store.ts:42 foo_bar --dry-run")).toEqual([
      "packages",
      "server",
      "store",
      "ts",
      "42",
      "foo",
      "bar",
      "dry",
      "run",
    ]);
  });

  test("signs that belong to a letter do not split a word", () => {
    expect(wordsOf("हिन्दी भाषा")).toEqual(["हिन्दी", "भाषा"]);
    expect(shown("यह हिन्दी है", "हिन्")).toBe("यह [हिन्दी] है");
  });

  test("a hit deep in a huge text is found quickly, wherever a piece ends", () => {
    for (const pad of [8189, 8190, 8191, 8192, 8193, 16_384]) {
      expect(shown(`${"ş".repeat(pad - 2)} xhedef hedef`, "hedef")).toMatch(/xhedef \[hedef\]$/);
      expect(shown(`${"a ".repeat(pad / 2)}hedefler son`, "hedef")).toMatch(/\[hedefler\] son$/);
    }
    const body = `${"şöyle böyle ".repeat(25_000)} hedef`.slice(-300_000);
    const from = performance.now();
    expect(shown(body, "hedef")).toMatch(/\[hedef\]$/);
    expect(performance.now() - from).toBeLessThan(250);
  });

  test("huge words and huge texts are cut", () => {
    expect(wordsOf("x".repeat(5000))).toEqual(["x".repeat(64)]);
    const many = Array.from({ length: 60_000 }, (_, n) => `word${n}`).join(" ");
    const words = wordsOf(many);
    expect(words.join(" ").length).toBeLessThanOrEqual(60_000);
    expect(words.length).toBeGreaterThan(5000);
  });

  test("a single digit is looked for as it is, beside a longer word", () => {
    expect(termsOf("mesaj 7")).toEqual(["mesaj", "7"]);
    expect(termsOf("7")).toEqual(["7"]);
    expect(shown("mesaj 7, 78 ve 7.", "mesaj 7")).toBe("[mesaj] [7], 78 ve [7].");
  });

  test("single letters count only when there is nothing longer, and no more than eight words do", () => {
    expect(termsOf("C#")).toEqual(["c"]);
    expect(termsOf(' "*  ')).toEqual([]);
    expect(termsOf("c dosyası")).toEqual(["dosyasi"]);
    expect(termsOf("bir iki uc dort bes alti yedi sekiz dokuz")).toHaveLength(8);
  });
});

describe("the piece of a message a hit shows", () => {
  test("marks every word that begins with what was typed", () => {
    expect(shown("Mesajları ara, mesajı bul.", "mesaj")).toBe("[Mesajları] ara, [mesajı] bul.");
    expect(shown("Işığı kapat", "isig kap")).toBe("[Işığı] [kapat]");
  });

  test("starts a little before the first hit and says that there is more", () => {
    const body = `${"önce ".repeat(60)}\n\nhedef   burada ${"sonra ".repeat(60)}`;
    const piece = shown(body, "hedef");
    expect(piece).toMatch(/^…(?:önce )+\[hedef\] burada (?:sonra )+/);
    expect(piece.endsWith("…")).toBe(true);
    expect(piece.length).toBeLessThan(170);
  });

  test("leaves out the signs of Markdown", () => {
    expect(shown("## Başlık\n\nBir **mercimek** ve `kod` # yorum", "mercimek kod")).toBe(
      "Başlık Bir [mercimek] ve [kod] # yorum",
    );
  });

  test("never cuts a sign in two", () => {
    for (let pad = 40; pad < 60; pad++) {
      const text = snippet(`${"😀".repeat(pad)} hedef ${"😀".repeat(120)}`, ["hedef"])
        .map((part) => part.text)
        .join("");
      expect(text.isWellFormed()).toBe(true);
      expect(text).toContain("hedef");
    }
  });

  test("shows the start of the text when the word lies beyond what is indexed", () => {
    expect(shown("hello there", "zzz")).toBe("hello there");
  });
});

describe("what somebody said in a line", () => {
  const line = (kind: string, json: object) => saidIn({ kind, payload: JSON.stringify(json) });

  test("the person's words and Claude's words, nothing else", () => {
    const text = (value: string) => ({ type: "text", text: value });
    expect(
      line("user_input", { message: { content: [text("bir"), { type: "image" }, text("iki")] } }),
    ).toEqual({
      role: "user",
      body: "bir\niki",
    });
    expect(line("user_input", { message: { content: "düz" } })).toEqual({ role: "user", body: "düz" });
    expect(
      line("assistant", {
        message: { content: [text("cevap"), { type: "tool_use", input: { text: "gizli" } }] },
      }),
    ).toEqual({ role: "claude", body: "cevap" });
    expect(line("assistant", { message: { content: [{ type: "thinking", thinking: "text" }] } })).toBeNull();
    expect(line("assistant", { error: "rate_limit", message: { content: [text("limit")] } })).toBeNull();
    expect(line("user_input", { message: null })).toBeNull();
    expect(saidIn({ kind: "assistant", payload: '{"text"' })).toBeNull();
  });

  test("a text that Postgres would refuse is made whole", () => {
    expect(line("user_input", { message: { content: "a\u0000b \ud800c" } })?.body).toBe("ab \ufffdc");
  });
});
