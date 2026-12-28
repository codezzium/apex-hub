import type { FileMode } from "@apex-hub/protocol";
import { type I18n, Popover } from "@apex-hub/web-kit";
import { CodeXml, Hand, type LucideIcon, NotebookPen, Zap } from "lucide-react";
import { type ComponentType, type KeyboardEvent, useEffect, useRef } from "react";
import { type ChatOptions, type ModelState, nextMode } from "./options";

export interface ModeState extends ModelState {
  readonly permissionMode: string;
  readonly effort: string | null;
  readonly appliedEffort: string | null;
  readonly ultracode: boolean;
  readonly ultracodeAvailable: boolean | null;
  readonly fileMode: FileMode | null;
}

export interface ModePanelProps {
  readonly i18n: I18n;
  readonly session: ModeState;
  readonly fileDefault?: FileMode | undefined;
  readonly onOptions: (options: ChatOptions) => void;
  readonly onClose: () => void;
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

export function ModePill({
  i18n,
  session,
  fileDefault,
  onOptions,
  Panel,
}: Omit<ModePanelProps, "onClose"> & { readonly Panel: ComponentType<ModePanelProps> | undefined }) {
  const mode = session.permissionMode;
  const name = i18n.t(`chat.mode.${mode}`);
  const wantedMode = useWanted(mode, "mode");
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
      panel={(close) =>
        Panel === undefined ? null : (
          <Panel
            i18n={i18n}
            session={session}
            fileDefault={fileDefault}
            onOptions={onOptions}
            onClose={() => close(true)}
          />
        )
      }
    >
      <ModeIcon mode={mode} />
      <span className="pill-label">{name}</span>
    </Popover>
  );
}
