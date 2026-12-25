import type { Database } from "./database";

export type Param = string | number | null;

export interface RemoteStore {
  read<Row>(text: string, params?: readonly Param[]): Promise<Row[]>;
  deleteEvents(sessionId: string): void;
  onEventsStored(fn: (lastSeqs: ReadonlyMap<string, number>) => void): void;
  bind(hubId: string): Promise<void>;
  fail(reason: string): void;
  settled(): Promise<void> | null;
  table(name: string): string;
}

export interface HubStore {
  readonly db: Database;
  readonly remote: RemoteStore | null;
  settled(): Promise<void> | null;
  close(): Promise<void>;
}

export function localStore(db: Database): HubStore {
  return {
    db,
    remote: null,
    settled: () => null,
    async close() {
      db.close();
    },
  };
}
