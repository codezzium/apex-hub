import { afterEach, describe, expect, test } from "bun:test";
import { HubError } from "@apex-hub/protocol";
import { createI18n, LOCALES } from "@apex-hub/web-kit";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { AuthApi } from "./auth-api";
import { AUTH_STRINGS } from "./auth-strings";
import type { DoorApi } from "./door-api";
import { loadWords } from "./late";
import { FirstRunPage, isPlainHttp, PasswordDialog, SetupPage, SignInPage } from "./sign-in";

let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const i18n = (() => {
  const value = createI18n("tr");
  for (const l of LOCALES) {
    value.add("auth", l, AUTH_STRINGS[l]);
  }
  return value;
})();

await loadWords(i18n);

function fakeApi() {
  const calls: string[] = [];
  let failures = 0;
  const api: AuthApi & DoorApi = {
    state: async () => null,
    needsFirstRun: async () => true,
    firstRun: async (input) => {
      calls.push(`first ${input.code} ${input.username} ${input.displayName}`);
      if (input.code !== "ABCD-EFGH") {
        throw new HubError("forbidden", "x", false, { problem: "wrong_setup_code" });
      }
    },
    login: async (username, password) => {
      calls.push(`login ${username}`);
      failures += 1;
      if (password !== "doğru-parola-1") {
        throw failures > 2
          ? new HubError("throttled", "x", false, { problem: "too_many_tries", params: { seconds: 25 } })
          : new HubError("unauthorized", "x", false, { problem: "wrong_sign_in" });
      }
    },
    linkInfo: async (token) => {
      if (token === "slow-token") {
        return new Promise(() => undefined);
      }
      if (token === "english-token") {
        return { username: "mert", displayName: "Mert", purpose: "setup", language: "en" };
      }
      if (token !== "good-token") {
        throw new HubError("not_found", "x", false, { problem: "link_used" });
      }
      return { username: "ayse", displayName: "Ayşe", purpose: "setup" };
    },
    redeemLink: async (token, password) => {
      calls.push(`use ${token} ${password}`);
    },
    changePassword: async (current, next) => {
      calls.push(`change ${current} ${next}`);
      if (current !== "eski-parola-12") {
        throw new HubError("unauthorized", "x", false, { problem: "wrong_password" });
      }
    },
    logout: async () => {
      calls.push("logout");
    },
  };
  return { api, calls };
}

async function mount(node: React.ReactNode) {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root?.render(node));
  await act(async () => Bun.sleep(1));
  return container;
}

