import type { GrantSummary } from "@apex-hub/protocol";
import { Checkbox, type I18n } from "@apex-hub/web-kit";
import { Server } from "lucide-react";

export function MachinePicker({
  i18n,
  grants,
  chosen,
  onChange,
  disabled = false,
}: {
  readonly i18n: I18n;
  readonly grants: readonly GrantSummary[];
  readonly chosen: ReadonlySet<string>;
  readonly onChange: (next: ReadonlySet<string>) => void;
  readonly disabled?: boolean;
}) {
  return (
    <div className="acc-machines">
      {grants.map((grant) => (
        <label key={grant.id} className="acc-check">
          <Checkbox
            checked={chosen.has(grant.id)}
            disabled={disabled}
            onCheckedChange={(checked) => {
              const next = new Set(chosen);
              if (checked) {
                next.add(grant.id);
              } else {
                next.delete(grant.id);
              }
              onChange(next);
            }}
          />
          <Server className="icon-sm acc-check-ic" />
          <span>
            {grant.machineName} · {grant.osUser}
            {grant.claudeVersion === null ? (
              <span className="muted"> · {i18n.t("accounts.noClaude")}</span>
            ) : null}
          </span>
        </label>
      ))}
    </div>
  );
}
