import { readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { type EventRow, JOURNAL } from "@apex-hub/server-journal";
import { memoryLogger } from "@apex-hub/server-kernel";
import { REALTIME } from "@apex-hub/server-realtime";
import { SESSIONS } from "@apex-hub/server-sessions";
import { startDevHub } from "@apex-hub/tool-dev-hub";
import budgets from "./budgets.json" with { type: "json" };
import { type Cdp, cpuUsed, launchChrome } from "./cdp";
import { machineHop } from "./machine";

import type { Row } from "./row";

const root = resolve(import.meta.dir, "../../..");
const work = join(root, "tmp", "perf-gate");
const chromeBinary = process.env.APEX_GATE_CHROME ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";
const port = Number(process.env.APEX_GATE_PORT ?? "8795");
const rows: Row[] = [];
const args = new Set(process.argv.slice(2));

const percentile = (values: readonly number[], p: number): number => {
  if (values.length === 0) {
    return Number.NaN;
  }
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] ?? Number.NaN;
};

const record = (row: Row): void => {
  rows.push(row);
  const limit = row.budget === undefined ? undefined : budgets[row.budget];
  const mark = limit === undefined || row.reportOnly ? "  " : row.value <= limit ? "ok" : "!!";
  console.log(
    `${mark} ${row.scenario.padEnd(4)} ${row.name.padEnd(42)} ${row.value.toFixed(2).padStart(10)} ${row.unit}${limit === undefined ? "" : ` (budget ${limit})`}`,
  );
};

async function build(): Promise<void> {
  const child = Bun.spawn(["bun", "run", "build"], {
    cwd: join(root, "apps", "web"),
    stdout: "pipe",
    stderr: "pipe",
  });
  if ((await child.exited) !== 0) {
    throw new Error(`the web build failed: ${await new Response(child.stderr).text()}`);
  }
}

function entryGzipKb(): number {
  const dist = join(root, "apps", "web", "dist");
  const html = readFileSync(join(dist, "index.html"), "utf8");
  const files = new Set(
    [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+\.js)"/g)]
      .map((match) => match[1] ?? "")
      .filter(Boolean),
  );
  let bytes = 0;
  for (const file of files) {
    bytes += Bun.gzipSync(readFileSync(join(dist, file))).length;
  }
  return bytes / 1024;
}

interface Metrics {
  readonly [name: string]: number;
}

async function metrics(page: Cdp): Promise<Metrics> {
  const result = await page.send<{ metrics: { name: string; value: number }[] }>("Performance.getMetrics");
  return Object.fromEntries(result.metrics.map((metric) => [metric.name, metric.value]));
}

async function evaluate<T>(page: Cdp, expression: string): Promise<T> {
  const result = await page.send<{ result: { value?: T }; exceptionDetails?: { text: string } }>(
    "Runtime.evaluate",
    {
      expression,
      awaitPromise: true,
      returnByValue: true,
    },
  );
  if (result.exceptionDetails !== undefined) {
    throw new Error(`page error: ${result.exceptionDetails.text} in ${expression.slice(0, 80)}`);
  }
  return result.result.value as T;
}

async function until(check: () => Promise<boolean> | boolean, what: string, ms = 20_000): Promise<void> {
  const started = Date.now();
  while (!(await check())) {
    if (Date.now() - started > ms) {
      throw new Error(`timed out waiting for ${what}`);
    }
    await Bun.sleep(25);
  }
}

const ANSWER = [
  "The **change** keeps the reader's place and moves the `scrollTop` only when the list grows above it.",
  "- one item with `code`\n- another item with a [link](https://example.com)\n- a third, longer item that wraps",
  "A plain paragraph that explains the result in a few short sentences. It mentions a file path such as `src/main.ts:42`.",
];

const answerText = (index: number): string => {
  let text = `**Answer ${index}.**`;
  for (let part = 0; text.length < 1024; part++) {
    text += `\n\n${ANSWER[part % ANSWER.length]}`;
  }
  return text;
};

