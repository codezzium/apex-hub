import {
  ConfirmDialog,
  Dialog,
  type I18n,
  isLocale,
  type Problem,
  ProblemNote,
  problemText,
  reasonOf,
  reasonText,
  useLater,
  WaitIcon,
} from "@apex-hub/web-kit";
import { KeyRound } from "lucide-react";
import {
  type FormEvent,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { AuthApi } from "./auth-api";
import { AuthCard } from "./auth-card";
import type { DoorApi, LinkInfo } from "./door-api";

export { AUTH_STRINGS } from "./auth-strings";
export { doorApi } from "./door-api";

const LOOPBACK = /^(localhost|([a-z0-9-]+\.)+localhost|127(\.\d{1,3}){3}|\[::1\])$/;
const USERNAME = /^[a-z][a-z0-9._-]{1,31}$/;

export function isPlainHttp({ protocol, hostname }: Pick<Location, "protocol" | "hostname">): boolean {
  return protocol === "http:" && !LOOPBACK.test(hostname);
}

function PlainHttpNote({ i18n }: { readonly i18n: I18n }) {
  const address = `http://127.0.0.1${location.port === "" ? "" : `:${location.port}`}`;
  return (
    <ProblemNote
      problem={{ why: i18n.t("auth.plainHttp"), next: i18n.t("auth.plainHttp.next", { address }) }}
    />
  );
}

interface Told {
  readonly error: unknown;
  readonly problem: Problem | null;
  readonly until: number | null;
}

interface Refusal {
  readonly problem: Problem | null;
  readonly blocked: boolean;
  readonly free: boolean;
  readonly button: RefObject<HTMLButtonElement | null>;
  tell(error: unknown): void;
  say(problem: Problem): void;
  clear(): void;
}

const TICK_MS = 250;

function secondsOf(error: unknown): number | null {
  const detail: unknown = typeof error === "object" && error !== null ? Reflect.get(error, "detail") : null;
  const seconds = reasonOf(detail)?.params?.seconds;
  return typeof seconds === "number" ? seconds : null;
}

function useRefusal(i18n: I18n): Refusal {
  const [told, setTold] = useState<Told | null>(null);
  const [left, setLeft] = useState(0);
  const button = useRef<HTMLButtonElement>(null);
  const until = told?.until ?? null;
  useEffect(() => {
    if (until === null) {
      return undefined;
    }
    const timer = setInterval(() => setLeft(Math.max(0, Math.ceil((until - Date.now()) / 1000))), TICK_MS);
    return () => clearInterval(timer);
  }, [until]);
  useEffect(() => {
    if (told !== null) {
      button.current?.scrollIntoView({ block: "nearest" });
    }
  }, [told]);
  const tell = useCallback((error: unknown): void => {
    const seconds = secondsOf(error);
    setLeft(seconds ?? 0);
    setTold({ error, problem: null, until: seconds === null ? null : Date.now() + seconds * 1000 });
  }, []);
  const say = useCallback((problem: Problem): void => setTold({ error: null, problem, until: null }), []);
  const clear = useCallback((): void => setTold(null), []);
  const blocked = until !== null && left > 0;
  const problem = useMemo((): Problem | null => {
    if (told === null || (told.until !== null && left <= 0)) {
      return null;
    }
    if (told.problem !== null) {
      return told.problem;
    }
    const detail: unknown =
      typeof told.error === "object" && told.error !== null ? Reflect.get(told.error, "detail") : null;
    const reason = told.until === null ? null : reasonOf(detail);
    return reason === null
      ? problemText(i18n, told.error)
      : reasonText(i18n, { ...reason, params: { ...reason.params, seconds: left } });
  }, [i18n, told, left]);
  return { problem, blocked, free: until !== null && left <= 0, button, tell, say, clear };
}

function RefusalNote({
  i18n,
  refusal,
  busy,
}: {
  readonly i18n: I18n;
  readonly refusal: Refusal;
  readonly busy: boolean;
}) {
  return refusal.free && !busy ? (
    <p className="auth-note" role="status">
      {i18n.t("auth.tryNow")}
    </p>
  ) : (
    <ProblemNote problem={refusal.problem} trying={busy} />
  );
}

function PasswordField({
  label,
  value,
  onChange,
  autoComplete,
  hint,
  bad = false,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly autoComplete: string;
  readonly hint?: string;
  readonly bad?: boolean;
}) {
  return (
    <label className="field">
      <span>{label}</span>
      <input
        className="input"
        type="password"
        value={value}
        autoComplete={autoComplete}
        onChange={(event) => onChange(event.target.value)}
      />
      {hint === undefined ? null : <small data-tone={bad ? "bad" : undefined}>{hint}</small>}
    </label>
  );
}

export function SignInPage({
  i18n,
  api,
  onDone,
  signedOut = false,
  plainHttp = false,
}: {
  readonly i18n: I18n;
  readonly api: DoorApi;
  readonly onDone: () => void;
  readonly signedOut?: boolean;
  readonly plainHttp?: boolean;
}) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const refusal = useRefusal(i18n);
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    setBusy(true);
    refusal.clear();
    api.login(username.trim(), password).then(onDone, (error: unknown) => {
      setBusy(false);
      refusal.tell(error);
    });
  };
  return (
    <AuthCard
      title={i18n.t("auth.signIn.title")}
      lead={i18n.t(signedOut ? "auth.signedOut" : "auth.signIn.lead")}
    >
      <form className="auth-form" onSubmit={submit}>
        {plainHttp ? <PlainHttpNote i18n={i18n} /> : null}
        <label className="field">
          <span>{i18n.t("auth.username")}</span>
          <input
            className="input"
            value={username}
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            onChange={(event) => setUsername(event.target.value.toLowerCase())}
          />
        </label>
        <PasswordField
          label={i18n.t("auth.password")}
          value={password}
          autoComplete="current-password"
          onChange={setPassword}
        />
        <RefusalNote i18n={i18n} refusal={refusal} busy={busy} />
        <button
          ref={refusal.button}
          type="submit"
          className="btn btn-primary"
          disabled={busy || refusal.blocked || plainHttp || username.trim() === "" || password === ""}
        >
          <WaitIcon busy={busy} icon={KeyRound} />
          {i18n.t("auth.signIn.submit")}
        </button>
      </form>
    </AuthCard>
  );
}

