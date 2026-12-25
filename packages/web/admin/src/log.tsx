import type { LogInfo } from "./api";
import type { AdminContext } from "./context";

const KNOWN: ReadonlySet<string> = new Set([
  "machine.markHubHost",
  "machine.unmarkHubHost",
  "machine.remove",
  "grant.remove",
  "team.delete",
  "person.create",
  "person.makeAdmin",
  "person.dropAdmin",
  "person.resetLink",
  "person.recover",
  "person.delete",
  "person.deleteFailed",
]);

function field(entry: LogInfo, name: string): string {
  const value = entry.detail[name];
  return typeof value === "string" ? value : "";
}

export function LogPage({ ctx }: { readonly ctx: AdminContext }) {
  const { i18n, log, overview } = ctx;
  if (log.length === 0) {
    return <p className="adm-empty">{i18n.t("admin.log.empty")}</p>;
  }
  const day = new Intl.DateTimeFormat(i18n.locale, { dateStyle: "long" });
  const clock = new Intl.DateTimeFormat(i18n.locale, { timeStyle: "short" });
  const days: { readonly name: string; readonly entries: LogInfo[] }[] = [];
  for (const entry of log) {
    const name = day.format(entry.ts);
    const last = days.at(-1);
    if (last?.name === name) {
      last.entries.push(entry);
    } else {
      days.push({ name, entries: [entry] });
    }
  }
  const text = (entry: LogInfo): string =>
    KNOWN.has(entry.action)
      ? i18n.t(`admin.log.${entry.action}`, {
          name: field(entry, "name") || field(entry, "username"),
          machine: field(entry, "machine"),
          user: field(entry, "osUser"),
        })
      : `${entry.action} ${field(entry, "name") || field(entry, "username")}`.trim();
  return (
    <>
      {days.map((group) => (
        <section className="adm-sec" key={group.name}>
          <header className="adm-sec-head">
            <h2>{group.name}</h2>
          </header>
          <ul className="adm-box">
            {group.entries.map((entry) => {
              const who = overview.people.find((person) => person.id === entry.adminId);
              const error = field(entry, "error");
              return (
                <li key={entry.id} className="adm-log">
                  <time dateTime={new Date(entry.ts).toISOString()}>{clock.format(entry.ts)}</time>
                  <span>
                    {text(entry)}
                    {error === "" ? null : <span className="tone-bad"> {error}</span>}
                  </span>
                  <span className="muted">{who?.displayName ?? ""}</span>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      <p className="muted adm-small">{i18n.t("admin.log.note")}</p>
    </>
  );
}
