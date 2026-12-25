import type { FileMode } from "@apex-hub/protocol";
import { type I18n, Popover, Tip } from "@apex-hub/web-kit";
import {
  Check,
  CodeXml,
  Dumbbell,
  FolderDown,
  Hand,
  type LucideIcon,
  NotebookPen,
  Rocket,
  Zap,
} from "lucide-react";
import { type KeyboardEvent, useEffect, useId, useRef } from "react";
import {
  type ChatOptions,
  currentModel,
  effortLabel,
  MODE_CHOICES,
  type ModelState,
  nextMode,
} from "./options";

export interface ModeState extends ModelState {
  readonly permissionMode: string;
  readonly effort: string | null;
  readonly appliedEffort: string | null;
  readonly ultracode: boolean;
  readonly ultracodeAvailable: boolean | null;
  readonly fileMode: FileMode | null;
}

const MODE_ICONS: Readonly<Record<string, LucideIcon>> = {
  default: Hand,
  acceptEdits: CodeXml,
  plan: NotebookPen,
  auto: Zap,
};

export function ModeIcon({
  mode,
  className = "icon-sm",
}: {
  readonly mode: string;
  readonly className?: string;
}) {
  const Icon = MODE_ICONS[mode] ?? Hand;
  return <Icon className={className} />;
}

const WANTED_MS = 3000;

export function useWanted(actual: string | null, scope: string) {
  const wanted = useRef<{ readonly scope: string; readonly value: string; readonly at: number } | null>(null);
  useEffect(() => {
    if (wanted.current?.value === actual) {
      wanted.current = null;
    }
  }, [actual]);
  return {
    get: (): string | null => {
      const last = wanted.current;
      return last !== null && last.scope === scope && performance.now() - last.at < WANTED_MS
        ? last.value
        : actual;
    },
    set: (value: string): void => {
      wanted.current = { scope, value, at: performance.now() };
    },
  };
}

function stepOf(key: string): number {
  if (key === "ArrowRight" || key === "ArrowUp") {
    return 1;
  }
  return key === "ArrowLeft" || key === "ArrowDown" ? -1 : 0;
}

function EffortRow({
  i18n,
  levels,
  effort,
  onOptions,
}: {
  readonly i18n: I18n;
  readonly levels: readonly string[];
  readonly effort: string | null;
  readonly onOptions: (options: ChatOptions) => void;
}) {
  const index = effort === null ? -1 : levels.indexOf(effort);
  const wanted = useWanted(effort, "effort");
  const latest = (): number => {
    const value = wanted.get();
    return value === null ? -1 : levels.indexOf(value);
  };
  const choose = (next: number): void => {
    const level = levels[next];
    if (level !== undefined && level !== wanted.get()) {
      wanted.set(level);
      onOptions({ effort: level });
    }
  };
  const onKey = (event: KeyboardEvent<HTMLDivElement>): void => {
    const index = latest();
    const last = levels.length - 1;
    let next: number | null = null;
    if (event.key === "Home") {
      next = 0;
    } else if (event.key === "End") {
      next = last;
    } else {
      const step = stepOf(event.key);
      if (step !== 0) {
        next = index < 0 ? (step > 0 ? 0 : last) : Math.min(last, Math.max(0, index + step));
      }
    }
    if (next !== null) {
      event.preventDefault();
      choose(next);
    }
  };
  const label = effort === null ? null : effortLabel(i18n, effort);
  return (
    <div className="mode-row">
      <Tip label={i18n.t("chat.effort.next")}>
        <button type="button" className="mode-cycle" onClick={() => choose((latest() + 1) % levels.length)}>
          <Dumbbell className="icon-sm mode-icon" />
          <span className="mode-row-label">
            {i18n.t("chat.options.effort")}
            {label === null ? null : <span className="mode-row-note"> ({label})</span>}
          </span>
        </button>
      </Tip>
      <div
        className="effort-track"
        role="slider"
        tabIndex={0}
        aria-label={i18n.t("chat.options.effort")}
        aria-valuemin={0}
        aria-valuemax={levels.length - 1}
        aria-valuenow={index < 0 ? undefined : index}
        aria-valuetext={label ?? undefined}
        onKeyDown={onKey}
      >
        {levels.map((level, at) => (
          <Tip label={effortLabel(i18n, level)} key={level}>
            <button
              type="button"
              className="effort-dot"
              tabIndex={-1}
              aria-label={effortLabel(i18n, level)}
              aria-current={at === index || undefined}
              onClick={() => choose(at)}
            />
          </Tip>
        ))}
      </div>
    </div>
  );
}

