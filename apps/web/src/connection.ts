import { problemKey } from "@apex-hub/web-kit";
import type { SyncClient } from "@apex-hub/web-sync";

export type AwayReason = "hub" | "database";

export interface Connection {
  subscribe(listener: () => void): () => void;
  reason(): AwayReason;
  retry(): void;
}

export interface WatchOptions {
  readonly sync: Pick<SyncClient, "onStatus" | "retryNow">;
  readonly signedIn: () => Promise<boolean>;
  readonly onSignedOut: () => void;
}

export function awayReason(error: unknown): AwayReason {
  return problemKey(error) === "database_away" ? "database" : "hub";
}

const AWAY_KEYS: ReadonlySet<string | null> = new Set([
  "hub_away",
  "link_dropped",
  "hub_broken",
  "database_away",
]);

export function isAway(error: unknown): boolean {
  return AWAY_KEYS.has(problemKey(error));
}

export function watchConnection({ sync, signedIn, onSignedOut }: WatchOptions): Connection {
  const listeners = new Set<() => void>();
  let reason: AwayReason = "hub";
  let asking = false;
  const tell = (next: AwayReason): void => {
    if (reason !== next) {
      reason = next;
      for (const listener of listeners) {
        listener();
      }
    }
  };
  sync.onStatus((status) => {
    if (status !== "offline" || asking) {
      return;
    }
    asking = true;
    signedIn().then(
      (yes) => {
        asking = false;
        if (yes) {
          tell("hub");
        } else {
          onSignedOut();
        }
      },
      (error: unknown) => {
        asking = false;
        tell(awayReason(error));
      },
    );
  });
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    reason: () => reason,
    retry: () => sync.retryNow(),
  };
}
