import { useState } from "react";
import type { ActiveWeb } from "./registry";

export function Shell({ web }: { readonly web: ActiveWeb }) {
  const entries = web.registry.nav();
  const [activeId, setActiveId] = useState<string | null>(entries[0]?.id ?? null);
  const current = entries.find((entry) => entry.id === activeId) ?? null;
  const View = current?.view ?? null;
  return (
    <div className="apex-shell" lang={web.i18n.locale}>
      <nav aria-label={web.i18n.t("shell.nav")}>
        <strong>apex-hub</strong>
        <ul>
          {entries.map((entry) => (
            <li key={entry.id}>
              <button
                type="button"
                data-entry={entry.id}
                aria-current={entry.id === activeId ? "page" : undefined}
                onClick={() => setActiveId(entry.id)}
              >
                {web.i18n.t(entry.labelKey)}
              </button>
            </li>
          ))}
        </ul>
      </nav>
      <main>{View === null ? <p>{web.i18n.t("shell.empty")}</p> : <View />}</main>
    </div>
  );
}
