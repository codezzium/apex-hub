import type { McpList, McpServer, McpSignIn, McpState } from "@apex-hub/protocol";
import {
  Dialog,
  type I18n,
  type Problem,
  ProblemNote,
  problemText,
  Switch,
  useLater,
  WaitIcon,
} from "@apex-hub/web-kit";
import {
  CircleCheck,
  CircleDashed,
  CircleOff,
  CircleX,
  ExternalLink,
  KeyRound,
  LoaderCircle,
  LogIn,
  type LucideIcon,
  RefreshCw,
} from "lucide-react";
import { type FormEvent, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";

export interface McpPort {
  list(): Promise<McpList>;
  reconnect(server: string): Promise<McpList>;
  toggle(server: string, on: boolean): Promise<McpList>;
  signIn(server: string): Promise<McpSignIn>;
  signInDone(server: string, address: string): Promise<McpList>;
}

type Change = "reconnect" | "on" | "off" | "finish";

const REACHED: Readonly<Record<Change, (state: McpState) => boolean>> = {
  reconnect: (state) => state !== "failed",
  on: (state) => state !== "disabled",
  off: (state) => state === "disabled",
  finish: (state) => state !== "needs-auth",
};

const ICONS: Readonly<Record<McpState, LucideIcon>> = {
  connected: CircleCheck,
  failed: CircleX,
  "needs-auth": KeyRound,
  pending: CircleDashed,
  disabled: CircleOff,
};

const REFUSED = "claude_said_no";
const LOOK_MS = 500;
const LOOK_MOST_MS = 10_000;

function webAddress(text: string): URL | null {
  const url = URL.canParse(text) ? new URL(text) : null;
  return url?.protocol === "https:" || url?.protocol === "http:" ? url : null;
}

function inPlace(shown: readonly McpServer[], next: readonly McpServer[]): readonly McpServer[] {
  const places = new Map(shown.map(({ name }, index) => [name, index]));
  const placeOf = ({ name }: McpServer): number => places.get(name) ?? shown.length;
  return next.toSorted((a, b) => placeOf(a) - placeOf(b));
}

function McpRow({
  i18n,
  port,
  server: { name, state, tools, error },
  onList,
}: {
  readonly i18n: I18n;
  readonly port: McpPort;
  readonly server: McpServer;
  readonly onList: (list: McpList) => void;
}) {
  const ids = useId();
  const row = useRef<HTMLLIElement>(null);
  const link = useRef<HTMLAnchorElement>(null);
  const inside = useRef(false);
  const [busy, setBusy] = useState<Change | "signIn" | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [page, setPage] = useState<{ readonly url: URL; readonly paste: boolean } | null>(null);
  const [address, setAddress] = useState("");
  const [last, setLast] = useState(state);
  if (state !== last) {
    setLast(state);
    setProblem(null);
    setPage(null);
  }
  const held = busy !== null;
  const connecting = useLater(busy === "reconnect" || busy === "on" || busy === "finish");

  useLayoutEffect(() => {
    if (page !== null && inside.current) {
      link.current?.focus();
    }
  }, [page]);
  useLayoutEffect(() => {
    if (inside.current && row.current?.contains(document.activeElement) === false) {
      row.current.focus();
    }
  });

  const change = async (kind: Change, job: () => Promise<McpList>): Promise<void> => {
    setBusy(kind);
    setProblem(null);
    let answer: McpList | null = null;
    let why: Problem = { why: i18n.t("chat.mcp.unchanged") };
    try {
      answer = await job();
    } catch (refusal) {
      why = problemText(i18n, refusal);
      answer = why.key === REFUSED ? await port.list().catch(() => null) : null;
    }
    const now = answer?.servers.find((entry) => entry.name === name)?.state;
    const done = answer !== null && (now === undefined || REACHED[kind](now));
    setBusy(null);
    setProblem(done ? null : why);
    if (answer !== null) {
      if (kind === "finish") {
        setPage(null);
      }
      onList(answer);
    }
  };

  const openPage = async (): Promise<void> => {
    setBusy("signIn");
    setProblem(null);
    try {
      const { url: address, paste } = await port.signIn(name);
      const url = webAddress(address);
      setAddress("");
      setPage(url === null ? null : { url, paste });
      setProblem(url === null ? { why: i18n.t("chat.mcp.noAddress") } : null);
    } catch (refusal) {
      setProblem(problemText(i18n, refusal));
    }
    setBusy(null);
  };

  const step =
    page !== null ? "cancel" : state === "failed" ? "reconnect" : state === "needs-auth" ? "signIn" : null;
  const press = (): void => {
    if (held) {
      return;
    }
    if (step === "cancel") {
      setPage(null);
      setProblem(null);
    } else if (step === "reconnect") {
      void change("reconnect", () => port.reconnect(name));
    } else {
      void openPage();
    }
  };
  const finish = (event: FormEvent): void => {
    event.preventDefault();
    if (!held && address.trim() !== "") {
      void change("finish", () => port.signInDone(name, address.trim()));
    }
  };

  const shown = connecting ? "pending" : state;
  const StateIcon = ICONS[shown];
  return (
    <li
      ref={row}
      className="mcp-row"
      tabIndex={-1}
      aria-labelledby={`${ids}-name`}
      aria-busy={held || undefined}
      onFocus={() => {
        inside.current = true;
      }}
      onBlur={() => {
        inside.current = false;
      }}
    >
      <div className="mcp-what">
        <strong className="mcp-name" id={`${ids}-name`}>
          {name}
        </strong>
        <p className="mcp-state" data-state={shown} role="status">
          <StateIcon className="icon-xs" />
          {i18n.t(`chat.mcp.state.${shown}`)}
          {tools === null || shown !== "connected" ? null : (
            <span className="mcp-tools">
              {" · "}
              {i18n.t(tools === 1 ? "chat.mcp.tools.one" : "chat.mcp.tools.other", { n: tools })}
            </span>
          )}
        </p>
      </div>
      <div className="mcp-acts">
        {step === null ? null : (
          <button
            type="button"
            className={step === "cancel" ? "btn btn-ghost btn-xs" : "btn btn-outline btn-xs"}
            aria-disabled={held || undefined}
            aria-describedby={`${ids}-name`}
            onClick={press}
          >
            {step === "cancel" ? null : (
              <WaitIcon busy={busy === step} icon={step === "reconnect" ? RefreshCw : LogIn} small />
            )}
            {i18n.t(`chat.mcp.${step}`)}
          </button>
        )}
        <Switch
          size="sm"
          checked={busy === "on" || (busy !== "off" && state !== "disabled")}
          readOnly={held}
          aria-labelledby={`${ids}-name`}
          onChange={(on) => void change(on ? "on" : "off", () => port.toggle(name, on))}
        />
      </div>
      {error === null ? null : <p className="mcp-error">{error}</p>}
      {page === null ? null : (
        <form className="mcp-signin" onSubmit={finish}>
          <div className="mcp-page">
            <a
              ref={link}
              className="btn btn-outline btn-xs"
              href={page.url.href}
              target="_blank"
              rel="noopener noreferrer"
              aria-describedby={`${ids}-host`}
            >
              <ExternalLink className="icon-xs" />
              {i18n.t("chat.mcp.open")}
            </a>
            <span className="mcp-host" id={`${ids}-host`}>
              {page.url.host}
            </span>
          </div>
          <p id={`${ids}-how`}>{i18n.t(page.paste ? "chat.mcp.how" : "chat.mcp.elsewhere")}</p>
          {page.paste ? (
            <div className="mcp-paste">
              <input
                className="input input-sm mono"
                aria-label={i18n.t("chat.mcp.address")}
                aria-describedby={`${ids}-how`}
                value={address}
                readOnly={held}
                inputMode="url"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                placeholder="http://localhost:…"
                onChange={(event) => setAddress(event.target.value)}
              />
              <button
                type="submit"
                className="btn btn-primary"
                aria-disabled={held || undefined}
                disabled={address.trim() === ""}
              >
                <WaitIcon busy={busy === "finish"} icon={LogIn} />
                {i18n.t("chat.mcp.finish")}
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="btn btn-primary mcp-after"
              aria-disabled={held || undefined}
              onClick={() => void change("finish", () => port.reconnect(name))}
            >
              <WaitIcon busy={busy === "finish"} icon={RefreshCw} />
              {i18n.t("chat.mcp.reconnect")}
            </button>
          )}
        </form>
      )}
      <ProblemNote problem={problem} trying={held} />
    </li>
  );
}

export function McpDialog({
  i18n,
  port,
  onClose,
}: {
  readonly i18n: I18n;
  readonly port: McpPort;
  readonly onClose: () => void;
}) {
  const [servers, setServers] = useState<readonly McpServer[] | null>(null);
  const [unread, setUnread] = useState<Problem | null>(null);
  const [again, setAgain] = useState(false);
  const asking = servers === null && unread === null;
  const slow = useLater(asking);
  const show = useCallback(
    (list: McpList): void => setServers((shown) => inPlace(shown ?? [], list.servers)),
    [],
  );
  const load = useCallback((): void => {
    port.list().then(
      (list) => {
        setAgain(false);
        setUnread(null);
        show(list);
      },
      (error: unknown) => {
        setAgain(false);
        setUnread(problemText(i18n, error));
      },
    );
  }, [i18n, port, show]);

  useEffect(load, [load]);

  const waiting = servers?.some(({ state }) => state === "pending") === true;
  useEffect(() => {
    if (!waiting) {
      return;
    }
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const lookIn = (ms: number): void => {
      timer = setTimeout(() => {
        port
          .list()
          .then((list) => (live ? show(list) : undefined))
          .catch(() => undefined)
          .then(() => (live ? lookIn(Math.min(LOOK_MOST_MS, ms * 2)) : undefined));
      }, ms);
    };
    lookIn(LOOK_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [waiting, port, show]);

  if (asking && !slow) {
    return null;
  }
  return (
    <Dialog
      title={i18n.t("chat.mcp.title")}
      closeLabel={i18n.t("chat.mcp.close")}
      onClose={onClose}
      className="mcp"
    >
      {slow ? (
        <p className="mcp-wait" role="status">
          <LoaderCircle className="icon-xs spin" />
          {i18n.t("chat.mcp.loading")}
        </p>
      ) : unread !== null ? (
        <ProblemNote problem={unread} trying={again}>
          <button
            type="button"
            className="btn btn-outline btn-xs"
            aria-disabled={again || undefined}
            onClick={() => {
              if (!again) {
                setAgain(true);
                load();
              }
            }}
          >
            <WaitIcon busy={again} icon={RefreshCw} small />
            {i18n.t("chat.mcp.again")}
          </button>
        </ProblemNote>
      ) : servers === null || servers.length === 0 ? (
        <p>{i18n.t("chat.mcp.none")}</p>
      ) : (
        <ul className="mcp-list">
          {servers.map((server) => (
            <McpRow key={server.name} i18n={i18n} port={port} server={server} onList={show} />
          ))}
        </ul>
      )}
    </Dialog>
  );
}