const paneNodes = `(() => {
  const root = document.querySelector('.chat');
  if (!root) return 0;
  const walker = document.createTreeWalker(root);
  let count = 1;
  while (walker.nextNode()) count++;
  return count;
})()`;

const PAGE_PROCESSES: ReadonlySet<string> = new Set(["renderer", "GPU"]);

const PAGE_STATE = `JSON.stringify((() => {
  const log = document.querySelector('.log');
  const keys = [...document.querySelectorAll('.chat-list > li[data-key]')].map((row) => row.dataset.key);
  return {
    title: document.querySelector('.topbar-title')?.textContent,
    top: log?.scrollTop,
    height: log?.scrollHeight,
    client: log?.clientHeight,
    paints: __gate.paints.length,
    lastPainted: __gate.paints.at(-1)?.index,
    mounted: [keys[0], keys.at(-1), keys.length],
    gaps: [...document.querySelectorAll('.log-gap')].map((gap) => gap.style.height),
  };
})())`;

const cpuPercent = (start: NodeJS.CpuUsage, wallMs: number): number => {
  const used = process.cpuUsage(start);
  return ((used.user + used.system) / 1000 / wallMs) * 100;
};

async function flickerSweep(): Promise<boolean> {
  console.log("\nflicker sweep");
  const child = Bun.spawn(
    ["bun", join(import.meta.dir, "flicker.ts"), "--no-build", ...(args.has("--headed") ? ["--headed"] : [])],
    { cwd: root, stdout: "inherit", stderr: "inherit" },
  );
  return (await child.exited) !== 0;
}

