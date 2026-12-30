import type { ErrorDetail, ProbeResult, SpaceDetail, SpaceGrant, SpaceMachine } from "@apex-hub/protocol";
import {
  AnswerSlot,
  Dialog,
  type I18n,
  type Problem,
  ProblemNote,
  problemKey,
  problemText,
  reasonText,
  useArrival,
  WaitIcon,
  waitSignOver,
} from "@apex-hub/web-kit";
import { KeyRound, Plus, RefreshCw, ShieldAlert } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { type AddressField, type AddressTrouble, checkAddress, isLoopback, nameFor } from "./address";
import { CopyBox } from "./parts";
import type { SpacesPort } from "./port";

const INSTALL_CLAUDE = "curl -fsSL https://claude.ai/install.sh | bash";

export const KEY_REFUSED: ReadonlySet<string | undefined> = new Set([
  "probe_key_refused",
  "probe_jump_key_refused",
  "probe_behind_jump_key_refused",
]);

export function claudeCommand(problem: ErrorDetail | undefined): string | undefined {
  return problem?.problem === "claude_missing" ? INSTALL_CLAUDE : undefined;
}

export function keyCommand(publicKey: string): string {
  const line = publicKey.trim().replaceAll("'", "'\\''");
  return `mkdir -p ~/.ssh && echo '${line}' >> ~/.ssh/authorized_keys && chmod 700 ~/.ssh && chmod 600 ~/.ssh/authorized_keys`;
}

export function showKeyCommand(type: string): string {
  const name = type.includes("ecdsa") ? "ecdsa" : type.includes("rsa") ? "rsa" : "ed25519";
  return `ssh-keygen -lf /etc/ssh/ssh_host_${name}_key.pub`;
}

export function probeProblem(i18n: I18n, result: Exclude<ProbeResult, { readonly state: "ok" }>): Problem {
  if ("presented" in result) {
    const { type, fingerprint } = result.presented;
    return result.state === "host_key"
      ? { why: i18n.t("spaces.check.hostKey", { type, fingerprint }), key: "host_key" }
      : {
          why: i18n.t("spaces.check.changed", { host: result.hopName }),
          next: i18n.t("spaces.check.changed.next", { fingerprint }),
          key: "host_key_changed",
        };
  }
  if (result.reason !== undefined) {
    return reasonText(i18n, result.reason, "machine_offline");
  }
  return result.state === "auth_failed"
    ? { why: i18n.t("spaces.check.auth"), next: i18n.t("spaces.check.auth.next") }
    : { why: i18n.t("spaces.check.unreachable"), next: i18n.t("spaces.check.unreachable.next") };
}

const HINT_GAP_PX = 12;

function BadHint({ text }: { readonly text: string }) {
  const line = useRef<HTMLElement>(null);
  useEffect(() => {
    const hint = line.current;
    if (hint === null || text === "") {
      return;
    }
    const foot = hint.closest("form")?.querySelector<HTMLElement>(".sp-foot");
    hint.style.scrollMarginBlockEnd = `${(foot?.offsetHeight ?? 0) + HINT_GAP_PX}px`;
    hint.scrollIntoView({ block: "nearest" });
  }, [text]);
  return (
    <small ref={line} data-tone="bad">
      {text}
    </small>
  );
}

export const troubleText = (i18n: I18n, { key, name }: AddressTrouble): string =>
  i18n.t(`spaces.add.bad.${key}`, { name });

export function FieldHint({
  i18n,
  field,
  trouble,
  hint,
}: {
  readonly i18n: I18n;
  readonly field: AddressField;
  readonly trouble: AddressTrouble | null;
  readonly hint?: string;
}) {
  if (trouble?.field === field) {
    return <BadHint text={troubleText(i18n, trouble)} />;
  }
  return hint === undefined ? null : <small>{hint}</small>;
}

interface Asking {
  readonly user: string;
  readonly result: KeyAsked;
}

export type KeyAsked = Extract<ProbeResult, { readonly hopName: string }>;

