import { type I18n, useLater } from "@apex-hub/web-kit";
import { useSyncExternalStore } from "react";
import type { AwayReason, Connection } from "./connection";

const AWAY_MS = 2500;
const HOLD_MS = 1000;

export function useAway(live: boolean): boolean {
  return useLater(!live, AWAY_MS, HOLD_MS);
}

const never = (): (() => void) => () => undefined;
const plain = (): AwayReason => "hub";

export function AwayLine({
  i18n,
  connection,
}: {
  readonly i18n: I18n;
  readonly connection: Connection | undefined;
}) {
  const reason = useSyncExternalStore(connection?.subscribe ?? never, connection?.reason ?? plain);
  return (
    <div className="away-line" role="status">
      <span>{i18n.t(`app.away.${reason}`)}</span>
      {connection === undefined ? null : (
        <button type="button" className="btn btn-outline btn-xs" onClick={connection.retry}>
          {i18n.t("app.away.retry")}
        </button>
      )}
    </div>
  );
}
