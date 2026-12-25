import { type PostgresSettings, TLS_MODES } from "./postgres";

export function testPostgres(
  env: Readonly<Record<string, string | undefined>> = process.env,
): PostgresSettings | null {
  const host = env.APEX_TEST_DB_HOST;
  if (host === undefined || host === "") {
    return null;
  }
  return {
    host,
    port: Number(env.APEX_TEST_DB_PORT ?? "5432"),
    database: env.APEX_TEST_DB_NAME ?? "apex",
    user: env.APEX_TEST_DB_USER ?? "apex",
    password: env.APEX_TEST_DB_PASSWORD ?? "",
    tls: TLS_MODES[0],
  };
}

export const testSchema = (): string => `t_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;

interface Pair {
  readonly client: Bun.Socket<unknown>;
  upstream: Bun.Socket<unknown> | null;
  waiting: Uint8Array[];
}

export interface Link {
  readonly settings: PostgresSettings;
  cut(): void;
  mend(): void;
  hold(): void;
  release(): void;
  close(): void;
}

export function linkTo(target: PostgresSettings): Link {
  const pairs = new Set<Pair>();
  let away = false;
  let held = false;
  const pass = (pair: Pair): void => {
    if (held || pair.upstream === null) {
      return;
    }
    for (const chunk of pair.waiting.splice(0)) {
      pair.upstream.write(chunk);
    }
  };
  const byClient = new Map<Bun.Socket<unknown>, Pair>();
  const server = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open(client) {
        if (away) {
          client.terminate();
          return;
        }
        const pair: Pair = { client, upstream: null, waiting: [] };
        pairs.add(pair);
        byClient.set(client, pair);
        void Bun.connect({
          hostname: target.host,
          port: target.port,
          socket: {
            open(upstream) {
              pair.upstream = upstream;
              pass(pair);
            },
            data(_upstream, chunk) {
              client.write(chunk);
            },
            close() {
              client.end();
            },
          },
        });
      },
      data(client, chunk) {
        const pair = byClient.get(client);
        if (pair !== undefined) {
          pair.waiting.push(Uint8Array.from(chunk));
          pass(pair);
        }
      },
      close(client) {
        const pair = byClient.get(client);
        if (pair !== undefined) {
          pair.upstream?.end();
          pairs.delete(pair);
          byClient.delete(client);
        }
      },
    },
  });
  return {
    settings: { ...target, host: "127.0.0.1", port: server.port },
    cut() {
      away = true;
      for (const pair of pairs) {
        pair.client.terminate();
        pair.upstream?.terminate();
      }
    },
    mend() {
      away = false;
    },
    hold() {
      held = true;
    },
    release() {
      held = false;
      for (const pair of pairs) {
        pass(pair);
      }
    },
    close() {
      server.stop(true);
    },
  };
}
