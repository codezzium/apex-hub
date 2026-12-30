import type { SpaceMachine } from "@apex-hub/protocol";
import {
  AnswerSlot,
  Dialog,
  type I18n,
  type Problem,
  problemText,
  useArrival,
  WaitIcon,
  waitSignOver,
} from "@apex-hub/web-kit";
import { Check } from "lucide-react";
import { type ClipboardEvent, type FormEvent, useEffect, useRef, useState } from "react";
import {
  FieldHint,
  KEY_REFUSED,
  type KeyAsked,
  keyCommand,
  probeProblem,
  TrustStep,
  troubleText,
} from "./add-machine";
import { checkAddress, checkHost } from "./address";
import { CopyBox } from "./parts";
import type { SpacesPort } from "./port";

const PLAIN_PORT = 22;

export function EditMachineDialog({
  i18n,
  port,
  machine,
  user,
  publicKey,
  onChanged,
  onClose,
}: {
  readonly i18n: I18n;
  readonly port: SpacesPort;
  readonly machine: SpaceMachine;
  readonly user: string;
  readonly publicKey: string | null;
  readonly onChanged: () => void;
  readonly onClose: () => void;
}) {
  const [name, setName] = useState(machine.name);
  const [host, setHost] = useState(machine.hostName ?? "");
  const [portText, setPortText] = useState(machine.port === null ? "" : String(machine.port));
  const [jump, setJump] = useState(machine.proxyJump.join(", "));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [asking, setAsking] = useState<{ readonly result: KeyAsked; readonly other: boolean } | null>(null);
  const trusted = useRef<readonly string[]>([]);
  const started = useRef(0);
  const closed = useRef(false);
  const box = useArrival<HTMLDivElement>(asking === null ? "form" : "asking", !busy);
  useEffect(() => {
    if (problem !== null) {
      box.current?.querySelector(".problem")?.scrollIntoView({ block: "nearest" });
    }
  }, [problem, box]);
  const routed = machine.kind === "host" && machine.hostName !== null;
  const { address, trouble } = routed
    ? checkHost(user, host, jump, portText)
    : { address: null, trouble: null };
  const wanted = name.trim();
  const renamed = wanted !== machine.name;
  const moved =
    address !== null &&
    (address.host !== machine.hostName ||
      (address.port ?? PLAIN_PORT) !== (machine.port ?? PLAIN_PORT) ||
      address.jumps.join() !== machine.proxyJump.join());
  const ready = wanted !== "" && (!routed || address !== null) && (renamed || moved);

  const close = (): void => {
    if (!closed.current) {
      closed.current = true;
      onClose();
    }
  };

  const save = async (): Promise<void> => {
    const { unreached, otherComputer } = await port.editMachine(machine.id, {
      ...(renamed ? { name: wanted } : {}),
      ...(moved
        ? {
            address: {
              user,
              hostName: address.host,
              ...(address.port === undefined ? {} : { port: address.port }),
              proxyJump: address.jumps,
            },
            trusted: trusted.current,
          }
        : {}),
    });
    await waitSignOver(started.current);
    if (unreached === null) {
      onChanged();
      close();
      for (const grant of moved ? machine.grants : []) {
        port.checkGrant(grant.id).then(onChanged, () => undefined);
      }
      return;
    }
    if ("presented" in unreached) {
      setAsking({ result: unreached, other: otherComputer });
      return;
    }
    setAsking(null);
    if (unreached.state !== "ok") {
      const { next, ...why } = probeProblem(i18n, unreached);
      const kept = i18n.t("spaces.edit.kept");
      setProblem({ ...why, next: next === undefined ? kept : `${next} ${kept}` });
    }
  };

  const run = (): void => {
    started.current = performance.now();
    setBusy(true);
    setProblem(null);
    save()
      .catch((error: unknown) => {
        setAsking(null);
        setProblem(problemText(i18n, error));
      })
      .finally(() => setBusy(false));
  };

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (ready && !busy) {
      trusted.current = [];
      run();
    }
  };

  const spread = (event: ClipboardEvent): void => {
    const text = event.clipboardData.getData("text").trim();
    const found = /\s/.test(text) ? checkAddress(text).address : null;
    if (found !== null) {
      event.preventDefault();
      setHost(found.user === user ? found.host : `${found.user}@${found.host}`);
      setPortText(found.port === undefined ? "" : String(found.port));
      setJump(found.jumps.join(", "));
    }
  };

  const optional = <em className="sp-opt">{i18n.t("spaces.add.optional")}</em>;
  return (
    <Dialog
      title={i18n.t("spaces.edit.title")}
      closeLabel={i18n.t("spaces.close")}
      onClose={close}
      className="sp-dialog"
    >
      <div ref={box}>
        {asking === null ? (
          <form className="sp-add" onSubmit={submit}>
            <label className="field">
              <span>{i18n.t("spaces.add.name")}</span>
              <input
                className="input"
                value={name}
                maxLength={64}
                autoComplete="off"
                onChange={(event) => setName(event.target.value)}
              />
              {wanted === "" ? <small data-tone="bad">{i18n.t("spaces.edit.noName")}</small> : null}
            </label>
            {routed ? (
              <>
                <div className="sp-row2 sp-reach">
                  <label className="field">
                    <span>{i18n.t("spaces.edit.address")}</span>
                    <input
                      className="input mono"
                      value={host}
                      autoComplete="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      onPaste={spread}
                      onChange={(event) => setHost(event.target.value)}
                    />
                    <FieldHint i18n={i18n} field="address" trouble={trouble} />
                  </label>
                  <label className="field">
                    <span>
                      {i18n.t("spaces.add.port")} {optional}
                    </span>
                    <input
                      className="input"
                      inputMode="numeric"
                      value={portText}
                      placeholder={String(PLAIN_PORT)}
                      onChange={(event) => setPortText(event.target.value)}
                    />
                    <FieldHint i18n={i18n} field="port" trouble={trouble} />
                  </label>
                </div>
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
                  <FieldHint
                    i18n={i18n}
                    field="jump"
                    trouble={trouble}
                    hint={i18n.t("spaces.add.jumpHint")}
                  />
                </label>
                <p className="muted sp-small">{i18n.t("spaces.edit.lead")}</p>
              </>
            ) : null}
            <div className="sp-foot">
              <AnswerSlot
                busy={busy}
                problem={problem}
                waiting={moved ? i18n.t("spaces.add.waiting") : undefined}
                trouble={trouble === null ? null : troubleText(i18n, trouble)}
                extra={({ key }) =>
                  KEY_REFUSED.has(key) && publicKey !== null ? (
                    <CopyBox i18n={i18n} text={keyCommand(publicKey)} />
                  ) : null
                }
              />
              <div className="dialog-acts">
                <button type="button" className="btn btn-ghost" onClick={close}>
                  {i18n.t("spaces.cancel")}
                </button>
                <button type="submit" className="btn btn-primary" data-arrive disabled={busy || !ready}>
                  <WaitIcon busy={busy} icon={Check} />
                  {i18n.t("spaces.edit.save")}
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
            onTrust={() => {
              trusted.current = [...trusted.current, asking.result.presented.fingerprint];
              run();
            }}
            {...(asking.other
              ? {
                  words: {
                    title: i18n.t("spaces.edit.other", { host: asking.result.hopName, name: machine.name }),
                    why: i18n.t("spaces.edit.otherWhy", { name: machine.name }),
                    yes: i18n.t("spaces.edit.otherYes"),
                  },
                }
              : {})}
          />
        )}
      </div>
    </Dialog>
  );
}