export function FirstRunPage({
  i18n,
  api,
  onDone,
  plainHttp = false,
}: {
  readonly i18n: I18n;
  readonly api: DoorApi;
  readonly onDone: () => void;
  readonly plainHttp?: boolean;
}) {
  const [code, setCode] = useState("");
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [tried, setTried] = useState({ username: "", password: "" });
  const refusal = useRefusal(i18n);
  const { problem } = refusal;
  const badName =
    (username.trim().length > 1 && !USERNAME.test(username.trim())) ||
    (problem?.key === "bad_username" && username === tried.username);
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (password !== again) {
      refusal.say({ why: i18n.t("auth.mismatch") });
      return;
    }
    setBusy(true);
    setTried({ username, password });
    refusal.clear();
    api.firstRun({ code, username, displayName, password }).then(onDone, (error: unknown) => {
      setBusy(false);
      refusal.tell(error);
    });
  };
  return (
    <AuthCard title={i18n.t("auth.firstRun.title")} lead={i18n.t("auth.firstRun.lead")}>
      <form className="auth-form" onSubmit={submit}>
        {plainHttp ? <PlainHttpNote i18n={i18n} /> : null}
        <label className="field">
          <span>{i18n.t("auth.firstRun.code")}</span>
          <input
            className="input mono"
            value={code}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            onChange={(event) => setCode(event.target.value)}
          />
          <small>{i18n.t("auth.firstRun.codeHint")}</small>
        </label>
        <label className="field">
          <span>{i18n.t("auth.username")}</span>
          <input
            className="input"
            value={username}
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={32}
            onChange={(event) => setUsername(event.target.value.toLowerCase())}
          />
          <small data-tone={badName ? "bad" : undefined}>{i18n.t("auth.usernameHint")}</small>
        </label>
        <label className="field">
          <span>{i18n.t("auth.displayName")}</span>
          <input
            className="input"
            value={displayName}
            autoComplete="name"
            maxLength={80}
            onChange={(event) => setDisplayName(event.target.value)}
          />
        </label>
        <PasswordField
          label={i18n.t("auth.newPassword")}
          value={password}
          autoComplete="new-password"
          hint={i18n.t("auth.passwordHint")}
          bad={problem?.key === "password_short" && password === tried.password}
          onChange={setPassword}
        />
        <PasswordField
          label={i18n.t("auth.again")}
          value={again}
          autoComplete="new-password"
          onChange={setAgain}
        />
        {problem?.key === "already_set_up" ? (
          <ProblemNote problem={problem}>
            <button type="button" className="btn btn-outline btn-xs" onClick={onDone}>
              {i18n.t("auth.toSignIn")}
            </button>
          </ProblemNote>
        ) : (
          <RefusalNote i18n={i18n} refusal={refusal} busy={busy} />
        )}
        <button
          ref={refusal.button}
          type="submit"
          className="btn btn-primary"
          disabled={
            busy ||
            refusal.blocked ||
            plainHttp ||
            code.trim() === "" ||
            username.trim() === "" ||
            password === "" ||
            again === ""
          }
        >
          <WaitIcon busy={busy} icon={KeyRound} />
          {i18n.t("auth.firstRun.submit")}
        </button>
      </form>
    </AuthCard>
  );
}

