import type { ToolRow } from "@apex-hub/core-transcript";
import type { I18n } from "@apex-hub/web-kit";
import { CircleCheck, CircleX, LoaderCircle, Mail } from "lucide-react";
import type { ReactNode } from "react";
import { Markdown } from "./markdown";
import type { FoldProps } from "./rows";

const PREVIEW_CHARS = 300;

const SIGNS = /\*\*|`|^[#>-]+ /g;

const firstLine = (text: string): string =>
  (text.trim().split("\n", 1)[0] ?? "").slice(0, PREVIEW_CHARS).replace(SIGNS, "");

interface MailCardProps {
  readonly slot: Readonly<Record<string, unknown>>;
  readonly fold: FoldProps;
  readonly title: string;
  readonly text: string;
  readonly side: ReactNode;
  readonly state?: "running" | "completed" | "failed" | undefined;
  readonly trouble?: string | undefined;
}

export function MailCard({ slot, fold, title, text, side, state, trouble = "" }: MailCardProps) {
  const about = firstLine(trouble) || firstLine(text);
  return (
    <li className={state === undefined ? "ev ev-mail" : "ev ev-step ev-mail"} {...slot} data-task={state}>
      <details className="fold agent" {...fold}>
        <summary className="fold-line agent-head">
          <span className="agent-badge">
            <Mail className="icon-sm" />
          </span>
          <span className="agent-titles">
            <span className="agent-title">{title}</span>
            {about === "" ? null : <span className="agent-sub">{about}</span>}
          </span>
          <span className="agent-state">{side}</span>
        </summary>
        <div className="fold-body agent-body">
          {trouble === "" ? null : <p className="fold-note">{trouble}</p>}
          <Markdown text={text} />
        </div>
      </details>
    </li>
  );
}

interface SentMailProps {
  readonly i18n: I18n;
  readonly row: ToolRow;
  readonly mail: NonNullable<ToolRow["mail"]>;
  readonly denied: string | undefined;
  readonly slot: MailCardProps["slot"];
  readonly fold: FoldProps;
}

export function SentMail({ i18n, row, mail, denied, slot, fold }: SentMailProps) {
  const { result } = row;
  const failed = denied !== undefined || result?.isError === true;
  const state = failed ? "failed" : result !== null ? "completed" : row.cut === true ? undefined : "running";
  const kind = mail.watch ? "watch" : mail.agent ? "agent" : "to";
  const Icon = failed ? CircleX : CircleCheck;
  return (
    <MailCard
      slot={slot}
      fold={fold}
      title={i18n.t(`chat.mail.${kind}`, { name: mail.to ?? i18n.t("chat.mail.someone") })}
      text={mail.text}
      state={state}
      trouble={failed ? (denied ?? result?.text) : undefined}
      side={
        state === "running" ? (
          <LoaderCircle className="icon-sm tool-spin" />
        ) : state === undefined ? null : (
          <>
            <Icon className="icon-sm agent-state-ic" />
            <span className="mail-word">{i18n.t(failed ? "chat.mail.failed" : "chat.mail.sent")}</span>
          </>
        )
      }
    />
  );
}
