import { type BrowserName, desktop, op, sh, startHub } from "./desktop";
import { controls, fromTerminfo, type KeyCase, LAYOUTS, normalMode } from "./expected";

const SESSION_CWD = "/home/dev/projects/shop";
const LOG = (name: string): string => `/tmp/keys-${name}.log`;
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const OURS: Readonly<Record<string, string>> = {
  "ctrl+Insert": "copies",
  "shift+Insert": "pastes",
  "shift+Prior": "scrolls",
  "shift+Next": "scrolls",
  "ctrl+w": "the browser closes its tab",
  "ctrl+F4": "the browser closes its tab",
  "ctrl+Next": "the browser changes its tab",
  "ctrl+Prior": "the browser changes its tab",
  "alt+F4": "the window closes",
  "ctrl+t": "the browser opens a tab",
  "ctrl+n": "the browser opens a window",
};

const FIREFOX: Readonly<Record<string, string>> = {
  "ctrl+q": "the browser quits",
  "ctrl+shift+Next": "the browser moves its tab",
  "ctrl+shift+Prior": "the browser moves its tab",
  "shift+F12": "the browser's own tools",
};

const shown = (text: string): string =>
  text === "" ? "nothing" : JSON.stringify(text).replaceAll("\\u001b", "ESC ").replaceAll('"', "");

async function main(): Promise<number> {
  const [browser = "chromium", layout = "us", mode = "application", slot = "91", only = ""] =
    process.argv.slice(2);
  await startHub();
  const items = (await op("sessions.list", {})) as readonly { id: string; cwd: string }[];
  const session = items.find(({ cwd }) => cwd === SESSION_CWD);
  if (session === undefined) {
    throw new Error("the lab hub has no session");
  }
  const id = `t${crypto.randomUUID().replaceAll("-", "")}`;
  await op("terminals.open", { id, beside: { sessionId: session.id }, size: { cols: 120, rows: 40 } });
  const desk = await desktop(Number(slot));
  const name = `${browser}-${layout.replace(":", "")}-${mode}`;
  let wrong = 0;
  let right = 0;
  try {
    await desk.open(browser as BrowserName, `/?lang=en#/t/${id}`);
    await sleep(browser === "firefox" ? 4000 : 2500);
    await desk.x("mousemove 700 500 click 1");
    await sleep(300);
    const setup = mode === "application" ? "\\x1b[?1h\\x1b=" : "\\x1b[?1l\\x1b>";
    const log = LOG(name);
    await sh(`rm -f ${log}; cp ${import.meta.dir}/recorder.py /tmp/recorder.py; chmod 644 /tmp/recorder.py`);
    await desk.x(`type --delay 4 "python3 /tmp/recorder.py ${log} '${setup.replaceAll("\\", "\\\\")}'"`);
    await desk.press("Return");
    for (let tries = 0; tries < 60 && (await sh(`test -f ${log} && echo yes`)) === ""; tries += 1) {
      await sleep(50);
    }
    if ((await sh(`test -f ${log} && echo yes`)) === "") {
      await desk.shot(`/tmp/${name}-start.png`);
      throw new Error("the recorder did not start");
    }
    await desk.layout(layout);
    const all = await fromTerminfo();
    const cases: KeyCase[] = [
      ...(mode === "application" ? all : normalMode(all)),
      ...(layout === "us" || layout === "tr" ? controls() : []),
      ...(LAYOUTS[layout] ?? []),
    ];
    let at = (await Bun.file(log).text()).length;
    const heard = async (waitMs: number): Promise<string> => {
      const last = performance.now() + waitMs;
      while (performance.now() < last) {
        const text = await Bun.file(log).text();
        if (text.length > at) {
          await sleep(8);
          const whole = await Bun.file(log).text();
          const news = whole.slice(at);
          at = whole.length;
          return Buffer.from(news.replaceAll("\n", ""), "hex").toString("utf8");
        }
        await sleep(4);
      }
      return "";
    };
    const wanted = new RegExp(only === "" ? "." : `^(${only})$`);
    for (const one of cases.filter(({ press }) => wanted.test(press))) {
      const ours = OURS[one.press] ?? (browser === "firefox" ? FIREFOX[one.press] : undefined);
      if (ours !== undefined) {
        continue;
      }
      await desk.press(one.press);
      const got = await heard(500);
      if (only !== "") {
        console.log(`${one.press}: ${shown(got)}`);
      }
      if (got === one.want) {
        right += 1;
        continue;
      }
      wrong += 1;
      console.log(`${name}: ${one.press} (${one.from}) wants ${shown(one.want)}, got ${shown(got)}`);
      if (got === "") {
        const title = (await desk.x("getactivewindow getwindowname")).trim();
        await desk.shot(`/tmp/${name}-${one.press.replaceAll("+", "_")}.png`);
        console.log(`    window: ${title}`);
        await desk.press("Escape");
        await heard(150);
        await desk.x("mousemove 700 500 click 1");
        await sleep(100);
        await heard(50);
      }
    }
  } finally {
    await desk.close();
    await op("terminals.close", { id, sure: true }).catch(() => undefined);
  }
  console.log(`${name}: ${right} right, ${wrong} wrong`);
  return wrong === 0 ? 0 : 1;
}

process.exit(await main());
