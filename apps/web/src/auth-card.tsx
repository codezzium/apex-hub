import type { I18n } from "@apex-hub/web-kit";
import { RefreshCw, Terminal } from "lucide-react";
import type { ReactNode } from "react";
import type { AwayReason } from "./connection";

export function AuthCard({
  title,
  lead,
  children,
}: {
  readonly title: string;
  readonly lead?: string;
  readonly children?: ReactNode;
}) {
  return (
    <main className="auth-page">
      <section className="auth-card">
        <header className="auth-head">
          <span className="side-logo">
            <Terminal className="icon" />
          </span>
          <div>
            <h1>{title}</h1>
            {lead === undefined ? null : <p>{lead}</p>}
          </div>
        </header>
        {children}
      </section>
    </main>
  );
}

export function BootTrouble({
  i18n,
  reason,
  onRetry,
}: {
  readonly i18n: I18n;
  readonly reason: AwayReason;
  readonly onRetry: () => void;
}) {
  return (
    <AuthCard title={i18n.t(`app.boot.${reason}`)} lead={i18n.t(`app.boot.${reason}.next`)}>
      <button type="button" className="btn btn-primary" onClick={onRetry}>
        <RefreshCw className="icon-sm" />
        {i18n.t("app.boot.retry")}
      </button>
    </AuthCard>
  );
}
