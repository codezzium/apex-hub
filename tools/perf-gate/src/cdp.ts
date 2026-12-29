type Listener = (params: Record<string, unknown>) => void;

const SEND_TIMEOUT_MS = 60_000;

export interface Cdp {
  send<T = Record<string, unknown>>(method: string, params?: Record<string, unknown>): Promise<T>;
  on(method: string, listener: Listener): () => void;
  close(): void;
}

export function connectCdp(url: string): Promise<Cdp> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    let next = 0;
    const waiting = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
    const listeners = new Map<string, Set<Listener>>();
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data)) as {
        id?: number;
        result?: unknown;
        error?: { message: string };
        method?: string;
        params?: Record<string, unknown>;
      };
      if (message.id !== undefined) {
        const entry = waiting.get(message.id);
        waiting.delete(message.id);
        if (message.error !== undefined) {
          entry?.reject(new Error(message.error.message));
        } else {
          entry?.resolve(message.result);
        }
        return;
      }
      if (message.method !== undefined) {
        for (const listener of listeners.get(message.method) ?? []) {
          listener(message.params ?? {});
        }
      }
    });
    socket.addEventListener("error", () => reject(new Error(`cannot reach ${url}`)));
    socket.addEventListener("open", () =>
      resolve({
        send: (method, params = {}) =>
          new Promise((done, fail) => {
            next += 1;
            const id = next;
            const timer = setTimeout(() => {
              waiting.delete(id);
              fail(new Error(`${method} did not answer within ${SEND_TIMEOUT_MS} ms`));
            }, SEND_TIMEOUT_MS);
            waiting.set(id, {
              resolve: (value) => {
                clearTimeout(timer);
                done(value as never);
              },
              reject: (error) => {
                clearTimeout(timer);
                fail(error);
              },
            });
            socket.send(JSON.stringify({ id, method, params }));
          }),
        on: (method, listener) => {
          const set = listeners.get(method) ?? new Set<Listener>();
          set.add(listener);
          listeners.set(method, set);
          return () => set.delete(listener);
        },
        close: () => socket.close(),
      }),
    );
  });
}

export type CpuSample = ReadonlyMap<number, { readonly type: string; readonly seconds: number }>;

export function cpuUsed(start: CpuSample, end: CpuSample, types: ReadonlySet<string> | null = null): number {
  let seconds = 0;
  for (const [id, process] of end) {
    if (types === null || types.has(process.type)) {
      seconds += process.seconds - (start.get(id)?.seconds ?? 0);
    }
  }
  return seconds;
}

export interface Chrome {
  readonly pid: number;
  readonly port: number;
  page(url: string): Promise<Cdp>;
  cpuSample(): Promise<CpuSample>;
  stop(): Promise<void>;
}

export function freePort(): number {
  const listener = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const port = listener.port;
  listener.stop(true);
  return port;
}

export interface ChromeOptions {
  readonly headed?: boolean;
  readonly scale?: number;
  readonly hosts?: readonly string[];
}

export async function launchChrome(
  binary: string,
  profile: string,
  port: number,
  options: ChromeOptions = {},
): Promise<Chrome> {
  const reachable = ["127.0.0.1", "localhost", ...(options.hosts ?? [])];
  const child = Bun.spawn(
    [
      binary,
      ...(options.headed === true ? [] : ["--headless"]),
      `--host-resolver-rules=MAP * ~NOTFOUND, ${reachable.map((host) => `EXCLUDE ${host}`).join(", ")}`,
      `--remote-debugging-port=${port}`,
      "--remote-debugging-address=127.0.0.1",
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-sync",
      "--disable-default-apps",
      "--disable-domain-reliability",
      "--disable-client-side-phishing-detection",
      "--no-pings",
      "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding",
      "--disable-backgrounding-occluded-windows",
      ...(options.scale === undefined ? [] : [`--force-device-scale-factor=${options.scale}`]),
      "--window-size=1400,900",
      "--new-window",
      "about:blank",
    ],
    { stdout: "ignore", stderr: "ignore" },
  );
  const started = Date.now();
  for (;;) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (response.ok) {
        break;
      }
    } catch {}
    if (Date.now() - started > 15_000) {
      child.kill();
      throw new Error("Chrome did not open its debug port");
    }
    await Bun.sleep(100);
  }
  let browser: Cdp | null = null;
  return {
    pid: child.pid,
    port,
    async page(url) {
      const response = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, {
        method: "PUT",
      });
      const target = (await response.json()) as { webSocketDebuggerUrl: string };
      return connectCdp(target.webSocketDebuggerUrl);
    },
    async cpuSample() {
      if (browser === null) {
        const response = await fetch(`http://127.0.0.1:${port}/json/version`);
        const version = (await response.json()) as { webSocketDebuggerUrl: string };
        browser = await connectCdp(version.webSocketDebuggerUrl);
      }
      const info = await browser.send<{ processInfo: { id: number; type: string; cpuTime: number }[] }>(
        "SystemInfo.getProcessInfo",
      );
      return new Map(
        info.processInfo.map((process) => [process.id, { type: process.type, seconds: process.cpuTime }]),
      );
    },
    async stop() {
      browser?.close();
      child.kill();
      await child.exited;
    },
  };
}