export function SetupPage({
  i18n: boot,
  api,
  token,
  onDone,
  plainHttp = false,
}: {
  readonly i18n: I18n;
  readonly api: DoorApi;
  readonly token: string;
  readonly onDone: () => void;
  readonly plainHttp?: boolean;
}) {
  const [info, setInfo] = useState<LinkInfo | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const language = info?.language;
  const i18n = useMemo(
    () => (language !== undefined && isLocale(language) ? boot.as(language) : boot),
    [boot, language],
  );
  const checking = useLater(info === null && problem === null);
  useEffect(() => {
    api.linkInfo(token).then(setInfo, (error: unknown) => setProblem(problemText(boot, error)));
  }, [api, token, boot]);
  useLayoutEffect(() => {
    if (info !== null) {
      document.documentElement.lang = i18n.locale;
    }
  }, [info, i18n]);
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (password !== again) {
      setProblem({ why: i18n.t("auth.mismatch") });
      return;
    }
    setBusy(true);
    setProblem(null);
    api.redeemLink(token, password).then(onDone, (error: unknown) => {
      setBusy(false);
      setProblem(problemText(i18n, error));
    });
  };
  if (info === null || (checking && problem === null)) {
    if (problem === null && !checking) {
      return <main className="auth-page" aria-busy="true" />;
    }
    return (
      <AuthCard title={boot.t("auth.setup.title")}>
        {problem === null ? (
          <p className="auth-note" role="status">
            {boot.t("auth.setup.checking")}
          </p>
        ) : (
          <div className="auth-form">
            <ProblemNote problem={problem} />
            <button type="button" className="btn btn-primary" onClick={onDone}>
              {boot.t("auth.toSignIn")}
            </button>
          </div>
        )}
      </AuthCard>
    );
  }
  return (
    <AuthCard
      title={i18n.t(info.purpose === "reset" ? "auth.setup.resetTitle" : "auth.setup.title")}
      lead={i18n.t("auth.setup.lead", { name: info.displayName, username: info.username })}
    >
      <form className="auth-form" onSubmit={submit}>
        {plainHttp ? <PlainHttpNote i18n={i18n} /> : null}
        <PasswordField
          label={i18n.t("auth.newPassword")}
          value={password}
          autoComplete="new-password"
          hint={i18n.t("auth.passwordHint")}
          onChange={setPassword}
        />
        <PasswordField
          label={i18n.t("auth.again")}
          value={again}
          autoComplete="new-password"
          onChange={setAgain}
        />
        <ProblemNote problem={problem} trying={busy} />
        <button
          type="submit"
          className="btn btn-primary"
          disabled={busy || plainHttp || password === "" || again === ""}
        >
          <WaitIcon busy={busy} icon={KeyRound} />
          {i18n.t("auth.setup.submit")}
        </button>
      </form>
    </AuthCard>
  );
}

export function PasswordDialog({
  i18n,
  api,
  onClose,
}: {
  readonly i18n: I18n;
  readonly api: AuthApi;
  readonly onClose: () => void;
}) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [problem, setProblem] = useState<Problem | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    setBusy(true);
    setProblem(null);
    api.changePassword(current, next).then(
      () => setDone(true),
      (error: unknown) => {
        setBusy(false);
        setProblem(problemText(i18n, error));
      },
    );
  };
  if (done) {
    return (
      <ConfirmDialog
        title={i18n.t("auth.changed.title")}
        body={i18n.t("auth.changed.body")}
        confirmLabel={i18n.t("auth.ok")}
        cancelLabel={i18n.t("auth.close")}
        onConfirm={onClose}
        onCancel={onClose}
      />
    );
  }
  return (
    <Dialog title={i18n.t("auth.change.title")} closeLabel={i18n.t("auth.close")} onClose={onClose}>
      <form className="auth-form" onSubmit={submit}>
        <PasswordField
          label={i18n.t("auth.currentPassword")}
          value={current}
          autoComplete="current-password"
          onChange={setCurrent}
        />
        <PasswordField
          label={i18n.t("auth.newPassword")}
          value={next}
          autoComplete="new-password"
          hint={i18n.t("auth.passwordHint")}
          onChange={setNext}
        />
        <ProblemNote problem={problem} trying={busy} />
        <div className="dialog-acts">
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            {i18n.t("auth.close")}
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy || current === "" || next === ""}>
            {i18n.t("auth.change.submit")}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
