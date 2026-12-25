import type { SpaceSummary } from "@apex-hub/protocol";
import {
  avatarInitials,
  Dialog,
  type I18n,
  type Problem,
  ProblemNote,
  problemText,
  Tip,
} from "@apex-hub/web-kit";
import { Plus } from "lucide-react";
import { type CSSProperties, type FormEvent, memo, useState } from "react";

export interface SpaceRailProps {
  readonly i18n: I18n;
  readonly spaces: readonly SpaceSummary[];
  readonly currentId: string | null;
  readonly calls?: ReadonlySet<string>;
  readonly onSelect: (spaceId: string) => void;
  readonly onCreate: (name: string) => Promise<unknown>;
}

const HUES = [210, 160, 280, 30, 340, 190, 100, 250];

export function hueOf(id: string): number {
  let sum = 0;
  for (const char of id) {
    sum = (sum * 31 + (char.codePointAt(0) ?? 0)) % 9973;
  }
  return HUES[sum % HUES.length] ?? 210;
}

function CreateTeam({
  i18n,
  onCreate,
  onClose,
}: {
  readonly i18n: I18n;
  readonly onCreate: (name: string) => Promise<unknown>;
  readonly onClose: () => void;
}) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (name.trim() === "" || busy) {
      return;
    }
    setBusy(true);
    setProblem(null);
    onCreate(name.trim()).then(onClose, (error: unknown) => {
      setBusy(false);
      setProblem(problemText(i18n, error));
    });
  };
  return (
    <Dialog
      title={i18n.t("spaces.create.title")}
      closeLabel={i18n.t("spaces.close")}
      onClose={onClose}
      className="sp-dialog"
    >
      <form className="sp-confirm" onSubmit={submit}>
        <p>{i18n.t("spaces.create.lead")}</p>
        <label className="field">
          <span>{i18n.t("spaces.create.name")}</span>
          <input
            className="input"
            value={name}
            maxLength={64}
            autoComplete="off"
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <ProblemNote problem={problem} trying={busy} />
        <div className="dialog-acts">
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            {i18n.t("spaces.cancel")}
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy || name.trim() === ""}>
            {i18n.t("spaces.create.submit")}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

export const SpaceRail = memo(function SpaceRail({
  i18n,
  spaces,
  currentId,
  calls,
  onSelect,
  onCreate,
}: SpaceRailProps) {
  const [creating, setCreating] = useState(false);
  return (
    <nav className="sp-rail" aria-label={i18n.t("spaces.rail.label")}>
      <ul className="sp-rail-list">
        {spaces.map((space) => {
          const invited = space.status === "invited";
          const label = invited
            ? i18n.t("spaces.rail.invited", { name: space.name })
            : space.kind === "personal"
              ? i18n.t("spaces.rail.personal", { name: space.name })
              : space.name;
          const calling = !invited && space.id !== currentId && calls?.has(space.id) === true;
          return (
            <li key={space.id}>
              <Tip label={label} side="right">
                <button
                  type="button"
                  className="sp-rail-item"
                  data-kind={space.kind}
                  data-invited={invited || undefined}
                  aria-current={space.id === currentId ? "true" : undefined}
                  aria-label={calling ? i18n.t("spaces.rail.calls", { name: label }) : label}
                  style={{ "--sp-hue": hueOf(space.id) } as CSSProperties}
                  onClick={() => onSelect(space.id)}
                >
                  <span className="sp-rail-mark">{avatarInitials(space.name)}</span>
                  {invited || calling ? <span className="sp-rail-dot" /> : null}
                </button>
              </Tip>
              {space.kind === "personal" ? <hr className="sp-rail-sep" /> : null}
            </li>
          );
        })}
      </ul>
      <Tip label={i18n.t("spaces.rail.create")} side="right">
        <button
          type="button"
          className="sp-rail-item sp-rail-add"
          aria-label={i18n.t("spaces.rail.create")}
          onClick={() => setCreating(true)}
        >
          <Plus className="icon-sm" />
        </button>
      </Tip>
      {creating ? <CreateTeam i18n={i18n} onCreate={onCreate} onClose={() => setCreating(false)} /> : null}
    </nav>
  );
});
