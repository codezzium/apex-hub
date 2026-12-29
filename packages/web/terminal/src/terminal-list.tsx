import { Dialog, type I18n } from "@apex-hub/web-kit";
import { SquareTerminal, X } from "lucide-react";
import { useEffect, useSyncExternalStore } from "react";
import type { Seats } from "./seats";
import { terminalTitle } from "./terminal-pane";

export function TerminalList({
  i18n,
  seats,
  onOpen,
  onEnd,
  onClose,
}: {
  readonly i18n: I18n;
  readonly seats: Seats;
  readonly onOpen: (id: string) => void;
  readonly onEnd: (id: string) => void;
  readonly onClose: () => void;
}) {
  const { t } = i18n;
  const names = useSyncExternalStore(seats.subscribe, seats.names);
  useEffect(() => {
    seats.refresh().catch(() => undefined);
  }, [seats]);
  const open = new Set(seats.list.map(({ id }) => id));
  const rows = [...names].filter(([id]) => open.has(id));
  return (
    <Dialog title={t("term.list")} closeLabel={t("term.list.done")} onClose={onClose} className="term-list">
      {rows.length === 0 ? <p className="term-list-none">{t("term.list.none")}</p> : null}
      <ul>
        {rows.map(([id, name]) => {
          const title = terminalTitle(i18n, name);
          return (
            <li key={id}>
              <button type="button" className="term-list-row" onClick={() => onOpen(id)}>
                <SquareTerminal className="icon-sm" />
                <span className="term-list-name">{title}</span>
                <span className="term-list-place">
                  {name.machineName} · {name.cwd}
                </span>
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                aria-label={`${t("term.close")}: ${title}`}
                onClick={() => onEnd(id)}
              >
                <X className="icon-sm" />
              </button>
            </li>
          );
        })}
      </ul>
    </Dialog>
  );
}
