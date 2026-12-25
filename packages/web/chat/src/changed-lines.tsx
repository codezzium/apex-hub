import type { Changes } from "@apex-hub/core-transcript";
import type { I18n } from "@apex-hub/web-kit";

const TAGS = { " ": "span", "-": "del", "+": "ins" } as const;

export function ChangeCount({ changes }: { readonly changes: Changes }) {
  return (
    <span className="fold-meta change-count">
      {changes.added > 0 ? <ins>+{changes.added}</ins> : null}
      {changes.removed > 0 ? <del>−{changes.removed}</del> : null}
    </span>
  );
}

export function ChangedLines({
  i18n,
  path,
  changes,
  everywhere = false,
}: {
  readonly i18n: I18n;
  readonly path: string;
  readonly changes: Changes;
  readonly everywhere?: boolean;
}) {
  return (
    <figure className="changes" aria-label={i18n.t("chat.changes", { path })}>
      <pre className="code-block">
        <code>
          {changes.runs.map((run) => {
            const Run = TAGS[run.sign];
            return (
              <Run key={run.at} data-margin={run.margin}>
                {run.text}
              </Run>
            );
          })}
        </code>
      </pre>
      {everywhere ? <p>{i18n.t("chat.changes.everywhere")}</p> : null}
      {changes.hidden > 0 ? <p>{i18n.t("chat.changes.more", { n: changes.hidden })}</p> : null}
    </figure>
  );
}
