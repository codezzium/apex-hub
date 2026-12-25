import type { MemberInfo, SpaceDetail, SpaceRole, SpaceSummary } from "@apex-hub/protocol";
import {
  Avatar,
  type I18n,
  type Problem,
  ProblemNote,
  problemText,
  SelectBox,
  type TellFailure,
} from "@apex-hub/web-kit";
import { LogOut, MailPlus, Trash2, UserMinus } from "lucide-react";
import { type FormEvent, useState } from "react";
import { PageTop } from "./machines-page";
import { type Confirming, confirmRemoval, Field, Note, TypedConfirm } from "./parts";
import type { SpacesPort } from "./port";

const ROLES: readonly SpaceRole[] = ["owner", "admin", "member"];

export interface TeamPageProps {
  readonly i18n: I18n;
  readonly port: SpacesPort;
  readonly detail: SpaceDetail | null;
  readonly meId: string;
  readonly onChanged: () => void;
  readonly onFailed: TellFailure;
  readonly onLeft: () => void;
  readonly onToggleSidebar?: () => void;
}

function MemberRow({
  i18n,
  port,
  detail,
  member,
  meId,
  onChanged,
  onFailed,
  confirm,
}: {
  readonly i18n: I18n;
  readonly port: SpacesPort;
  readonly detail: SpaceDetail;
  readonly member: MemberInfo;
  readonly meId: string;
  readonly onChanged: () => void;
  readonly onFailed: TellFailure;
  readonly confirm: (value: Confirming) => void;
}) {
  const myRole = detail.space.role;
  const me = member.userId === meId;
  const invited = member.status === "invited";
  const onlyOwner =
    member.role === "owner" &&
    !detail.members.some((other) => other !== member && other.role === "owner" && other.status === "active");
  const canRemove = !me && detail.canManage && (member.role !== "owner" || myRole === "owner");
  const failed = (key: string) => (error: unknown) =>
    onFailed(i18n.t(key, { name: member.displayName }), error);
  const remove = (): void => {
    if (invited) {
      port.removeMember(detail.space.id, member.userId).then(onChanged, failed("spaces.did.cancelInvite"));
      return;
    }
    port
      .preview({ spaceId: detail.space.id, userId: member.userId })
      .then(
        (preview) =>
          confirm(
            confirmRemoval(i18n, preview, member.username, i18n.t("spaces.team.removeBody"), (typed) =>
              port.removeMember(detail.space.id, member.userId, typed),
            ),
          ),
        failed("spaces.did.removeMember"),
      );
  };
  return (
    <li className="sp-row sp-member">
      <Avatar name={member.displayName} size="sm" />
      <span className="sp-who">
        <strong>{member.displayName}</strong>
        <span className="muted mono"> @{member.username}</span>
        {me ? <span className="muted"> · {i18n.t("spaces.team.you")}</span> : null}
      </span>
      {invited ? (
        <span className="sp-badge" data-tone="warn">
          {i18n.t("spaces.status.invited")}
        </span>
      ) : null}
      <span className="sp-grow" />
      {onlyOwner ? (
        <span className="sp-badge">{i18n.t("spaces.role.onlyOwner")}</span>
      ) : myRole === "owner" && !invited ? (
        <SelectBox
          size="sm"
          className="sp-role"
          label={i18n.t("spaces.role.label", { name: member.username })}
          value={member.role}
          onChange={(value) => {
            const role = ROLES.find((entry) => entry === value);
            if (role !== undefined) {
              port.setRole(detail.space.id, member.userId, role).then(onChanged, failed("spaces.did.role"));
            }
          }}
          options={ROLES.map((role) => ({ value: role, label: i18n.t(`spaces.role.${role}`) }))}
        />
      ) : (
        <span className="sp-badge">{i18n.t(`spaces.role.${member.role}`)}</span>
      )}
      {canRemove ? (
        <button type="button" className="btn btn-ghost" onClick={remove}>
          <UserMinus className="icon-sm" />
          {i18n.t(invited ? "spaces.team.cancelInvite" : "spaces.team.remove")}
        </button>
      ) : null}
    </li>
  );
}

function Invite({
  i18n,
  port,
  spaceId,
  onChanged,
}: {
  readonly i18n: I18n;
  readonly port: SpacesPort;
  readonly spaceId: string;
  readonly onChanged: () => void;
}) {
  const [username, setUsername] = useState("");
  const [invited, setInvited] = useState<string | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    setBusy(true);
    setInvited(null);
    setProblem(null);
    port.invite(spaceId, username.trim()).then(
      (member) => {
        setBusy(false);
        setUsername("");
        setInvited(member.username);
        onChanged();
      },
      (error: unknown) => {
        setBusy(false);
        setProblem(problemText(i18n, error));
      },
    );
  };
  const typed = (value: string): void => {
    setUsername(value);
    setProblem(null);
  };
  return (
    <form className="sp-form card" onSubmit={submit}>
      <h3>{i18n.t("spaces.team.invite")}</h3>
      <p className="muted">{i18n.t("spaces.team.inviteHint")}</p>
      <div className="sp-grid">
        <Field label={i18n.t("spaces.team.username")} value={username} onChange={typed} mono />
      </div>
      {invited === null ? null : <Note tone="ok">{i18n.t("spaces.team.invited", { name: invited })}</Note>}
      <ProblemNote problem={problem} trying={busy} />
      <div className="sp-acts">
        <button type="submit" className="btn btn-primary" disabled={busy || username.trim() === ""}>
          <MailPlus className="icon-sm" />
          {i18n.t("spaces.team.inviteSubmit")}
        </button>
      </div>
    </form>
  );
}

