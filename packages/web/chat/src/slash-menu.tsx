import type { I18n } from "@apex-hub/web-kit";
import { useEffect, useRef, useState } from "react";

export interface SlashCommandInfo {
  readonly name: string;
  readonly description: string;
  readonly argumentHint: string;
  readonly aliases: readonly string[];
}

export const HUB_SLASH_COMMANDS = ["update-claude", "clear", "resume"] as const;
export type HubSlashCommand = (typeof HUB_SLASH_COMMANDS)[number];

const HUB_COMMANDS: readonly (SlashCommandInfo & { readonly name: HubSlashCommand })[] = [
  { name: "update-claude", description: "", argumentHint: "", aliases: [] },
  { name: "clear", description: "", argumentHint: "[name]", aliases: ["reset", "new"] },
  { name: "resume", description: "", argumentHint: "[search]", aliases: [] },
];

export interface SlashCommandsPort {
  list(
    sessionId: string,
    options?: { readonly probe?: boolean },
  ): Promise<readonly SlashCommandInfo[] | null>;
}

export type SlashPick =
  | { readonly kind: "hub"; readonly name: HubSlashCommand }
  | { readonly kind: "claude"; readonly name: string };

const KNOWN = new Map<string, readonly SlashCommandInfo[]>();
const TRIES = 8;
const RETRY_MS = 1500;
const RELOAD_MS = 3000;

export function useClaudeCommands(
  port: SlashCommandsPort | undefined,
  sessionId: string,
): { readonly commands: readonly SlashCommandInfo[] | null; refresh(): void } {
  const [commands, setCommands] = useState(() => KNOWN.get(sessionId) ?? null);
  const [reloads, setReloads] = useState(0);
  useEffect(() => {
    if (port === undefined || (reloads === 0 && KNOWN.has(sessionId))) {
      return;
    }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let tries = 0;
    const load = (): void => {
      port.list(sessionId, reloads === 0 ? {} : { probe: false }).then(
        (list) => {
          if (cancelled) {
            return;
          }
          if (list !== null) {
            KNOWN.set(sessionId, list);
            setCommands(list);
          } else if (tries < TRIES) {
            tries += 1;
            timer = setTimeout(load, RETRY_MS);
          }
        },
        () => undefined,
      );
    };
    if (reloads === 0) {
      load();
    } else {
      timer = setTimeout(load, RELOAD_MS);
    }
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [port, sessionId, reloads]);
  return { commands, refresh: () => setReloads((count) => count + 1) };
}

export interface SlashEntry {
  readonly pick: SlashPick;
  readonly command: SlashCommandInfo;
  readonly rank: number;
  readonly alias?: string;
}

export function slashQuery(text: string): string | null {
  const match = /^\/(\S*)$/.exec(text);
  return match === null ? null : (match[1] ?? "").toLowerCase();
}

export function hubCommandOf(text: string): { readonly name: HubSlashCommand; readonly args: string } | null {
  const match = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(text.trim());
  if (match === null) {
    return null;
  }
  const word = (match[1] ?? "").toLowerCase();
  const found = HUB_COMMANDS.find((command) => command.name === word || command.aliases.includes(word));
  return found === undefined ? null : { name: found.name, args: (match[2] ?? "").trim() };
}

interface Found<T> {
  readonly command: T;
  readonly rank: number;
  readonly alias?: string;
}

function found<T extends SlashCommandInfo>(command: T, query: string): Found<T> | null {
  const { name, aliases } = command;
  const alias = aliases.includes(query) ? query : aliases.find((other) => other.startsWith(query));
  if (name === query || (name.startsWith(query) && alias !== query)) {
    return { command, rank: name === query ? 0 : 1 };
  }
  if (alias !== undefined) {
    return { command, rank: alias === query ? 0 : 2, alias };
  }
  return name.includes(query) ? { command, rank: 3 } : null;
}

function filtered<T extends SlashCommandInfo>(commands: readonly T[], query: string): Found<T>[] {
  return commands.flatMap((command) => found(command, query) ?? []).sort((a, b) => a.rank - b.rank);
}

export function slashEntries(
  i18n: I18n,
  query: string,
  claude: readonly SlashCommandInfo[] | null,
): { readonly hub: readonly SlashEntry[]; readonly claude: readonly SlashEntry[] } {
  const hub = filtered(HUB_COMMANDS, query).map(({ command, ...match }) => ({
    ...match,
    pick: { kind: "hub", name: command.name } as const,
    command: { ...command, description: i18n.t(`chat.slash.hub.${command.name}`) },
  }));
  const taken = new Set<string>(HUB_COMMANDS.map((command) => command.name));
  const own = filtered(
    (claude ?? []).filter((command) => !taken.has(command.name)),
    query,
  ).map((match) => ({ ...match, pick: { kind: "claude", name: match.command.name } as const }));
  return { hub, claude: own };
}

export function closest(entries: readonly SlashEntry[]): number {
  const best = Math.min(...entries.map(({ rank }) => rank));
  return entries.findIndex(({ rank }) => rank === best);
}

export function SlashMenu({
  i18n,
  id,
  hub,
  claude,
  claudeKnown,
  active,
  onActive,
  onPick,
}: {
  readonly i18n: I18n;
  readonly id: string;
  readonly hub: readonly SlashEntry[];
  readonly claude: readonly SlashEntry[];
  readonly claudeKnown: boolean;
  readonly active: number;
  readonly onActive: (index: number) => void;
  readonly onPick: (entry: SlashEntry) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = list.current;
    const element = box?.querySelector<HTMLElement>(`[data-index="${active}"]`);
    if (box === null || box === undefined || element === null || element === undefined) {
      return;
    }
    const top = element.offsetTop;
    const bottom = top + element.offsetHeight;
    if (top < box.scrollTop) {
      box.scrollTop = top;
    } else if (bottom > box.scrollTop + box.clientHeight) {
      box.scrollTop = bottom - box.clientHeight;
    }
  }, [active]);
  const row = (entry: SlashEntry, index: number) => (
    <div
      key={`${entry.pick.kind}:${entry.command.name}`}
      id={`${id}-${index}`}
      role="option"
      aria-selected={index === active}
      data-index={index}
      data-highlighted={index === active ? "" : undefined}
      className="menu-item slash-item"
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onPick(entry);
        }
      }}
      onMouseDown={(event) => event.preventDefault()}
      onMouseMove={() => {
        if (index !== active) {
          onActive(index);
        }
      }}
      onClick={() => onPick(entry)}
    >
      <span className="slash-name">/{entry.command.name}</span>
      {entry.alias === undefined ? null : <span className="slash-hint">(/{entry.alias})</span>}
      {entry.command.argumentHint === "" ? null : (
        <span className="slash-hint">{entry.command.argumentHint}</span>
      )}
      {entry.command.description === "" ? null : (
        <span className="slash-desc">{entry.command.description}</span>
      )}
    </div>
  );
  return (
    <div ref={list} id={id} className="menu slash" role="listbox" aria-label={i18n.t("chat.slash.label")}>
      {hub.length === 0 ? null : (
        <>
          <div className="menu-title">{i18n.t("chat.slash.hub")}</div>
          {hub.map((entry, index) => row(entry, index))}
        </>
      )}
      {!claudeKnown ? null : (
        <>
          {hub.length === 0 ? null : <hr className="menu-sep" />}
          <div className="menu-title">{i18n.t("chat.slash.claude")}</div>
          {claude.map((entry, index) => row(entry, hub.length + index))}
          {claude.length > 0 ? null : <output className="slash-note">{i18n.t("chat.slash.none")}</output>}
        </>
      )}
    </div>
  );
}
