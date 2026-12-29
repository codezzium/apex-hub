export * from "./fake-shells";

import type { ShellEvents, ShellHello, ShellInfo, TerminalSize } from "./shell";

export interface Heard extends ShellEvents {
  readonly hellos: ShellHello[];
  readonly infos: ShellInfo[];
  readonly sizes: TerminalSize[];
  readonly order: string[];
  text: string;
  modesText: string;
  bytes: number;
  mark: number;
  until(what: RegExp | (() => boolean), waitMs?: number): Promise<void>;
}

export function heard(): Heard {
  const decoder = new TextDecoder();
  const events: Heard = {
    hellos: [],
    infos: [],
    sizes: [],
    order: [],
    text: "",
    modesText: "",
    bytes: 0,
    mark: 0,
    hello: (hello) => {
      events.hellos.push(hello);
      events.order.push("hello");
    },
    modes: (sequence) => {
      events.modesText += decoder.decode(sequence);
      events.order.push("modes");
    },
    output: (data, mark) => {
      events.text += decoder.decode(data, { stream: true });
      events.bytes += data.length;
      events.mark = mark;
      events.order.push("output");
    },
    size: (size) => {
      events.sizes.push(size);
      events.order.push(`size ${size.cols}x${size.rows}`);
    },
    info: (info) => {
      events.infos.push(info);
    },
    async until(what, waitMs = 8000) {
      const met = typeof what === "function" ? what : () => what.test(events.text);
      const last = performance.now() + waitMs;
      while (!met()) {
        if (performance.now() > last) {
          throw new Error(`waited for ${String(what)}, heard ${JSON.stringify(events.text.slice(-400))}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    },
  };
  return events;
}