function Rename({
  i18n,
  port,
  space,
  onChanged,
}: {
  readonly i18n: I18n;
  readonly port: SpacesPort;
  readonly space: SpaceSummary;
  readonly onChanged: () => void;
}) {
  const [name, setName] = useState(space.name);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [busy, setBusy] = useState(false);
  const clean = name.trim();
  return (
    <form
      className="sp-form card"
      onSubmit={(event) => {
        event.preventDefault();
        setBusy(true);
        setProblem(null);
        port.rename(space.id, clean).then(
          () => {
            setBusy(false);
            onChanged();
          },
          (error: unknown) => {
            setBusy(false);
            setProblem(problemText(i18n, error));
          },
        );
      }}
    >
      <div className="sp-row sp-rename">
        <Field label={i18n.t("spaces.team.name")} value={name} onChange={setName} maxLength={64} />
        <button
          type="submit"
          className="btn btn-outline"
          disabled={busy || clean === "" || clean === space.name}
        >
          {i18n.t("spaces.team.save")}
        </button>
      </div>
      <ProblemNote problem={problem} trying={busy} />
    </form>
  );
}

export function TeamPage({
  i18n,
  port,
  detail,
  meId,
  onChanged,
  onFailed,
  onLeft,
  onToggleSidebar,
}: TeamPageProps) {
  const [confirming, setConfirming] = useState<Confirming | null>(null);
  const toggle = onToggleSidebar === undefined ? {} : { onToggleSidebar };
  if (detail === null || detail.space.kind !== "team") {
    return (
      <section className="sp-page">
        <PageTop i18n={i18n} title={i18n.t("spaces.team.title")} subtitle={"\u00a0"} {...toggle} />
      </section>
    );
  }
  const space = detail.space;
  const owners = detail.members.filter(
    (member) => member.status === "active" && member.role === "owner",
  ).length;
  const lastOwner = space.role === "owner" && owners <= 1;
  const leave = (): void => {
    port.preview({ spaceId: space.id, userId: meId }).then(
      (preview) => {
        const asked = confirmRemoval(i18n, preview, space.name, i18n.t("spaces.team.leaveBody"), (typed) =>
          port.leave(space.id, typed),
        );
        setConfirming({
          ...asked,
          title: i18n.t("spaces.team.leave"),
          action: i18n.t("spaces.team.leave"),
          leaves: true,
        });
      },
      (error: unknown) => onFailed(i18n.t("spaces.did.leave"), error),
    );
  };
  const remove = (): void =>
    setConfirming({
      title: i18n.t("spaces.team.delete"),
      body: i18n.t("spaces.team.deleteBody", { name: space.name }),
      expected: space.name,
      action: i18n.t("spaces.team.delete"),
      leaves: true,
      run: (typed) => port.deleteTeam(space.id, typed),
    });
  return (
    <section className="sp-page">
      <PageTop i18n={i18n} title={i18n.t("spaces.team.title")} subtitle={space.name} {...toggle} />
      <div className="sp-body">
        <div className="sp-main">
          <p className="sp-lead">{i18n.t("spaces.team.lead")}</p>
          {detail.canManage ? (
            <Rename key={space.name} i18n={i18n} port={port} space={space} onChanged={onChanged} />
          ) : null}
          <section className="card">
            <h3>{i18n.t("spaces.team.members")}</h3>
            <ul className="sp-members">
              {detail.members.map((member) => (
                <MemberRow
                  key={member.userId}
                  i18n={i18n}
                  port={port}
                  detail={detail}
                  member={member}
                  meId={meId}
                  onChanged={onChanged}
                  onFailed={onFailed}
                  confirm={setConfirming}
                />
              ))}
            </ul>
          </section>
          {detail.canManage ? (
            <Invite i18n={i18n} port={port} spaceId={space.id} onChanged={onChanged} />
          ) : null}
          <section className="card sp-danger">
            <h3>{i18n.t("spaces.team.danger")}</h3>
            {lastOwner ? <p className="muted">{i18n.t("spaces.team.lastOwner")}</p> : null}
            <div className="sp-acts">
              <button type="button" className="btn btn-outline" disabled={lastOwner} onClick={leave}>
                <LogOut className="icon-sm" />
                {i18n.t("spaces.team.leave")}
              </button>
              {space.role === "owner" ? (
                <button type="button" className="btn btn-destructive" onClick={remove}>
                  <Trash2 className="icon-sm" />
                  {i18n.t("spaces.team.delete")}
                </button>
              ) : null}
            </div>
          </section>
        </div>
      </div>
      {confirming === null ? null : (
        <TypedConfirm
          i18n={i18n}
          confirming={confirming}
          onCancel={() => setConfirming(null)}
          onDone={() => {
            const leaving = confirming.leaves === true;
            setConfirming(null);
            if (leaving) {
              onLeft();
            } else {
              onChanged();
            }
          }}
        />
      )}
    </section>
  );
}