export function TrustStep({
  i18n,
  result,
  busy,
  problem,
  onCancel,
  onTrust,
  words = {
    title: i18n.t(result.jump === true ? "spaces.add.trustJump" : "spaces.add.trust", {
      host: result.hopName,
    }),
    why: i18n.t("spaces.add.trustWhy"),
    yes: i18n.t("spaces.add.trustYes"),
  },
}: {
  readonly i18n: I18n;
  readonly result: KeyAsked;
  readonly busy: boolean;
  readonly problem: Problem | null;
  readonly onCancel: () => void;
  readonly onTrust: () => void;
  readonly words?: { readonly title: string; readonly why: string; readonly yes: string };
}) {
  const { type, fingerprint } = result.presented;
  return (
    <div className="sp-add">
      <div className="sp-trust" role="status">
        <ShieldAlert className="icon" />
        <div className="sp-trust-text">
          <strong>{words.title}</strong>
          <p>{words.why}</p>
          <code>
            {type} {fingerprint}
          </code>
          <p>{i18n.t("spaces.add.trustHow")}</p>
        </div>
      </div>
      <CopyBox i18n={i18n} text={showKeyCommand(type)} />
      <div className="sp-foot">
        <AnswerSlot busy={busy} problem={problem} waiting={i18n.t("spaces.add.waiting")} />
        <div className="dialog-acts">
          <button type="button" className="btn btn-ghost" onClick={onCancel}>
            {i18n.t("spaces.cancel")}
          </button>
          <button type="button" className="btn btn-primary" data-arrive disabled={busy} onClick={onTrust}>
            <WaitIcon busy={busy} icon={KeyRound} />
            {words.yes}
          </button>
        </div>
      </div>
    </div>
  );
}

export interface AddMachineDialogProps {
  readonly i18n: I18n;
  readonly port: SpacesPort;
  readonly detail: SpaceDetail;
  readonly meId: string;
  readonly onChanged: () => void;
  readonly onClose: () => void;
  readonly onHalf?: (half: { readonly id: string; readonly done: boolean } | null) => void;
}

