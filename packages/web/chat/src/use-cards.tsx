import type { ContextUsage } from "@apex-hub/protocol";
import { type I18n, Popover } from "@apex-hub/web-kit";
import type { ReactNode } from "react";
import { modelName } from "./options";

export type UseLevel = "ok" | "warn" | "bad";

export interface LimitWindow {
  readonly key: string;
  readonly label: string;
  readonly percent: number;
  readonly level: UseLevel;
  readonly note: string | null;
}

export interface ChatLimits {
  readonly text: string;
  readonly title: string;
  readonly level: UseLevel;
  readonly windows: readonly LimitWindow[];
}

export const levelOfShare = (percent: number): UseLevel =>
  percent >= 90 ? "bad" : percent >= 70 ? "warn" : "ok";

function Share({ percent, level }: { readonly percent: number; readonly level: UseLevel }) {
  return (
    <span className="use-bar" data-level={level} aria-hidden="true">
      <span style={{ width: `${Math.min(100, Math.max(0, percent))}%` }} />
    </span>
  );
}

export function LimitsCard({ i18n, limits }: { readonly i18n: I18n; readonly limits: ChatLimits }) {
  const title = i18n.t("chat.limits.title");
  return (
    <Popover
      className="cstatus-use cstatus-open"
      panelClassName="menu use-card"
      label={title}
      side="top"
      align="end"
      panel={() => (
        <>
          <strong>{title}</strong>
          <ul>
            {limits.windows.map(({ key, label, percent, level, note }) => (
              <li key={key}>
                <span>{label}</span>
                <b data-level={level}>{i18n.t("chat.use.percent", { percent })}</b>
                <Share percent={percent} level={level} />
                {note === null ? null : <small>{note}</small>}
              </li>
            ))}
          </ul>
        </>
      )}
    >
      <span data-level={limits.level}>{limits.text}</span>
    </Popover>
  );
}

const ORDER: ReadonlyMap<string, number> = new Map([
  ["used", 0],
  ["free", 1],
  ["buffer", 2],
]);

function shortCount(i18n: I18n, value: number): string {
  const [size, unit] = value < 1000 ? [1, ""] : value < 999_950 ? [1000, "k"] : [1_000_000, "M"];
  const number = new Intl.NumberFormat(i18n.locale, { maximumFractionDigits: 1 });
  return `${number.format(value / size)}${unit}`;
}

function shareOf(i18n: I18n, tokens: number, max: number): string {
  const share = (tokens / max) * 100;
  const number = new Intl.NumberFormat(i18n.locale, { maximumFractionDigits: 1 });
  const percent = i18n.t("chat.use.percent", { percent: number.format(Math.max(share, 0.1)) });
  return share < 0.1 ? `<${percent}` : percent;
}

const underHome = (path: string): string => path.replace(/^\/(?:root|home\/[^/]+)(?=\/|$)/, "~");

export function pathInFolder(path: string, folder: string): string {
  const short = underHome(path);
  const inside = `${underHome(folder).replace(/\/$/, "")}/`;
  return short.startsWith(inside) ? short.slice(inside.length) : short;
}

function ContextPanel({
  i18n,
  context,
  folder,
  onCompact,
}: {
  readonly i18n: I18n;
  readonly context: ContextUsage;
  readonly folder: string;
  readonly onCompact: (() => void) | undefined;
}) {
  const { used, max, percent, categories, model, memory = [] } = context;
  const parts = categories
    .filter(({ tokens, kind }) => tokens > 0 && ORDER.has(kind))
    .toSorted((a, b) => (ORDER.get(a.kind) ?? 0) - (ORDER.get(b.kind) ?? 0));
  const nameOf = (id: string, name: string): string => {
    const key = `chat.context.part.${id}`;
    return i18n.has(key) ? i18n.t(key) : name;
  };
  const level = levelOfShare(percent);
  return (
    <>
      <header>
        <strong>{i18n.t("chat.context.use")}</strong>
        {onCompact === undefined ? null : (
          <button
            type="button"
            className="btn btn-outline btn-xs"
            title={i18n.t("chat.context.compact.hint")}
            onClick={onCompact}
          >
            {i18n.t("chat.context.compact")}
          </button>
        )}
      </header>
      <p>
        {model === undefined ? null : (
          <span>{modelName({ value: model, resolved: model, label: model, efforts: [] })}</span>
        )}
        <b data-level={level}>
          {i18n.t("chat.context.sum", {
            used: shortCount(i18n, used),
            max: shortCount(i18n, max),
            percent,
          })}
        </b>
      </p>
      {parts.length === 0 ? (
        <Share percent={percent} level={level} />
      ) : (
        <>
          <div className="ctx-bar" aria-hidden="true">
            {parts.map(({ id, kind, tokens }) => (
              <i key={id} data-part={id} data-kind={kind} style={{ flexGrow: tokens }} />
            ))}
          </div>
          <table>
            <thead>
              <tr>
                <th scope="col">{i18n.t("chat.context.category")}</th>
                <th scope="col">{i18n.t("chat.context.tokens")}</th>
                <th scope="col">%</th>
              </tr>
            </thead>
            <tbody>
              {parts.map(({ id, name, kind, tokens }) => (
                <tr key={id}>
                  <th scope="row">
                    <i data-part={id} data-kind={kind} />
                    {nameOf(id, name)}
                  </th>
                  <td>{shortCount(i18n, tokens)}</td>
                  <td>{shareOf(i18n, tokens, max)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      {memory.length === 0 ? null : (
        <table className="ctx-files">
          <caption>{i18n.t("chat.context.part.memory_files")}</caption>
          <tbody>
            {memory.map(({ path, tokens }) => (
              <tr key={path}>
                <th scope="row">{pathInFolder(path, folder)}</th>
                <td>{shortCount(i18n, tokens)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}

export function ContextCard({
  i18n,
  context,
  folder,
  onCompact,
  children,
}: {
  readonly i18n: I18n;
  readonly context: ContextUsage;
  readonly folder: string;
  readonly onCompact?: (() => void) | undefined;
  readonly children: ReactNode;
}) {
  return (
    <Popover
      className="cstatus-ctx cstatus-open"
      panelClassName="menu use-card ctx-card"
      label={i18n.t("chat.context.use")}
      side="top"
      align="end"
      panel={(close) => (
        <ContextPanel
          i18n={i18n}
          context={context}
          folder={folder}
          onCompact={
            onCompact === undefined
              ? undefined
              : () => {
                  close(true);
                  onCompact();
                }
          }
        />
      )}
    >
      {children}
    </Popover>
  );
}
