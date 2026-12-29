import { sh, startHub } from "./desktop";
import { connect } from "./page";
import { newStage } from "./programs";

const HELD_BY_BROWSER: Readonly<Record<string, string>> = {
  "ctrl+w": "\x17",
  "ctrl+t": "\x14",
  "ctrl+n": "\x0e",
  "ctrl+Next": "\x1b[6;5~",
  "ctrl+Prior": "\x1b[5;5~",
  "ctrl+F4": "\x1b[1;5S",
  F11: "\x1b[23~",
  Escape: "\x1b",
  F10: "\x1b[21~",
  Up: "\x1b[A",
};

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

await startHub();
const slot = 151;
const stage = await newStage("chromium", slot);
const log = "/tmp/full.log";
let wrong = 0;
try {
  const page = await connect(9200 + slot);
  await sh(`rm -f ${log}; cp ${import.meta.dir}/recorder.py /tmp/recorder.py`);
  await stage.desk.x(`type --delay 4 "python3 /tmp/recorder.py ${log} ''"`);
  await stage.desk.press("Return");
  await stage.watcher.until((now) => now.text.includes("RECORDING"));
  await page.eval(
    `document.querySelector('.term').dispatchEvent(new CustomEvent('terminal-wish', { detail: 'full' }))`,
  );
  await sleep(1200);
  const full = await page.eval("document.fullscreenElement?.className ?? 'none'");
  console.log(`full screen: ${full}`);
  await sleep(300);
  for (const [keys, want] of Object.entries(HELD_BY_BROWSER)) {
    await sh(`: > ${log}`);
    await stage.desk.press(keys);
    await sleep(150);
    const got = Buffer.from((await Bun.file(log).text()).replaceAll("\n", ""), "hex").toString();
    if (got !== want) {
      wrong += 1;
    }
    console.log(`${got === want ? "right" : "WRONG"} ${keys}: ${JSON.stringify(got)}`);
  }
  console.log(`still full screen: ${await page.eval("document.fullscreenElement !== null")}`);
  page.close();
} finally {
  stage.watcher.close();
  await stage.desk.close();
}
process.exit(wrong === 0 ? 0 : 1);
