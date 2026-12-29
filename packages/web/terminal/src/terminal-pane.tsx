import {
  ConfirmDialog,
  folderName,
  type I18n,
  Menu,
  type MenuSection,
  type Problem,
  ProblemNote,
  problemKey,
  problemText,
  Tip,
  toast,
  useLater,
  useNarrow,
} from "@apex-hub/web-kit";
import {
  ClipboardPaste,
  Copy,
  Ellipsis,
  Folder,
  Keyboard,
  List,
  Maximize,
  PanelLeft,
  Plus,
  RefreshCw,
  Server,
  SquareTerminal,
  X,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { KeyBar } from "./key-bar";
import { explains, type Seat, type SeatState, type Seats, type TerminalName } from "./seats";

const KEYS_KEY = "apex.terminal.keys.v1";
const LATE_MS = 1000;

const coarse = (): boolean => matchMedia("(pointer: coarse)").matches;

function keysWanted(): boolean {
  try {
    return (localStorage.getItem(KEYS_KEY) ?? (coarse() ? "on" : "off")) === "on";
  } catch {
    return coarse();
  }
}

export function terminalTitle(i18n: I18n, known: TerminalName | undefined, other?: string): string {
  if (known === undefined || known.cwd === "") {
    return other ?? i18n.t("term.title");
  }
  return known.busy && known.name !== null ? known.name : folderName(known.cwd);
}

async function goFull(element: HTMLElement): Promise<void> {
  if (document.fullscreenElement !== null) {
    await document.exitFullscreen();
    return;
  }
  await element.requestFullscreen({ navigationUI: "hide" });
  const keyboard: unknown = Reflect.get(navigator, "keyboard");
  const lock: unknown =
    typeof keyboard === "object" && keyboard !== null ? Reflect.get(keyboard, "lock") : null;
  if (typeof lock === "function") {
    await Reflect.apply(lock, keyboard, []);
  }
}

export interface TerminalPaneProps {
  readonly i18n: I18n;
  readonly seats: Seats;
  readonly id: string;
  readonly active: boolean;
  readonly barred: boolean;
  readonly onNew: (id: string) => void;
  readonly onList: () => void;
  readonly onInstead: (id: string) => void;
  readonly onClose: (id: string) => void;
  readonly onToggleSidebar: () => void;
}

export function TerminalPane(props: TerminalPaneProps) {
  const { i18n, seats, id, active, barred, onNew, onList, onInstead, onClose, onToggleSidebar } = props;
  const { t } = i18n;
  const narrow = useNarrow();
  const seat = useMemo(() => seats.seat(id), [seats, id]);
  const state = useSyncExternalStore(seat.listeners.subscribe, seat.getState);
  const place = useRef<HTMLDivElement>(null);
  const whole = useRef<HTMLElement>(null);
  const [keys, setKeys] = useState(keysWanted);
  const wantsFocus = useRef(active);
  wantsFocus.current = active;
  useLayoutEffect(() => {
    const box = place.current;
    if (box === null) {
      return;
    }
    const leave = seat.mount(box);
    const focus = (): void => {
      if (wantsFocus.current && !coarse() && document.querySelector(".dialog") === null) {
        box.querySelector<HTMLElement>("textarea")?.focus({ preventScroll: true });
      }
    };
    const watcher = new MutationObserver(focus);
    watcher.observe(box, { childList: true });
    return () => {
      watcher.disconnect();
      leave();
    };
  }, [seat]);
  const paste = useCallback(() => {
    void seat.face.paste().then((done) => {
      if (!done) {
        toast.info(t("term.notPasted"), { id: "term:paste" });
      }
      seat.face.focus();
    });
  }, [seat, t]);
  const toggleKeys = useCallback(() => {
    setKeys((on) => {
      try {
        localStorage.setItem(KEYS_KEY, on ? "off" : "on");
      } catch {}
      return !on;
    });
  }, []);
  const full = useCallback(() => {
    if (whole.current !== null) {
      goFull(whole.current).catch(() => undefined);
      seat.face.focus();
    }
  }, [seat]);
  useEffect(() => {
    const box = whole.current;
    const onAsk = (event: Event): void => {
      const wish: unknown = event instanceof CustomEvent ? event.detail : null;
      if (wish === "full") {
        full();
      } else if (wish === "keys") {
        toggleKeys();
      } else if (wish === "copy") {
        seat.face.copyScreen();
      } else if (wish === "paste") {
        paste();
      }
    };
    box?.addEventListener("terminal-wish", onAsk);
    return () => box?.removeEventListener("terminal-wish", onAsk);
  }, [full, toggleKeys, paste, seat]);
  const sections = useMemo<readonly MenuSection[]>(
    () => [
      {
        key: "use",
        items: [
          { key: "new", label: t("term.new"), icon: <Plus className="icon-sm" />, onSelect: () => onNew(id) },
          { key: "list", label: t("term.list"), icon: <List className="icon-sm" />, onSelect: onList },
          {
            key: "copy",
            label: t("term.copyScreen"),
            icon: <Copy className="icon-sm" />,
            onSelect: () => seat.face.copyScreen(),
          },
          {
            key: "paste",
            label: t("term.paste"),
            icon: <ClipboardPaste className="icon-sm" />,
            onSelect: paste,
          },
        ],
      },
      {
        key: "look",
        items: [
          {
            key: "keys",
            label: t("term.keys"),
            icon: <Keyboard className="icon-sm" />,
            checked: keys,
            onSelect: toggleKeys,
          },
          { key: "full", label: t("term.full"), icon: <Maximize className="icon-sm" />, onSelect: full },
        ],
      },
      {
        key: "close",
        items: [
          {
            key: "close",
            label: t("term.close"),
            icon: <X className="icon-sm" />,
            onSelect: () => onClose(id),
          },
        ],
      },
    ],
    [t, id, seat, keys, onNew, onList, onClose, paste, toggleKeys, full],
  );
  return (
    <section className="term" ref={whole} data-terminal={id} aria-label={t("term.screen")}>
      {barred ? null : (
        <header className="topbar">
          <Tip label={t("term.menu")}>
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              aria-label={t("term.menu")}
              onClick={onToggleSidebar}
            >
              <PanelLeft className="icon" />
            </button>
          </Tip>
          <span className="topbar-sep" />
          <div className="topbar-main">
            <h1 className="topbar-title">{terminalTitle(i18n, state)}</h1>
            <p className="topbar-meta">
              <span>
                <Server className="icon-sm" />
                {state.machineName}
              </span>
              <span className="mono">
                <Folder className="icon-sm" />
                <span className="topbar-path">{narrow ? folderName(state.cwd) : state.cwd}</span>
              </span>
            </p>
          </div>
          <div className="topbar-actions">
            <Menu className="btn btn-ghost btn-icon" title={t("term.more")} sections={sections} align="end">
              <Ellipsis className="icon" />
            </Menu>
            <Tip label={t("term.close")}>
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                aria-label={t("term.close")}
                onClick={() => onClose(id)}
              >
                <X className="icon" />
              </button>
            </Tip>
          </div>
        </header>
      )}
      <div className="term-stage">
        <div className="term-place" ref={place} />
        <Note i18n={i18n} seat={seat} state={state} onInstead={() => onInstead(id)} onList={onList} />
      </div>
      {keys ? <KeyBar i18n={i18n} face={seat.face} onPaste={paste} /> : null}
    </section>
  );
}

function Note({
  i18n,
  seat,
  state,
  onInstead,
  onList,
}: {
  readonly i18n: I18n;
  readonly seat: Seat;
  readonly state: SeatState;
  readonly onInstead: () => void;
  readonly onList: () => void;
}) {
  const { t } = i18n;
  const { phase, end, linked, up } = state;
  const away = phase === "open" && (!linked || !up);
  const late = useLater(away, LATE_MS);
  const again = (label: string, onClick: () => void) => (
    <button type="button" className="btn btn-outline btn-xs" onClick={onClick}>
      <RefreshCw className="icon-xs" />
      {label}
    </button>
  );
  if (phase === "failed") {
    const text = problemText(i18n, state.problem);
    const problem: Problem = {
      why: `${t("term.failed")}. ${text.why}`,
      ...(text.next === undefined ? {} : { next: text.next }),
    };
    return (
      <div className="term-over">
        <ProblemNote problem={problem}>
          {again(t("term.retry"), () => seat.begin())}
          {problemKey(state.problem) === "terminals_full" ? (
            <button type="button" className="btn btn-outline btn-xs" onClick={onList}>
              <List className="icon-xs" />
              {t("term.list")}
            </button>
          ) : null}
        </ProblemNote>
      </div>
    );
  }
  if (phase === "ended" && end !== null && explains(end)) {
    const problem: Problem =
      end.how === "gone"
        ? { why: t("term.gone"), next: t(state.kept ? "term.gone.why" : "term.gone.loose") }
        : { why: t("term.quick"), next: t("term.quick.code", { code: end.code ?? "?" }) };
    return (
      <div className="term-over">
        <ProblemNote problem={problem} tone="warn">
          {again(t("term.again"), onInstead)}
        </ProblemNote>
      </div>
    );
  }
  return late ? (
    <p className="term-note" role="status">
      {t(linked ? "term.away" : "term.unlinked")}
    </p>
  ) : null;
}

export function askTerminal(id: string, wish: "full" | "keys" | "copy" | "paste"): void {
  document
    .querySelector(`[data-terminal="${CSS.escape(id)}"]`)
    ?.dispatchEvent(new CustomEvent("terminal-wish", { detail: wish }));
}

export function CloseTerminal({
  i18n,
  name,
  onClose,
  onKeep,
}: {
  readonly i18n: I18n;
  readonly name: string;
  readonly onClose: () => void;
  readonly onKeep: () => void;
}) {
  const { t } = i18n;
  return (
    <ConfirmDialog
      title={t("term.close.title", { name: name === "" ? t("term.close.shell") : name })}
      body={t("term.close.body")}
      confirmLabel={t("term.close.yes")}
      cancelLabel={t("term.close.no")}
      danger
      onConfirm={onClose}
      onCancel={onKeep}
    />
  );
}

export { SquareTerminal as TerminalIcon };