async function main(): Promise<void> {
  await rm(work, { recursive: true, force: true });
  if (!args.has("--no-build")) {
    await build();
  }
  record({
    scenario: "S9",
    name: "person entry JS (gzip)",
    value: entryGzipKb(),
    unit: "KB",
    budget: "startGzipKb",
  });

  const dev = await startDevHub({
    dataDir: join(work, "hub"),
    port,
    webDist: join(root, "apps", "web", "dist"),
    tickMs: 5,
    history: 0,
    log: memoryLogger(),
  });
  const hub = dev.hub;
  const sessions = hub.service(SESSIONS);
  const journal = hub.service(JOURNAL);
  const grantId = sessions.list(dev.userId, false)[0]?.grantId ?? "";
  const commits: number[] = [];
  const append = journal.append.bind(journal);
  journal.append = (sessionId, events, within) => {
    const started = performance.now();
    const range = append(sessionId, events, within);
    commits.push(performance.now() - started);
    return range;
  };

  const since = async (sessionId: string, from: number): Promise<EventRow[]> => {
    const found: EventRow[] = [];
    for (;;) {
      const page = await journal.after(sessionId, found.at(-1)?.seq ?? from, 500);
      found.push(...page);
      if (page.length < 500) {
        return found;
      }
    }
  };

  const seed = (title: string, items: number): string => {
    const session = sessions.create(dev.userId, { grantId, cwd: "/home/dev/gate", title });
    const line = (payload: object) => JSON.stringify(payload);
    let batch: Parameters<typeof journal.append>[1][number][] = [];
    for (let index = 0; index < items; index++) {
      const kind = index % 3 === 0 ? "user_input" : index % 3 === 1 ? "assistant" : "result";
      batch.push({
        runId: null,
        stream: kind === "user_input" ? "hub" : "out",
        offFrom: null,
        offTo: null,
        kind,
        subtype: kind === "result" ? "success" : null,
        lane: "main",
        visible: true,
        opId: null,
        payload:
          kind === "user_input"
            ? line({
                type: "user",
                message: { role: "user", content: [{ type: "text", text: `question ${index}` }] },
              })
            : kind === "assistant"
              ? line({
                  type: "assistant",
                  message: {
                    content: [
                      {
                        type: "text",
                        text: answerText(index),
                      },
                    ],
                  },
                })
              : line({
                  type: "result",
                  subtype: "success",
                  is_error: false,
                  total_cost_usd: 0.01,
                  duration_ms: 900,
                }),
      });
      if (batch.length === 500) {
        append(session.id, batch);
        batch = [];
      }
    }
    if (batch.length > 0) {
      append(session.id, batch);
    }
    return session.id;
  };
  const small = seed("Gate 150", 150);
  const medium = seed("Gate 1500", 1500);
  const large = seed("Gate 10000", 10_000);
  const spare = seed("Gate spare", 60);
  const cold = seed("Gate cold", 90);
  const base = `http://127.0.0.1:${port}`;
  const titles = new Map([
    [small, "Gate 150"],
    [medium, "Gate 1500"],
    [large, "Gate 10000"],
    [spare, "Gate spare"],
    [cold, "Gate cold"],
  ]);
  const only = new Set((process.env.APEX_GATE_ONLY ?? "").split(",").filter(Boolean));
  const want = (scenario: string): boolean => only.size === 0 || only.has(scenario);

  const profile = join(work, "profile");
  const chrome = await launchChrome(chromeBinary, profile, Number(process.env.APEX_GATE_CDP_PORT ?? "9335"), {
    headed: args.has("--headed"),
  });
  try {
    const probe = readFileSync(join(import.meta.dir, "probe.js"), "utf8");
    const page = await chrome.page("about:blank");
    await page.send("Page.enable");
    await page.send("Runtime.enable");
    await page.send("Performance.enable");
    await page.send("Page.addScriptToEvaluateOnNewDocument", { source: probe });
    const paintedUntil = async (test: string, what: string, ms: number): Promise<void> => {
      if (!(await evaluate<boolean>(page, `__gate.waitFor(() => ${test}, ${ms})`))) {
        const state = await evaluate<string>(page, PAGE_STATE);
        throw new Error(`timed out waiting for ${what}; page: ${state}`);
      }
    };
    const open = async (sessionId: string): Promise<void> => {
      const title = titles.get(sessionId) ?? "";
      const onApp = await evaluate<boolean>(page, `location.origin === ${JSON.stringify(base)}`);
      if (onApp) {
        await evaluate(page, `(location.hash = '#/s/${sessionId}', true)`);
      } else {
        await page.send("Page.navigate", { url: `${base}/#/s/${sessionId}` });
      }
      await until(
        () =>
          evaluate<boolean>(
            page,
            `document.querySelector('.topbar-title')?.textContent === ${JSON.stringify(title)} && document.querySelectorAll('.chat-list .ev').length > 0`,
          ),
        `${title} open`,
      );
      await evaluate(page, "new Promise((done) => __gate.afterPaint(() => done(true)))");
    };

    await open(small);
    const firstPaint = await evaluate<number>(
      page,
      "new Promise((done) => __gate.afterPaint((at) => done(at - performance.timeOrigin)))",
    );
    record({
      scenario: "S9",
      name: "cold start to chat painted",
      value: firstPaint,
      unit: "ms",
      budget: "startColdMs",
    });

    if (want("S1")) {
      await Bun.sleep(2000);
      for (let round = 0; round < 12; round++) {
        const start = await chrome.cpuSample();
        await Bun.sleep(5000);
        const end = await chrome.cpuSample();
        const background = cpuUsed(start, end) - cpuUsed(start, end, PAGE_PROCESSES);
        if ((background * 1000 * 100) / 5000 < 0.5) {
          break;
        }
      }
      const idleStart = await metrics(page);
      const chromeIdle = await chrome.cpuSample();
      const hubIdle = process.cpuUsage();
      const idleWall = 20_000;
      await Bun.sleep(idleWall);
      const idleEnd = await metrics(page);
      const chromeIdleEnd = await chrome.cpuSample();
      const chromeSeconds = cpuUsed(chromeIdle, chromeIdleEnd);
      const pageSeconds = cpuUsed(chromeIdle, chromeIdleEnd, PAGE_PROCESSES);
      record({
        scenario: "S1",
        name: "idle page main thread",
        value: (((idleEnd.TaskDuration ?? 0) - (idleStart.TaskDuration ?? 0)) * 1000 * 100) / idleWall,
        unit: "%",
        budget: "idleMainPercent",
      });
      record({
        scenario: "S1",
        name: "idle all Chrome processes",
        value: (chromeSeconds * 1000 * 100) / idleWall,
        unit: "%",
        budget: "idleChromePercent",
      });
      record({
        scenario: "S1",
        name: "idle Chrome renderer and GPU",
        value: (pageSeconds * 1000 * 100) / idleWall,
        unit: "%",
      });
      const idleTypes = new Set([...chromeIdleEnd.values()].map((process) => process.type));
      for (const type of idleTypes) {
        if (!PAGE_PROCESSES.has(type)) {
          record({
            scenario: "S1",
            name: `idle Chrome ${type} process`,
            value: (cpuUsed(chromeIdle, chromeIdleEnd, new Set([type])) * 1000 * 100) / idleWall,
            unit: "%",
          });
        }
      }
      record({
        scenario: "S1",
        name: "idle style recalcs",
        value: (((idleEnd.RecalcStyleCount ?? 0) - (idleStart.RecalcStyleCount ?? 0)) * 1000) / idleWall,
        unit: "/s",
        budget: "idleRecalcPerSecond",
      });
      record({
        scenario: "S1",
        name: "idle hub and gate process",
        value: cpuPercent(hubIdle, idleWall),
        unit: "%",
      });
    }

    const stream = async (
      sessionId: string,
      label: string,
      load: {
        readonly command: string;
        readonly events: number;
        readonly markers: number;
        readonly gap: number;
      },
      throttle = 1,
      reportOnly = false,
    ) => {
      if (throttle > 1) {
        await page.send("Emulation.setCPUThrottlingRate", { rate: throttle });
      }
      await evaluate(page, "(__gate.paints = [], __gate.loafs = [], __gate.events = [], true)");
      await open(sessionId);
      await Bun.sleep(1000);
      await evaluate(page, "(__gate.paints = [], __gate.loafs = [], __gate.events = [], true)");
      const before = await metrics(page);
      const chromeBefore = await chrome.cpuSample();
      const started = Date.now();
      commits.length = 0;
      await sessions.send(dev.userId, sessionId, load.command, crypto.randomUUID());
      await paintedUntil(
        `__gate.paints.length >= ${load.markers}`,
        `${label} streamed`,
        load.events * load.gap + 30_000,
      );
      const wall = Date.now() - started;
      const after = await metrics(page);
      const chromeAfter = await chrome.cpuSample();
      const paints = await evaluate<{ ms: number }[]>(page, "__gate.paints");
      const loafs = await evaluate<number[]>(page, "__gate.loafs");
      const scenario = throttle > 1 ? "P1" : "S2";
      const report = reportOnly || throttle > 1;
      record({
        scenario,
        name: `${label}: line to paint p95`,
        value: percentile(
          paints.map((paint) => paint.ms),
          95,
        ),
        unit: "ms",
        budget: "lineToPaintP95Ms",
        reportOnly: report,
      });
      record({
        scenario,
        name: `${label}: Chrome main thread per event`,
        value: (((after.TaskDuration ?? 0) - (before.TaskDuration ?? 0)) * 1000) / load.events,
        unit: "ms",
        budget: "streamTaskMsPerEvent",
        reportOnly: report,
      });
      record({
        scenario,
        name: `${label}: page main thread`,
        value: (((after.TaskDuration ?? 0) - (before.TaskDuration ?? 0)) * 1000 * 100) / wall,
        unit: "%",
        budget: "streamMainPercent",
        reportOnly: report,
      });
      const share = (types: ReadonlySet<string> | null) =>
        (cpuUsed(chromeBefore, chromeAfter, types) * 1000 * 100) / wall;
      record({
        scenario,
        name: `${label}: all Chrome processes`,
        value: share(null),
        unit: "%",
        budget: "streamChromePercent",
        reportOnly: report,
      });
      for (const type of ["renderer", "GPU", "browser"]) {
        record({
          scenario,
          name: `${label}: Chrome ${type} process`,
          value: share(new Set([type])),
          unit: "%",
        });
      }
      record({
        scenario,
        name: `${label}: long animation frames`,
        value: loafs.length,
        unit: "",
        budget: "longAnimationFrames",
        reportOnly: report,
      });
      if (!report && !reportOnly) {
        record({
          scenario: "S13",
          name: `${label}: journal commit p95`,
          value: percentile(commits, 95),
          unit: "ms",
          budget: "commitP95Ms",
        });
      }
      if (throttle > 1) {
        await page.send("Emulation.setCPUThrottlingRate", { rate: 1 });
      }
    };
    if (want("S2")) {
      const mix = { command: "mix 200 50", events: 200, markers: 100, gap: 50 };
      await stream(small, "mix, 150 items", mix);
      await stream(medium, "mix, 1,500 items", mix);
      await stream(large, "mix, 10,000 items", mix);
      await stream(
        medium,
        "streamed text, 24 characters every 40 ms",
        { command: "typing 4 1024 40", events: 4, markers: 4, gap: 1800 },
        1,
        true,
      );
      await stream(
        medium,
        "1 KB markdown only",
        { command: "stream 150 50 1024", events: 150, markers: 150, gap: 50 },
        1,
        true,
      );
    }

    const typing = async (throttle: number) => {
      if (throttle > 1) {
        await page.send("Emulation.setCPUThrottlingRate", { rate: throttle });
      }
      await open(medium);
      await Bun.sleep(800);
      await evaluate(page, "(__gate.events = [], document.querySelector('textarea').focus(), true)");
      const streaming = sessions.send(dev.userId, medium, "stream 60 50 1024", crypto.randomUUID());
      for (const char of "the quick brown fox jumps over the lazy dog") {
        await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: char, text: char });
        await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: char });
        await Bun.sleep(70);
      }
      await streaming;
      await Bun.sleep(500);
      const events = await evaluate<{ name: string; duration: number }[]>(page, "__gate.events");
      const keys = events.filter((event) => ["keydown", "keypress", "input", "keyup"].includes(event.name));
      const durations = keys.length === 0 ? [0] : keys.map((event) => event.duration);
      record({
        scenario: throttle > 1 ? "P1" : "S4",
        name: "typing while streaming p95 (events over 16 ms)",
        value: percentile(durations, 95),
        unit: "ms",
        budget: "inputP95Ms",
        reportOnly: throttle > 1,
      });
      await evaluate(page, "(document.querySelector('textarea').value = '', true)");
      if (throttle > 1) {
        await page.send("Emulation.setCPUThrottlingRate", { rate: 1 });
      }
    };
    if (want("S4")) {
      await typing(1);
    }

    if (want("S5")) {
      await open(large);
      await Bun.sleep(800);
      let worstShift = 0;
      for (let pageIndex = 0; pageIndex < 6; pageIndex++) {
        const shift = await evaluate<number>(
          page,
          `new Promise((done) => {
            const log = document.querySelector('.log');
            let anchor = null;
            let seenLoading = false;
            let after = -1;
            let worst = 0;
            const started = performance.now();
            log.scrollTop = ${pageIndex % 2 === 0 ? 0 : 300};
            const visible = () => {
              const box = log.getBoundingClientRect();
              const row = [...document.querySelectorAll('.chat-list > li[data-key]')].find((element) => {
                const top = element.getBoundingClientRect().top;
                return top >= box.top && top < box.bottom;
              });
              return row ? { key: row.dataset.key, top: row.getBoundingClientRect().top } : null;
            };
            const check = () => {
              const loading = document.querySelector('.log-older') !== null;
              if (performance.now() - started > 5000) {
                done(-1);
                return;
              }
              if (after < 0 && (loading || !seenLoading)) {
                seenLoading = seenLoading || loading;
                if (loading) {
                  anchor = visible() ?? anchor;
                }
                requestAnimationFrame(check);
                return;
              }
              if (anchor === null) {
                done(-3);
                return;
              }
              const row = document.querySelector('.chat-list > li[data-key="' + anchor.key + '"]');
              if (!row) {
                done(-2);
                return;
              }
              worst = Math.max(worst, Math.abs(row.getBoundingClientRect().top - anchor.top));
              after += 1;
              if (after >= 10) {
                done(worst);
              } else {
                requestAnimationFrame(check);
              }
            };
            requestAnimationFrame(check);
          })`,
        );
        if (shift === -1) {
          throw new Error("scrolling up did not load older items");
        }
        if (shift < 0) {
          throw new Error(`the anchor row could not be followed (${shift})`);
        }
        worstShift = Math.max(worstShift, shift);
      }
      await page.send("HeapProfiler.collectGarbage");
      const paged = await metrics(page);
      const nodes = await evaluate<number>(page, paneNodes);
      record({
        scenario: "S5",
        name: "scroll back anchor shift (worst of 6 pages, top and near top)",
        value: worstShift,
        unit: "px",
        budget: "scrollAnchorPx",
      });
      record({
        scenario: "S5",
        name: "chat pane DOM nodes after 6 older pages",
        value: nodes,
        unit: "",
        budget: "domNodes",
      });
      record({
        scenario: "S5",
        name: "document nodes, live and detached",
        value: paged.Nodes ?? 0,
        unit: "",
      });
      record({
        scenario: "S5",
        name: "JS heap after 6 older pages (after GC)",
        value: (paged.JSHeapUsedSize ?? 0) / 1048576,
        unit: "MB",
        budget: "heapMb",
      });

      await evaluate(page, "(document.querySelector('.log').scrollTop = 20000, true)");
      await Bun.sleep(800);
      await evaluate(
        page,
        `(() => {
          const log = document.querySelector('.log');
          const track = { moves: [], backward: 0, lost: 0, running: true };
          window.__wheel = track;
          let last = null;
          const tick = () => {
            if (!track.running) return;
            const box = log.getBoundingClientRect();
            const rows = [...document.querySelectorAll('.chat-list > li[data-key]')];
            const seen = new Map(rows.map((row) => [row.dataset.key, row.getBoundingClientRect().top - box.top]));
            if (last !== null) {
              const common = [...last.keys()].find((key) => seen.has(key));
              if (common === undefined) {
                track.lost += 1;
              } else {
                const move = seen.get(common) - last.get(common);
                track.moves.push(move);
                if (move < -1) track.backward += 1;
              }
            }
            last = seen;
            requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
          return true;
        })()`,
      );
      const box = await evaluate<{ x: number; y: number }>(
        page,
        "(() => { const r = document.querySelector('.log').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()",
      );
      for (let step = 0; step < 90; step++) {
        await page.send("Input.dispatchMouseEvent", {
          type: "mouseWheel",
          x: box.x,
          y: box.y,
          deltaX: 0,
          deltaY: -100,
        });
        await Bun.sleep(33);
      }
      await Bun.sleep(600);
      const wheel = await evaluate<{ moves: number[]; backward: number; lost: number }>(
        page,
        "(window.__wheel.running = false, window.__wheel)",
      );
      record({
        scenario: "S5",
        name: "wheel scroll back: largest one-frame move",
        value: Math.max(0, ...wheel.moves.map(Math.abs)),
        unit: "px",
      });
      record({
        scenario: "S5",
        name: "wheel scroll back: frames moving the wrong way",
        value: wheel.backward + wheel.lost,
        unit: "",
        budget: "scrollWrongWayFrames",
      });
    }

    if (want("S6")) {
      const switchTo = async (title: string): Promise<number> => {
        const ms = await evaluate<number>(
          page,
          `new Promise((done) => {
            const row = [...document.querySelectorAll('.srow-a')].find((element) => element.querySelector('.srow-t')?.textContent === ${JSON.stringify(title)});
            if (!row) {
              done(-1);
              return;
            }
            const started = performance.now();
            row.click();
            const check = () => {
              const heading = document.querySelector('.topbar-title');
              if (heading && heading.textContent === ${JSON.stringify(title)} && document.querySelectorAll('.chat-list .ev').length > 0) {
                __gate.afterPaint((at) => done(at - performance.timeOrigin - started));
              } else if (performance.now() - started > 10000) {
                done(-2);
              } else {
                requestAnimationFrame(check);
              }
            };
            check();
          })`,
        );
        if (ms === -1) {
          throw new Error(`no sidebar row titled ${title}`);
        }
        if (ms === -2) {
          throw new Error(`switching to ${title} did not finish`);
        }
        return ms;
      };
      await open(spare);
      await Bun.sleep(500);
      await switchTo("Gate 150");
      await Bun.sleep(400);
      const warm = [];
      for (let round = 0; round < 5; round++) {
        warm.push(await switchTo("Gate spare"));
        await Bun.sleep(300);
        warm.push(await switchTo("Gate 150"));
        await Bun.sleep(300);
      }
      record({
        scenario: "S6",
        name: "switch, warm (median of 10)",
        value: percentile(warm, 50),
        unit: "ms",
        budget: "switchWarmMs",
      });
      record({
        scenario: "S6",
        name: "switch, cold",
        value: await switchTo("Gate cold"),
        unit: "ms",
        budget: "switchColdMs",
      });
    }
    if (want("S9")) {
      await open(spare);
      await Bun.sleep(800);
      await evaluate(page, "(__gate.paints = [], true)");
      const realtime = hub.service(REALTIME);
      await page.send("Network.enable");
      await page.send("Network.emulateNetworkConditions", {
        offline: true,
        latency: 0,
        downloadThroughput: -1,
        uploadThroughput: -1,
      });
      realtime.closePrincipal("user", dev.userId);
      const missedFrom = journal.head(spare);
      await sessions.send(dev.userId, spare, "stream 600 0 1024", crypto.randomUUID());
      await until(
        async () =>
          (await since(spare, missedFrom)).filter((item) => item.kind === "assistant").length >= 600,
        "600 lines committed while offline",
        30_000,
      );
      const paintedOffline = await evaluate<number>(page, "__gate.paints.length");
      await page.send("Network.emulateNetworkConditions", {
        offline: false,
        latency: 0,
        downloadThroughput: -1,
        uploadThroughput: -1,
      });
      const received: number[] = [];
      const stopListening = page.on("Network.webSocketFrameReceived", (params) => {
        const response = params.response as { payloadData?: string } | undefined;
        const frame = JSON.parse(response?.payloadData ?? "{}") as {
          t?: string;
          topic?: string;
          kind?: string;
          data?: { items?: { seq: number; kind: string }[] };
        };
        if (frame.t === "ev" && frame.topic === `s:${spare}` && frame.kind === "events") {
          for (const item of frame.data?.items ?? []) {
            if (item.kind === "assistant" && item.seq > missedFrom) {
              received.push(item.seq);
            }
          }
        }
      });
      const back = await evaluate<number>(
        page,
        "(window.dispatchEvent(new Event('online')), performance.timeOrigin + performance.now())",
      );
      await paintedUntil(
        "__gate.paints.some((paint) => paint.index === 599)",
        "catch-up after reconnect",
        30_000,
      );
      await Bun.sleep(300);
      stopListening();
      const last = await evaluate<number>(page, "__gate.paints.find((paint) => paint.index === 599).at");
      const unique = new Set(received);
      record({
        scenario: "S9",
        name: "600 missed lines, reconnect to last painted",
        value: last - back,
        unit: "ms",
        budget: "reconnectCatchUpMs",
      });
      record({
        scenario: "S9",
        name: "missed lines lost or doubled",
        value: 600 - unique.size + (received.length - unique.size) + paintedOffline,
        unit: "",
        budget: "reconnectLostOrDoubled",
      });
    }

    if (want("S13")) {
      const clientRun = async (count: number, seconds: number, streamLines: number) => {
        const child = Bun.spawn(
          [
            "bun",
            join(import.meta.dir, "clients.ts"),
            `ws://127.0.0.1:${port}/ws`,
            `s:${small}`,
            String(count),
            String(seconds),
          ],
          { stdout: "pipe", stderr: "ignore" },
        );
        await Bun.sleep(1500);
        const cpu = process.cpuUsage();
        const started = Date.now();
        let raw = 0;
        if (streamLines > 0) {
          const before = journal.head(small);
          await sessions.send(dev.userId, small, `stream ${streamLines} 10 2048`, crypto.randomUUID());
          await until(
            async () =>
              journal.head(small) - before > streamLines &&
              (await journal.after(small, Math.max(before, journal.head(small) - 3), 3)).some(
                (item) => item.kind === "result",
              ),
            "load stream",
            60_000,
          );
          const percent = cpuPercent(cpu, Date.now() - started);
          raw = (await since(small, before))
            .filter((item) => item.stream === "out")
            .reduce((sum, item) => sum + Buffer.byteLength(item.payload) + 1, 0);
          const output = await new Response(child.stdout).text();
          await child.exited;
          const counted = JSON.parse(output.trim() || "{}") as { bytes?: number };
          return { percent, raw, bytes: counted.bytes ?? 0 };
        }
        await Bun.sleep((seconds - 3) * 1000);
        const percent = cpuPercent(cpu, Date.now() - started);
        const output = await new Response(child.stdout).text();
        await child.exited;
        const counted = JSON.parse(output.trim() || "{}") as { bytes?: number };
        return { percent, raw, bytes: counted.bytes ?? 0 };
      };
      await page.send("Page.navigate", { url: "about:blank" });
      const idle3 = await clientRun(3, 12, 0);
      record({
        scenario: "S13",
        name: "hub with 3 idle clients",
        value: idle3.percent,
        unit: "%",
        budget: "hubPercent3ClientsIdle",
      });
      const busy20 = await clientRun(20, 14, 300);
      record({
        scenario: "S13",
        name: "hub with 20 clients while streaming",
        value: busy20.percent,
        unit: "%",
        budget: "hubPercent20Clients",
      });
      record({
        scenario: "S13",
        name: "wire bytes per client / raw line bytes",
        value: busy20.raw === 0 ? Number.NaN : busy20.bytes / 20 / busy20.raw,
        unit: "x",
        budget: "wireRatio",
      });
    }

    if (want("P1")) {
      await stream(
        medium,
        "P1 mix (4x CPU)",
        { command: "mix 120 50", events: 120, markers: 60, gap: 50 },
        4,
      );
      await typing(4);
    }
    page.close();
  } finally {
    await chrome.stop();
    await dev.stop();
  }

  if (args.has("--machine")) {
    for (const row of await machineHop(root)) {
      record(row);
    }
  }

  const misses = rows.filter((row) => {
    const limit = row.budget === undefined ? undefined : budgets[row.budget];
    return limit !== undefined && !row.reportOnly && !(row.value <= limit);
  });
  console.log(
    `\n${misses.length === 0 ? "gate passed" : `gate missed ${misses.length} budgets`} (fake Claude, this PC, ${new Date().toISOString()})`,
  );
  await Bun.write(join(work, "result.json"), JSON.stringify({ at: new Date().toISOString(), rows }, null, 2));
  const flickered = args.has("--no-flicker") ? false : await flickerSweep();
  process.exit(misses.length === 0 && !flickered ? 0 : 1);
}

await main();