export function ModePill({
  i18n,
  session,
  fileDefault,
  onOptions,
}: {
  readonly i18n: I18n;
  readonly session: ModeState;
  readonly fileDefault?: FileMode | undefined;
  readonly onOptions: (options: ChatOptions) => void;
}) {
  const mode = session.permissionMode;
  const name = i18n.t(`chat.mode.${mode}`);
  const model = currentModel(session);
  const levels = model?.efforts ?? [];
  const effort = session.effort ?? session.appliedEffort;
  const shown =
    effort === null || levels.length === 0 || levels.includes(effort) ? levels : [...levels, effort];
  const wantedMode = useWanted(mode, "mode");
  const wantedUltracode = useWanted(session.ultracode ? "on" : "off", "ultracode");
  const fileMode = session.fileMode ?? fileDefault ?? "folder";
  const wantedFiles = useWanted(fileMode, "files");
  const filesId = useId();
  const onKey = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key === "Tab" && event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey) {
      event.preventDefault();
      const next = nextMode(wantedMode.get() ?? mode);
      wantedMode.set(next);
      onOptions({ permissionMode: next });
    }
  };
  return (
    <Popover
      onKey={onKey}
      className="pill"
      panelClassName="menu mode-panel"
      label={i18n.t("chat.mode.title")}
      title={i18n.t("chat.mode.pill", { mode: name })}
      side="top"
      align="end"
      panel={(close) => (
        <>
          <header className="mode-h">
            <span>{i18n.t("chat.mode.title")}</span>
            <span className="mode-keys">
              <kbd className="kbd">⇧</kbd> + <kbd className="kbd">tab</kbd> {i18n.t("chat.mode.switch")}
            </span>
          </header>
          <div className="mode-list" role="menu" aria-label={i18n.t("chat.mode.title")}>
            {MODE_CHOICES.map((choice) => (
              <button
                key={choice}
                type="button"
                role="menuitemradio"
                className="mode-item"
                aria-checked={choice === mode}
                tabIndex={choice === mode ? 0 : -1}
                onClick={() => {
                  if (choice !== mode) {
                    onOptions({ permissionMode: choice });
                  }
                  close(true);
                }}
                onKeyDown={(event) => {
                  const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
                  if (step === 0) {
                    return;
                  }
                  event.preventDefault();
                  const items = [
                    ...(event.currentTarget.parentElement?.querySelectorAll<HTMLElement>(".mode-item") ?? []),
                  ];
                  const at = items.indexOf(event.currentTarget);
                  items[(at + step + items.length) % items.length]?.focus();
                }}
              >
                <ModeIcon mode={choice} className="icon-sm mode-icon" />
                <span className="mode-text">
                  <span className="mode-label">{i18n.t(`chat.mode.${choice}`)}</span>
                  <span className="mode-desc">{i18n.t(`chat.mode.about.${choice}`)}</span>
                </span>
                <Check className="icon-sm mode-check" />
              </button>
            ))}
          </div>
          <hr className="mode-sep" />
          {shown.length === 0 ? null : (
            <EffortRow i18n={i18n} levels={shown} effort={effort} onOptions={onOptions} />
          )}
          {session.ultracodeAvailable === true ? (
            <Tip label={i18n.t("chat.ultracode.hint")}>
              <button
                type="button"
                role="switch"
                className="mode-row mode-switch"
                aria-checked={session.ultracode}
                onClick={() => {
                  const next = wantedUltracode.get() !== "on";
                  wantedUltracode.set(next ? "on" : "off");
                  onOptions({ ultracode: next });
                }}
              >
                <Rocket className="icon-sm mode-icon" />
                <span className="mode-row-label">Ultracode</span>
                <span className="switch-ui" aria-hidden="true" />
              </button>
            </Tip>
          ) : null}
          {fileDefault === undefined ? null : (
            <Tip label={i18n.t("chat.files.hint")}>
              <button
                type="button"
                role="switch"
                className="mode-row mode-switch"
                aria-checked={fileMode === "folder"}
                aria-labelledby={`${filesId}-name`}
                aria-describedby={`${filesId}-hint`}
                onClick={() => {
                  const next = wantedFiles.get() === "folder" ? "message" : "folder";
                  wantedFiles.set(next);
                  onOptions({ fileMode: next === fileDefault ? null : next });
                }}
              >
                <FolderDown className="icon-sm mode-icon" />
                <span className="mode-text">
                  <span className="mode-row-label" id={`${filesId}-name`}>
                    {i18n.t("chat.files.toFolder")}
                  </span>
                  <span className="mode-desc mode-touch">{i18n.t("chat.files.session")}</span>
                </span>
                <span id={`${filesId}-hint`} hidden>
                  {i18n.t("chat.files.hint")}
                </span>
                <span className="switch-ui" aria-hidden="true" />
              </button>
            </Tip>
          )}
        </>
      )}
    >
      <ModeIcon mode={mode} />
      <span className="pill-label">{name}</span>
    </Popover>
  );
}