const type = async (element: Element | null | undefined, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(element, value);
    element?.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

const submit = async (form: Element | null | undefined) => {
  await act(async () => (form as HTMLFormElement | null)?.requestSubmit());
};

describe("sign-in pages", () => {
  test("the first run asks for the code from the log and creates the first admin person", async () => {
    const { api, calls } = fakeApi();
    let done = 0;
    const container = await mount(<FirstRunPage i18n={i18n} api={api} onDone={() => (done += 1)} />);
    expect(container.querySelector("h1")?.textContent).toBe("Hub'ı kur");
    const inputs = [...container.querySelectorAll("input")];
    await type(inputs[0], "WRONG-CODE");
    await type(inputs[1], "ada");
    await type(inputs[2], "Ada");
    await type(inputs[3], "uzun-bir-parola-1");
    await type(inputs[4], "uzun-bir-parola-2");
    await submit(container.querySelector("form"));
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("İki parola aynı değil.");
    expect(calls).toEqual([]);
    await type(inputs[4], "uzun-bir-parola-1");
    await submit(container.querySelector("form"));
    await act(async () => Bun.sleep(1));
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "Bu kod doğru değil.Hub'ın logundan yeniden kopyala. Yeniden başlatınca yeni kod yazılır.",
    );
    await type(inputs[0], "ABCD-EFGH");
    await submit(container.querySelector("form"));
    await act(async () => Bun.sleep(1));
    expect(calls).toEqual(["first WRONG-CODE ada Ada", "first ABCD-EFGH ada Ada"]);
    expect(done).toBe(1);
  });

  test("the first run keeps the rule of the user name in sight and names a wrong one at its field", async () => {
    const { api, calls } = fakeApi();
    api.firstRun = async () => {
      throw new HubError("conflict", "x", false, { problem: "already_set_up" });
    };
    let done = 0;
    const container = await mount(<FirstRunPage i18n={i18n} api={api} onDone={() => (done += 1)} />);
    const inputs = [...container.querySelectorAll("input")];
    const hint = () => inputs[1]?.closest("label")?.querySelector("small");
    expect(hint()?.textContent).toContain("2-32 karakter");
    expect(hint()?.dataset.tone).toBeUndefined();
    await type(inputs[1], "Ayşe");
    expect(inputs[1]?.value).toBe("ayşe");
    expect(hint()?.dataset.tone).toBe("bad");
    await type(inputs[1], "Ayse");
    expect([inputs[1]?.value, hint()?.dataset.tone]).toEqual(["ayse", undefined]);
    await type(inputs[0], "ABCD-EFGH");
    await type(inputs[3], "uzun-bir-parola-1");
    await type(inputs[4], "uzun-bir-parola-1");
    await submit(container.querySelector("form"));
    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toStartWith("Bu hub'ı biri zaten kurmuş.");
    await act(async () => alert?.querySelector("button")?.click());
    expect(done).toBe(1);
    expect(calls).toEqual([]);
  });

  test("over plain HTTP the page says so before anything is typed, and a sign-out is explained", async () => {
    const { api } = fakeApi();
    const container = await mount(
      <SignInPage i18n={i18n} api={api} onDone={() => undefined} plainHttp signedOut />,
    );
    expect(container.querySelector('[role="alert"]')?.textContent).toStartWith(
      "Bu sayfa şifresiz HTTP ile açılmış",
    );
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      `kurulu olduğu bilgisayarda http://127.0.0.1${location.port === "" ? "" : `:${location.port}`} ile aç.`,
    );
    expect(container.querySelector(".auth-head p")?.textContent).toStartWith("Oturumun kapatıldı.");
    const [name, password] = [...container.querySelectorAll("input")];
    await type(name, "ayse");
    await type(password, "doğru-parola-1");
    expect(container.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true);
    const at = (href: string): boolean => isPlainHttp(new URL(href));
    expect(["http://192.168.1.5:8080", "http://hub.lan"].map(at)).toEqual([true, true]);
    expect(
      ["https://hub.lan", "http://127.0.0.1:8080", "http://localhost:8080", "http://[::1]:8080"].map(at),
    ).toEqual([false, false, false, false]);
  });

  test("a wrong password and too many tries show plain Turkish messages", async () => {
    const { api, calls } = fakeApi();
    let done = 0;
    const container = await mount(<SignInPage i18n={i18n} api={api} onDone={() => done++} />);
    const [name, password] = [...container.querySelectorAll("input")];
    await type(name, " ayse ");
    await type(password, "yanlış");
    await submit(container.querySelector("form"));
    expect(container.querySelector('[role="alert"]')?.textContent).toStartWith(
      "Kullanıcı adı ya da parola yanlış.",
    );
    await submit(container.querySelector("form"));
    await submit(container.querySelector("form"));
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "Çok fazla yanlış deneme oldu.25 saniye sonra yeniden dene.",
    );
    expect(calls).toEqual(["login ayse", "login ayse", "login ayse"]);
    expect(done).toBe(0);
  });

  test("a block counts down with the button closed, and says when to try again", async () => {
    const { api } = fakeApi();
    api.login = async () => {
      throw new HubError("throttled", "x", false, { problem: "too_many_tries", params: { seconds: 2 } });
    };
    const container = await mount(<SignInPage i18n={i18n} api={api} onDone={() => undefined} />);
    const [name, password] = [...container.querySelectorAll("input")];
    await type(name, "ayse");
    await type(password, "yanlış");
    await submit(container.querySelector("form"));
    const alert = () => container.querySelector('[role="alert"]')?.textContent;
    const closed = () => container.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled;
    expect([alert(), closed()]).toEqual(["Çok fazla yanlış deneme oldu.2 saniye sonra yeniden dene.", true]);
    await act(async () => Bun.sleep(1350));
    expect([alert(), closed()]).toEqual(["Çok fazla yanlış deneme oldu.1 saniye sonra yeniden dene.", true]);
    await act(async () => Bun.sleep(1000));
    expect([alert(), closed()]).toEqual([undefined, false]);
    expect(container.querySelector(".auth-note")?.textContent).toBe("Şimdi yeniden deneyebilirsin.");
  });

  test("the line under the user name follows the field after a refusal", async () => {
    const { api } = fakeApi();
    api.firstRun = async () => {
      throw new HubError("invalid", "x", false, { problem: "bad_username" });
    };
    const container = await mount(<FirstRunPage i18n={i18n} api={api} onDone={() => undefined} />);
    const inputs = [...container.querySelectorAll("input")];
    const tone = () => inputs[1]?.closest("label")?.querySelector("small")?.dataset.tone;
    await type(inputs[0], "ABCD-EFGH");
    await type(inputs[1], "ayşe yılmaz");
    await type(inputs[3], "uzun-bir-parola-1");
    await type(inputs[4], "uzun-bir-parola-1");
    await submit(container.querySelector("form"));
    expect(tone()).toBe("bad");
    await type(inputs[1], "ayse");
    expect(tone()).toBeUndefined();
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
  });

  test("a setup link asks for the password twice and reports a used link", async () => {
    const { api, calls } = fakeApi();
    let done = 0;
    const container = await mount(
      <SetupPage i18n={i18n} api={api} token="good-token" onDone={() => done++} />,
    );
    expect(container.querySelector("h1")?.textContent).toBe("Parolanı belirle");
    expect(container.querySelector(".auth-head p")?.textContent).toBe("Ayşe (ayse)");
    const [first, second] = [...container.querySelectorAll("input")];
    await type(first, "yeni-parola-123");
    await type(second, "yeni-parola-124");
    await submit(container.querySelector("form"));
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("İki parola aynı değil.");
    await type(second, "yeni-parola-123");
    await submit(container.querySelector("form"));
    expect(calls).toEqual(["use good-token yeni-parola-123"]);
    expect(done).toBe(1);
    act(() => root?.unmount());
    const used = await mount(<SetupPage i18n={i18n} api={api} token="used-token" onDone={() => undefined} />);
    expect(used.querySelector('[role="alert"]')?.textContent).toContain("kullanılmış ya da süresi dolmuş");
    expect(used.querySelector("button")?.textContent).toBe("Girişe git");
  });

  test("a setup link speaks the language picked for the person and shows nothing while it is checked", async () => {
    const { api } = fakeApi();
    const before = document.documentElement.lang;
    const english = await mount(
      <SetupPage i18n={i18n} api={api} token="english-token" onDone={() => undefined} />,
    );
    expect(english.querySelector("h1")?.textContent).toBe("Set your password");
    expect(english.querySelector("button[type=submit]")?.textContent).toBe("Save and sign in");
    expect(document.documentElement.lang).toBe("en");
    act(() => root?.unmount());
    document.documentElement.lang = before;
    const slow = await mount(<SetupPage i18n={i18n} api={api} token="slow-token" onDone={() => undefined} />);
    expect(slow.querySelector("main")?.getAttribute("aria-busy")).toBe("true");
    expect(slow.textContent).toBe("");
    await act(async () => Bun.sleep(650));
    expect(slow.querySelector(".auth-note")?.textContent).toBe("Bağlantı kontrol ediliyor…");
  });

  test("changing the password checks the current one", async () => {
    const { api, calls } = fakeApi();
    let closed = 0;
    await mount(<PasswordDialog i18n={i18n} api={api} onClose={() => closed++} />);
    const form = document.body.querySelector(".dialog form");
    const [current, next] = [...(form?.querySelectorAll("input") ?? [])];
    await type(current, "yanlış-parola");
    await type(next, "yeni-parola-123");
    await submit(form);
    expect(document.body.querySelector('[role="alert"]')?.textContent).toStartWith("Şu anki parola yanlış.");
    await type(current, "eski-parola-12");
    await submit(form);
    expect(calls.at(-1)).toBe("change eski-parola-12 yeni-parola-123");
    expect(document.body.querySelector('[role="alertdialog"] h2')?.textContent).toBe("Parola değişti");
  });
});
