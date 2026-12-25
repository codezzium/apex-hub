import type { SpaceSummary } from "@apex-hub/protocol";
import {
  Avatar,
  type I18n,
  type Problem,
  ProblemNote,
  problemText,
  type TellFailure,
} from "@apex-hub/web-kit";
import { useEffect, useRef, useState } from "react";
import type { SpacesPort } from "./port";

const UNREAD_MS = 3000;

export function InviteCard({
  i18n,
  port,
  space,
  onAnswered,
  onFailed,
}: {
  readonly i18n: I18n;
  readonly port: SpacesPort;
  readonly space: SpaceSummary;
  readonly onAnswered: (accepted: boolean) => void;
  readonly onFailed: TellFailure;
}) {
  const [busy, setBusy] = useState(false);
  const refusal = useRef<{ readonly what: string; readonly error: unknown; readonly at: number } | null>(
    null,
  );
  const tell = useRef(onFailed);
  tell.current = onFailed;
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
      if (refusal.current !== null && performance.now() - refusal.current.at < UNREAD_MS) {
        tell.current(refusal.current.what, refusal.current.error);
      }
    };
  }, []);
  const [problem, setProblem] = useState<Problem | null>(null);
  const answer = (accept: boolean): void => {
    setBusy(true);
    setProblem(null);
    refusal.current = null;
    const what = i18n.t(accept ? "spaces.did.join" : "spaces.did.decline", { name: space.name });
    port.respond(space.id, accept).then(
      () => onAnswered(accept),
      (error: unknown) => {
        if (!open.current) {
          tell.current(what, error);
          return;
        }
        refusal.current = { what, error, at: performance.now() };
        setBusy(false);
        setProblem(problemText(i18n, error));
      },
    );
  };
  return (
    <section className="notice-view">
      <div className="card sp-invite">
        <Avatar name={space.name} size="lg" square />
        <h2>{i18n.t("spaces.invite.title", { name: space.name })}</h2>
        <p>
          {space.invitedBy === null
            ? i18n.t("spaces.invite.bodyAnon", { name: space.name })
            : i18n.t("spaces.invite.body", { who: space.invitedBy, name: space.name })}
        </p>
        <ProblemNote problem={problem} trying={busy} />
        <div className="sp-acts">
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => answer(false)}>
            {i18n.t("spaces.invite.decline")}
          </button>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => answer(true)}>
            {i18n.t("spaces.invite.accept")}
          </button>
        </div>
      </div>
    </section>
  );
}
