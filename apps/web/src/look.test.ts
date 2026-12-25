import { describe, expect, test } from "bun:test";
import { browserAppearance, readLook, type Watched } from "./look";

function media(matches: boolean): Watched & { flip(next: boolean): void } {
  const listeners: (() => void)[] = [];
  const state = { matches };
  return {
    get matches() {
      return state.matches;
    },
    addEventListener(_type, listener) {
      listeners.push(listener);
    },
    flip(next) {
      state.matches = next;
      for (const listener of listeners) {
        listener();
      }
    },
  };
}

function memory(): Pick<Storage, "getItem" | "setItem"> {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
  };
}

describe("look", () => {
  test("a fresh or broken store starts from the system", () => {
    const storage = memory();
    expect(readLook(storage)).toEqual({ theme: "system", language: "system" });
    storage.setItem("apex.look.v1", "{not json");
    expect(readLook(storage)).toEqual({ theme: "system", language: "system" });
    storage.setItem("apex.look.v1", JSON.stringify({ theme: "neon", language: "tr" }));
    expect(readLook(storage)).toEqual({ theme: "system", language: "tr" });
    const throwing = {
      getItem: () => {
        throw new Error("blocked");
      },
    };
    expect(readLook(throwing)).toEqual({ theme: "system", language: "system" });
  });

  test("the system theme follows the device until a theme is chosen, and the choice is kept for the next load", () => {
    const root = document.createElement("html");
    const dark = media(false);
    const storage = memory();
    const look = browserAppearance({
      root,
      dark,
      storage,
      systemLanguages: ["de-DE", "tr-TR"],
      systemTheme: null,
    });
    look.apply({ theme: "system", language: "system" });
    expect(root.classList.contains("dark")).toBe(false);
    expect(root.lang).toBe("tr");
    dark.flip(true);
    expect(root.classList.contains("dark")).toBe(true);
    look.apply({ theme: "light", language: "en" });
    expect(root.classList.contains("dark")).toBe(false);
    expect(root.lang).toBe("en");
    dark.flip(false);
    dark.flip(true);
    expect(root.classList.contains("dark")).toBe(false);
    expect(readLook(storage)).toEqual({ theme: "light", language: "en" });
    expect(look.locale("system")).toBe("tr");
    expect(look.locale("en")).toBe("en");
  });

  test("a theme in the address stands in for the system one only", () => {
    const root = document.createElement("html");
    const look = browserAppearance({
      root,
      dark: media(false),
      storage: memory(),
      systemLanguages: ["en"],
      systemTheme: "dark",
    });
    look.apply({ theme: "system", language: "system" });
    expect(root.classList.contains("dark")).toBe(true);
    look.apply({ theme: "light", language: "system" });
    expect(root.classList.contains("dark")).toBe(false);
  });
});