export function AddMachineDialog({
  i18n,
  port,
  detail,
  meId,
  onChanged,
  onClose,
  onHalf,
}: AddMachineDialogProps) {
  const personal = detail.space.kind === "personal";
  const [address, setAddress] = useState("");
  const [jump, setJump] = useState("");
  const [name, setName] = useState("");
  const [portText, setPortText] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [asking, setAsking] = useState<Asking | null>(null);
  const [added, setAdded] = useState<SpaceGrant | null>(null);
  const half = useRef<SpaceMachine | null>(null);
  const closed = useRef(false);
  const started = useRef(0);
  const box = useArrival<HTMLDivElement>(
    added !== null ? "added" : asking !== null ? "asking" : "form",
    !busy,
  );
  const { address: parsed, trouble } = checkAddress(address, jump, portText);
  const host = parsed?.host ?? "";

  const drop = async (): Promise<void> => {
    const machine = half.current;
    if (machine === null) {
      return;
    }
    try {
      await port.removeMachine(machine.id);
    } catch (error) {
      if (problemKey(error) !== "machine_gone") {
        throw error;
      }
    }
    half.current = null;
    onChanged();
  };

  const settle = async (machine: SpaceMachine, user: string, result: ProbeResult): Promise<void> => {
    if ("presented" in result) {
      await waitSignOver(started.current);
      setAsking({ user, result });
      return;
    }
    if (result.state !== "ok") {
      setAsking(null);
      setProblem(
        result.state === "unreachable" && parsed?.jumps.length === 0 && isLoopback(host)
          ? {
              why: i18n.t("spaces.check.loopback", { host }),
              next: i18n.t("spaces.check.loopback.next", { host }),
            }
          : probeProblem(i18n, result),
      );
      await drop().catch(() => undefined);
      return;
    }
    const made = personal ? await port.addGrant({ machineId: machine.id, userId: meId, osUser: user }) : null;
    await waitSignOver(started.current);
    half.current = null;
    onHalf?.(made?.grant.checkedAt === null ? null : { id: machine.id, done: true });
    onChanged();
    if (closed.current) {
      return;
    }
    if (made?.grant.problem === undefined) {
      onClose();
    } else {
      setAsking(null);
      setAdded(made.grant);
    }
  };

  const run = (job: () => Promise<void>): void => {
    started.current = performance.now();
    setBusy(true);
    setProblem(null);
    job().then(
      () => setBusy(false),
      (error: unknown) => {
        setBusy(false);
        setAsking(null);
        setProblem(problemText(i18n, error));
        drop().catch(() => undefined);
      },
    );
  };

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (parsed === null || busy) {
      return;
    }
    run(async () => {
      await drop();
      const machine = await port.addMachine(detail.space.id, {
        name: name.trim() === "" ? nameFor(parsed.host) : name.trim(),
        hostName: parsed.host,
        ...(parsed.port === undefined ? {} : { port: parsed.port }),
        ...(parsed.jumps.length === 0 ? {} : { proxyJump: parsed.jumps }),
      });
      half.current = machine;
      if (closed.current) {
        await drop();
        return;
      }
      onHalf?.({ id: machine.id, done: false });
      await settle(machine, parsed.user, await port.checkMachine(machine.id, parsed.user));
    });
  };

  const trust = (): void => {
    const machine = half.current;
    if (asking === null || machine === null) {
      return;
    }
    const { user, result } = asking;
    run(async () =>
      settle(machine, user, await port.pinHostKey(machine.id, user, result.presented.fingerprint)),
    );
  };

  const testAgain = (): void => {
    if (added === null) {
      return;
    }
    setBusy(true);
    setProblem(null);
    port.checkGrant(added.id).then(
      (grant) => {
        setBusy(false);
        onChanged();
        if (grant.problem === undefined) {
          onClose();
        } else {
          setAdded(grant);
        }
      },
      (error: unknown) => {
        setBusy(false);
        setProblem(problemText(i18n, error));
      },
    );
  };

  const close = (): void => {
    closed.current = true;
    drop().catch(() => undefined);
    onClose();
  };

  const optional = <em className="sp-opt">{i18n.t("spaces.add.optional")}</em>;
  const command = claudeCommand(added?.problem);

  if (added !== null) {
    return (
      <Dialog
        title={i18n.t("spaces.add.addedTitle")}
        closeLabel={i18n.t("spaces.close")}
        onClose={onClose}
        className="sp-dialog"
      >
        <div className="sp-add" ref={box}>
          <ProblemNote
            tone="warn"
            problem={added.problem === undefined ? null : reasonText(i18n, added.problem)}
          >
            {command === undefined ? null : <CopyBox i18n={i18n} text={command} />}
          </ProblemNote>
          <AnswerSlot busy={busy} problem={problem} waiting={i18n.t("spaces.add.waiting")} />
          <div className="dialog-acts">
            <button type="button" className="btn btn-ghost" onClick={onClose}>
              {i18n.t("spaces.add.later")}
            </button>
            <button type="button" className="btn btn-primary" data-arrive disabled={busy} onClick={testAgain}>
              <WaitIcon busy={busy} icon={RefreshCw} />
              {i18n.t("spaces.add.testAgain")}
            </button>
          </div>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog
      title={i18n.t("spaces.add.title")}
      closeLabel={i18n.t("spaces.close")}
      onClose={close}
      className="sp-dialog"
    >
      <div ref={box}>
        {asking === null ? (
          <form className="sp-add" onSubmit={submit}>
            <p className="muted">{i18n.t("spaces.add.lead")}</p>
            {detail.publicKey === null ? null : (
              <div className="sp-step">
                <span>{i18n.t("spaces.add.keyStep")}</span>
                <CopyBox i18n={i18n} text={keyCommand(detail.publicKey)} />
              </div>
            )}
            <label className="field">
              <span>{i18n.t("spaces.add.address")}</span>
              <input
                className="input mono"
                value={address}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                placeholder="dev@192.168.1.20"
                onChange={(event) => setAddress(event.target.value)}
              />
              <FieldHint
                i18n={i18n}
                field="address"
                trouble={trouble}
                hint={i18n.t("spaces.add.addressHint")}
              />
            </label>
            <label className="field">
              <span>
                {i18n.t("spaces.add.jump")} {optional}
              </span>
              <input
                className="input mono"
                value={jump}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                placeholder="user@jump.example.com"
                onChange={(event) => setJump(event.target.value)}
              />
              <FieldHint i18n={i18n} field="jump" trouble={trouble} hint={i18n.t("spaces.add.jumpHint")} />
            </label>
            <div className="sp-row2">
              <label className="field">
                <span>
                  {i18n.t("spaces.add.name")} {optional}
                </span>
                <input
                  className="input"
                  value={name}
                  maxLength={64}
                  autoComplete="off"
                  placeholder={i18n.t("spaces.add.namePlaceholder")}
                  onChange={(event) => setName(event.target.value)}
                />
              </label>
              <label className="field">
                <span>
                  {i18n.t("spaces.add.port")} {optional}
                </span>
                <input
                  className="input"
                  inputMode="numeric"
                  value={portText}
                  placeholder="22"
                  onChange={(event) => setPortText(event.target.value)}
                />
                <FieldHint i18n={i18n} field="port" trouble={trouble} />
              </label>
            </div>
            <div className="sp-foot">
              <AnswerSlot
                busy={busy}
                problem={problem}
                waiting={i18n.t("spaces.add.waiting")}
                trouble={trouble === null ? null : troubleText(i18n, trouble)}
                extra={({ key }) =>
                  KEY_REFUSED.has(key) && detail.publicKey !== null ? (
                    <CopyBox i18n={i18n} text={keyCommand(detail.publicKey)} />
                  ) : null
                }
              />
              <div className="dialog-acts">
                <button type="button" className="btn btn-ghost" onClick={close}>
                  {i18n.t("spaces.cancel")}
                </button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  data-arrive
                  disabled={busy || parsed === null}
                >
                  <WaitIcon busy={busy} icon={Plus} />
                  {i18n.t("spaces.add.submit")}
                </button>
              </div>
            </div>
          </form>
        ) : (
          <TrustStep
            i18n={i18n}
            result={asking.result}
            busy={busy}
            problem={problem}
            onCancel={close}
            onTrust={trust}
          />
        )}
      </div>
    </Dialog>
  );
}
