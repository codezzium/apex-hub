import { LAB_PORT } from "./hub";

export type BrowserName = "chromium" | "firefox";

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export async function sh(command: string, env: Readonly<Record<string, string>> = {}): Promise<string> {
  const child = Bun.spawn(["sh", "-c", command], {
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out] = await Promise.all([new Response(child.stdout).text(), child.exited]);
  return out;
}

export async function op(name: string, args: object): Promise<unknown> {
  const base = `http://127.0.0.1:${LAB_PORT}`;
  const answer = await fetch(`${base}/api/op/${name}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: base },
    body: JSON.stringify({ args, opId: crypto.randomUUID() }),
  });
  const { ok, data, err } = (await answer.json()) as { ok: boolean; data: unknown; err: unknown };
  if (!ok) {
    throw new Error(`${name}: ${JSON.stringify(err)}`);
  }
  return data;
}

export async function startHub(): Promise<void> {
  const alive = await fetch(`http://127.0.0.1:${LAB_PORT}/health`).then(
    () => true,
    () => false,
  );
  if (alive) {
    return;
  }
  await sh("mkdir -p /home/dev/projects/shop /srv/infra && chown -R dev /home/dev/projects /srv/infra");
  Bun.spawn(["bun", `${import.meta.dir}/hub.ts`], {
    stdout: Bun.file("/tmp/lab-hub.log"),
    stderr: Bun.file("/tmp/lab-hub.err"),
    stdin: "ignore",
  }).unref();
  for (let tries = 0; tries < 300; tries += 1) {
    if (
      await fetch(`http://127.0.0.1:${LAB_PORT}/health`).then(
        () => true,
        () => false,
      )
    ) {
      return;
    }
    await sleep(100);
  }
  throw new Error("the lab hub did not start; see /tmp/lab-hub.err");
}

export interface Desktop {
  readonly display: string;
  x(words: string): Promise<string>;
  press(keys: string): Promise<void>;
  open(browser: BrowserName, path: string): Promise<void>;
  shot(path: string): Promise<void>;
  layout(name: string): Promise<void>;
  close(): Promise<void>;
}

const NO_KEYS = `<?xml version="1.0" encoding="UTF-8"?>
<openbox_config xmlns="http://openbox.org/3.4/rc">
<applications><application class="*"><decor>no</decor><maximized>yes</maximized><focus>yes</focus></application></applications>
<keyboard></keyboard><mouse></mouse></openbox_config>`;

export async function desktop(number: number): Promise<Desktop> {
  const display = `:${number}`;
  const env = { DISPLAY: display, HOME: `/tmp/desk-${number}`, LANG: "C.UTF-8", LC_ALL: "C.UTF-8" };
  await sh(`rm -rf ${env.HOME}; mkdir -p ${env.HOME}; rm -f /tmp/.X${number}-lock`);
  await Bun.write(`${env.HOME}/rc.xml`, NO_KEYS);
  const children: Bun.Subprocess[] = [];
  const spawn = (words: string[]): void => {
    children.push(Bun.spawn(words, { env: { ...process.env, ...env }, stdout: "ignore", stderr: "ignore" }));
  };
  spawn(["Xvfb", display, "-screen", "0", "1400x900x24", "-nolisten", "tcp"]);
  for (
    let tries = 0;
    tries < 100 && (await sh("xdpyinfo >/dev/null 2>&1 && echo up", env)) === "";
    tries += 1
  ) {
    await sleep(50);
  }
  spawn(["openbox", "--config-file", `${env.HOME}/rc.xml`]);
  const x = (words: string): Promise<string> => sh(`xdotool ${words}`, env);
  return {
    display,
    x,
    async press(keys) {
      await x(`key --delay 2 ${keys}`);
    },
    async open(browser, path) {
      const url = `http://localhost:${LAB_PORT}${path}`;
      const profile = `${env.HOME}/profile`;
      await sh(`mkdir -p ${profile}`);
      if (browser === "chromium") {
        spawn([
          "chromium",
          "--no-sandbox",
          "--no-first-run",
          "--no-default-browser-check",
          "--disable-features=Translate",
          "--password-store=basic",
          `--remote-debugging-port=${9200 + number}`,
          `--user-data-dir=${profile}`,
          "--window-size=1400,900",
          url,
        ]);
      } else {
        await Bun.write(
          `${profile}/user.js`,
          [
            'user_pref("browser.shell.checkDefaultBrowser", false);',
            'user_pref("browser.aboutwelcome.enabled", false);',
            'user_pref("datareporting.policy.dataSubmissionEnabled", false);',
            'user_pref("browser.startup.homepage_override.mstone", "ignore");',
            'user_pref("toolkit.telemetry.reportingpolicy.firstRun", false);',
            'user_pref("browser.sessionstore.resume_from_crash", false);',
          ].join("\n"),
        );
        spawn([
          "firefox-esr",
          "--no-remote",
          "--profile",
          profile,
          "--width",
          "1400",
          "--height",
          "900",
          url,
        ]);
      }
      for (let tries = 0; tries < 200; tries += 1) {
        if (
          (
            await x("search --onlyvisible --name 'apex|Terminal|Firefox|Chromium|shop' 2>/dev/null")
          ).trim() !== ""
        ) {
          return;
        }
        await sleep(100);
      }
      throw new Error(`${browser} showed no window`);
    },
    async shot(path) {
      await sh(`import -window root ${path} 2>/dev/null || xwd -root -silent -out ${path}`, env);
    },
    async layout(name) {
      const [layout = "us", variant = ""] = name.split(":");
      await sh(`setxkbmap ${layout} ${variant === "" ? "" : `-variant ${variant}`}`, env);
      await sleep(300);
    },
    async close() {
      for (const child of children.reverse()) {
        child.kill();
      }
      await Promise.all(children.map((child) => child.exited));
    },
  };
}
