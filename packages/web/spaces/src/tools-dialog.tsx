import type { CloneInfo, GithubCheck, SpaceGrant, SpaceMachine, SshKeyInfo } from "@apex-hub/protocol";
import {
  Dialog,
  type I18n,
  type Problem,
  ProblemNote,
  problemLine,
  problemText,
  reasonText,
  SelectBox,
  useLater,
  WaitIcon,
} from "@apex-hub/web-kit";
import {
  CircleAlert,
  CircleCheck,
  GitBranch,
  KeyRound,
  LoaderCircle,
  Plus,
  RefreshCw,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { type ChangeEvent, type FormEvent, useCallback, useEffect, useState } from "react";
import { CopyBox } from "./parts";
import type { SpacesPort } from "./port";

const KEY_LIMIT = 16_384;
const KEY_TROUBLES = new Set<string | undefined>(["machine_key_unknown", "machine_key_changed"]);
const ON_THE_CARD = new Set<string | undefined>([...KEY_TROUBLES, "machine_away", "user_unchecked"]);
const REMOVABLE = new Set(["id_ed25519", "id_ecdsa", "id_rsa"]);

export function toolGrants(machine: SpaceMachine, meId: string): SpaceGrant[] {
  return machine.grants.filter((grant) => grant.userId === meId && grant.osUser !== machine.pool?.manager);
}

export function ToolsDialog({
  i18n,
  port,
  machine,
  grants,
  askOwners,
  onClose,
}: {
  readonly i18n: I18n;
  readonly port: SpacesPort;
  readonly machine: SpaceMachine;
  readonly grants: readonly SpaceGrant[];
  readonly askOwners: string | undefined;
  readonly onClose: () => void;
}) {
  const why = useCallback(
    (error: unknown): Problem => {
      const told = problemText(i18n, error);
      if (!ON_THE_CARD.has(told.key)) {
        return told;
      }
      const next = KEY_TROUBLES.has(told.key) ? askOwners : undefined;
      return { ...told, next: next ?? i18n.t("spaces.tools.onTheCard") };
    },
    [i18n, askOwners],
  );
  const [grantId, setGrantId] = useState(grants[0]?.id ?? "");
  const grant = grants.find((entry) => entry.id === grantId) ?? grants[0];
  const [keys, setKeys] = useState<readonly SshKeyInfo[] | null>(null);
  const [clones, setClones] = useState<readonly CloneInfo[] | null>(null);
  const [github, setGithub] = useState<GithubCheck | null>(null);
  const [made, setMade] = useState<string | null>(null);
  const [pasting, setPasting] = useState(false);
  const [privateKey, setPrivateKey] = useState("");
  const [url, setUrl] = useState("");
  const [folder, setFolder] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [unread, setUnread] = useState<Problem | null>(null);
  const [again, setAgain] = useState(false);
  const loading = useLater(keys === null && unread === null);
  const activeId = grant?.id ?? "";

  const load = useCallback(() => {
    if (activeId === "") {
      return;
    }
    Promise.all([port.keys(activeId), port.clones(activeId)]).then(
      ([nextKeys, nextClones]) => {
        setAgain(false);
        setUnread(null);
        setKeys(nextKeys);
        setClones(nextClones);
      },
      (error: unknown) => {
        setAgain(false);
        setUnread(why(error));
      },
    );
  }, [why, port, activeId]);

  useEffect(load, [load]);

  const running = clones?.some((entry) => entry.state === "running") === true;
  useEffect(() => {
    if (!running || activeId === "") {
      return;
    }
    const timer = setInterval(() => {
      port.clones(activeId).then(setClones, () => undefined);
    }, 2000);
    return () => clearInterval(timer);
  }, [running, port, activeId]);

  if (grant === undefined) {
    return null;
  }

  const act = (name: string, job: () => Promise<unknown>, after?: () => void): void => {
    setBusy(name);
    setProblem(null);
    job().then(
      () => {
        setBusy(null);
        after?.();
        load();
      },
      (error: unknown) => {
        setBusy(null);
        setProblem(why(error));
      },
    );
  };

  const upload = (event: FormEvent): void => {
    event.preventDefault();
    act(
      "upload",
      () => port.uploadKey(grant.id, privateKey),
      () => {
        setPrivateKey("");
        setPasting(false);
      },
    );
  };

  const pickFile = (event: ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0];
    if (file !== undefined) {
      void file.text().then((text) => setPrivateKey(text));
    }
    event.target.value = "";
  };

  const clone = (event: FormEvent): void => {
    event.preventDefault();
    act(
      "clone",
      () => port.clone(grant.id, url.trim(), folder.trim()),
      () => {
        setUrl("");
        setFolder("");
      },
    );
  };

  const tooLong = privateKey.length > KEY_LIMIT;
  const hasEd25519 = keys?.some((key) => key.name === "id_ed25519") === true;
  const waiting = keys === null || clones === null;

  return (
    <Dialog
      title={i18n.t("spaces.tools.title", { name: machine.name })}
      closeLabel={i18n.t("spaces.close")}
      onClose={onClose}
      className="sp-dialog sp-tools"
    >
      <div className="sp-tools-body" aria-busy={keys === null && unread === null ? true : undefined}>
        <div className="sp-tools-who">
          {grants.length > 1 ? (
            <div className="field">
              <span id="sp-tools-user">{i18n.t("spaces.tools.user")}</span>
              <SelectBox
                labelledBy="sp-tools-user"
                value={grant.id}
                onChange={(next) => {
                  setGrantId(next);
                  setKeys(null);
                  setClones(null);
                  setUnread(null);
                  setGithub(null);
                  setMade(null);
                }}
                options={grants.map((entry) => ({ value: entry.id, label: entry.osUser }))}
              />
            </div>
          ) : (
            <p className="muted">{i18n.t("spaces.tools.lead", { user: grant.osUser })}</p>
          )}
        </div>
        <ProblemNote problem={problem} trying={busy !== null} />
        <ProblemNote problem={unread} trying={again}>
          {keys !== null ? null : (
            <button
              type="button"
              className="btn btn-outline btn-xs"
              disabled={again}
              onClick={() => {
                setAgain(true);
                load();
              }}
            >
              {again ? <LoaderCircle className="icon-xs spin" /> : <RefreshCw className="icon-xs" />}
              {i18n.t("spaces.tools.again")}
            </button>
          )}
        </ProblemNote>

        <section className="sp-tools-part">
          <h3>
            <KeyRound className="icon-xs" />
            {i18n.t("spaces.tools.keys")}
          </h3>
          {keys === null ? (
            <p className="sp-meta" style={{ visibility: loading ? "visible" : "hidden" }}>
              <LoaderCircle className="icon-xs spin" /> {i18n.t("spaces.tools.loading")}
            </p>
          ) : keys.length === 0 ? (
            <p className="muted">{i18n.t("spaces.tools.noKeys")}</p>
          ) : null}
          <ul className="sp-tools-list">
            {(keys ?? []).map((key) => (
              <li key={key.name}>
                <div>
                  <strong className="mono">{key.name}</strong>
                  <span className="muted">
                    {[key.type, key.comment].filter((part) => part !== null).join(" · ")}
                  </span>
                  {key.fingerprint === null ? null : <span className="mono muted">{key.fingerprint}</span>}
                </div>
                {REMOVABLE.has(key.name) ? (
                  <button
                    type="button"
                    className="btn btn-ghost btn-xs"
                    aria-label={i18n.t("spaces.tools.removeKey", { name: key.name })}
                    disabled={busy !== null || waiting}
                    onClick={() =>
                      act(
                        "remove",
                        () => port.removeKey(grant.id, key.name),
                        () => setMade(null),
                      )
                    }
                  >
                    <Trash2 className="icon-xs" />
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
          {made === null ? null : (
            <div className="sp-tools-made">
              <p>{i18n.t("spaces.tools.made")}</p>
              <CopyBox i18n={i18n} text={made} />
            </div>
          )}
          {pasting ? (
            <form className="sp-add" onSubmit={upload}>
              <label className="field">
                <span>{i18n.t("spaces.tools.private")}</span>
                <textarea
                  className="input mono sp-tools-key"
                  value={privateKey}
                  spellCheck={false}
                  autoComplete="off"
                  placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                  onChange={(event) => setPrivateKey(event.target.value)}
                />
                <small data-tone={tooLong ? "bad" : undefined}>
                  {i18n.t(tooLong ? "spaces.tools.tooLong" : "spaces.tools.privateHint")}
                </small>
              </label>
              <div className="dialog-acts">
                <label className="btn btn-ghost">
                  <Upload className="icon-sm" />
                  {i18n.t("spaces.tools.file")}
                  <input type="file" className="sp-hidden" onChange={pickFile} />
                </label>
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => {
                    setPasting(false);
                    setPrivateKey("");
                  }}
                >
                  {i18n.t("spaces.containers.cancel")}
                </button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={busy !== null || waiting || tooLong || privateKey.trim() === ""}
                >
                  <WaitIcon busy={busy === "upload"} icon={Upload} />
                  {i18n.t("spaces.tools.upload")}
                </button>
              </div>
            </form>
          ) : (
            <div className="sp-tools-acts">
              <button
                type="button"
                className="btn btn-outline btn-xs"
                disabled={busy !== null || waiting}
                onClick={() => setPasting(true)}
              >
                <Upload className="icon-xs" />
                {i18n.t("spaces.tools.uploadOpen")}
              </button>
              {hasEd25519 ? null : (
                <button
                  type="button"
                  className="btn btn-outline btn-xs"
                  disabled={busy !== null || waiting}
                  onClick={() =>
                    act("generate", () => port.generateKey(grant.id).then((publicKey) => setMade(publicKey)))
                  }
                >
                  <WaitIcon busy={busy === "generate"} icon={Plus} small />
                  {i18n.t("spaces.tools.generate")}
                </button>
              )}
            </div>
          )}
        </section>
        <section className="sp-tools-part">
          <h3>
            <GitBranch className="icon-xs" />
            {i18n.t("spaces.tools.github")}
          </h3>
          {github === null ? (
            <p className="muted">{i18n.t("spaces.tools.githubLead")}</p>
          ) : (
            <p className="sp-error" data-tone={github.state === "ok" ? "ok" : "warn"} role="status">
              {github.state === "ok" ? (
                <CircleCheck className="icon-xs" />
              ) : (
                <CircleAlert className="icon-xs" />
              )}
              <span>
                {github.state === "ok"
                  ? i18n.t("spaces.tools.githubOk", { user: github.user ?? "" })
                  : github.state === "denied"
                    ? i18n.t("spaces.tools.githubDenied")
                    : i18n.t("spaces.tools.githubFailed", { detail: github.detail })}
              </span>
            </p>
          )}
          <div className="sp-tools-acts">
            <button
              type="button"
              className="btn btn-outline btn-xs"
              disabled={busy !== null || waiting}
              onClick={() => act("github", () => port.github(grant.id).then(setGithub))}
            >
              <WaitIcon busy={busy === "github"} icon={GitBranch} small />
              {i18n.t("spaces.tools.githubTest")}
            </button>
          </div>
        </section>
        <section className="sp-tools-part">
          <h3>
            <GitBranch className="icon-xs" />
            {i18n.t("spaces.tools.clone")}
          </h3>
          <form className="sp-add" onSubmit={clone}>
            <div className="sp-row2">
              <label className="field">
                <span>{i18n.t("spaces.tools.url")}</span>
                <input
                  className="input mono"
                  value={url}
                  spellCheck={false}
                  autoComplete="off"
                  placeholder="git@github.com:owner/repo.git"
                  onChange={(event) => setUrl(event.target.value)}
                />
              </label>
              <label className="field">
                <span>{i18n.t("spaces.tools.folder")}</span>
                <input
                  className="input mono"
                  value={folder}
                  spellCheck={false}
                  autoComplete="off"
                  placeholder={i18n.t("spaces.tools.folderAuto")}
                  onChange={(event) => setFolder(event.target.value)}
                />
              </label>
            </div>
            <div className="dialog-acts">
              <button
                type="submit"
                className="btn btn-primary"
                disabled={busy !== null || waiting || url.trim() === ""}
              >
                <WaitIcon busy={busy === "clone"} icon={GitBranch} />
                {i18n.t("spaces.tools.cloneGo")}
              </button>
            </div>
          </form>
          <ul className="sp-tools-list">
            {(clones ?? []).map((entry) => (
              <li key={entry.folder}>
                <div>
                  <strong className="mono">~/{entry.folder}</strong>
                  <span className="muted" data-state={entry.state}>
                    {i18n.t(`spaces.tools.state.${entry.state}`)}
                    {entry.last === "" || entry.reason !== undefined ? "" : ` · ${entry.last}`}
                  </span>
                  {entry.state !== "failed" || entry.reason === undefined ? null : (
                    <p className="sp-clone-why">{problemLine(reasonText(i18n, entry.reason, "conflict"))}</p>
                  )}
                </div>
                {entry.state === "running" ? (
                  <LoaderCircle className="icon-xs spin" />
                ) : (
                  <button
                    type="button"
                    className="btn btn-ghost btn-xs"
                    aria-label={i18n.t("spaces.tools.dismiss", { folder: entry.folder })}
                    disabled={busy !== null || waiting}
                    onClick={() => act("dismiss", () => port.dismissClone(grant.id, entry.folder))}
                  >
                    <X className="icon-xs" />
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      </div>
    </Dialog>
  );
}
