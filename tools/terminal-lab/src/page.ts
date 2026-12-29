export interface Page {
  eval(expression: string): Promise<unknown>;
  send(method: string, params?: object): Promise<unknown>;
  close(): void;
}

export async function connect(port: number): Promise<Page> {
  const list = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as readonly {
    readonly type: string;
    readonly url: string;
    readonly webSocketDebuggerUrl: string;
  }[];
  const target = list.find(({ type, url }) => type === "page" && url.startsWith("http"));
  if (target === undefined) {
    throw new Error("the browser has no page");
  }
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve) => {
    socket.onopen = resolve;
  });
  let next = 0;
  const waiting = new Map<number, (result: unknown) => void>();
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(String(data)) as { readonly id?: number; readonly result?: unknown };
    if (message.id !== undefined) {
      waiting.get(message.id)?.(message.result);
      waiting.delete(message.id);
    }
  };
  const send = (method: string, params: object = {}): Promise<unknown> => {
    next += 1;
    const id = next;
    socket.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve) => {
      waiting.set(id, resolve);
    });
  };
  return {
    send,
    async eval(expression) {
      const answer = (await send("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true,
      })) as { readonly result?: { readonly value?: unknown } };
      return answer.result?.value;
    },
    close: () => socket.close(),
  };
}
