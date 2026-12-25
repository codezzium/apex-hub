import { type I18n, Menu, type MenuItem } from "@apex-hub/web-kit";
import { Check, Copy, Ellipsis, GitBranch, type LucideIcon, Undo2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { copyWords } from "./file-links";

export type ForkFrom = { readonly messageId: string } | { readonly after: number };

export interface MessageActions {
  readonly onFork?: ((from?: ForkFrom) => void | Promise<void>) | undefined;
  readonly onRewind?: ((messageId: string, text: string) => void) | undefined;
}

const COPIED_MS = 1500;

function BarButton({
  label,
  icon: Icon,
  onClick,
}: {
  readonly label: string;
  readonly icon: LucideIcon;
  readonly onClick: () => void;
}) {
  return (
    <button type="button" className="msg-act" title={label} aria-label={label} onClick={onClick}>
      <Icon className="icon-sm" />
    </button>
  );
}

export function CopyWords({
  i18n,
  text,
  label,
}: {
  readonly i18n: I18n;
  readonly text: string;
  readonly label: string;
}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = (): void => {
    void copyWords(i18n, text).then((done) => {
      if (done) {
        clearTimeout(timer.current);
        setCopied(true);
        timer.current = setTimeout(() => setCopied(false), COPIED_MS);
      }
    });
  };
  return (
    <BarButton label={copied ? i18n.t("chat.copied") : label} icon={copied ? Check : Copy} onClick={copy} />
  );
}

export function AnswerActs({
  i18n,
  text,
  seq,
  onFork,
}: Pick<MessageActions, "onFork"> & {
  readonly i18n: I18n;
  readonly text: string | undefined;
  readonly seq: number;
}) {
  return (
    <>
      {text === undefined ? null : (
        <CopyWords i18n={i18n} text={text} label={i18n.t("chat.message.copyAnswer")} />
      )}
      {onFork === undefined ? null : (
        <BarButton
          label={i18n.t("chat.message.fork")}
          icon={GitBranch}
          onClick={() => void onFork({ after: seq })}
        />
      )}
    </>
  );
}

type MessageProps = MessageActions & {
  readonly i18n: I18n;
  readonly messageId: string;
  readonly text: string;
  readonly time: string | null;
};

function actsOf({ i18n, messageId, text, onFork, onRewind }: MessageProps) {
  return [
    ...(onFork === undefined
      ? []
      : [
          {
            key: "fork",
            label: i18n.t("chat.message.fork"),
            icon: GitBranch,
            onSelect: () => void onFork({ messageId }),
          },
        ]),
    ...(onRewind === undefined
      ? []
      : [
          {
            key: "rewind",
            label: i18n.t("chat.message.rewind"),
            icon: Undo2,
            onSelect: () => onRewind(messageId, text),
          },
        ]),
  ];
}

export function MessageBar(props: MessageProps) {
  const { i18n, text, time } = props;
  return (
    <div className="msg-bar">
      {time === null ? null : <time>{time}</time>}
      <CopyWords i18n={i18n} text={text} label={i18n.t("chat.message.copy")} />
      {actsOf(props).map(({ key, label, icon, onSelect }) => (
        <BarButton key={key} label={label} icon={icon} onClick={onSelect} />
      ))}
    </div>
  );
}

export function MessageMenu(props: MessageProps) {
  const { i18n, text, time } = props;
  const [opened, setOpened] = useState(false);
  const items: MenuItem[] = [
    {
      key: "copy",
      label: i18n.t("chat.message.copy"),
      icon: <Copy className="icon-sm" />,
      onSelect: () => void copyWords(i18n, text, true),
    },
    ...actsOf(props).map(({ icon: Icon, ...act }) => ({ ...act, icon: <Icon className="icon-sm" /> })),
  ];
  const look = "btn btn-ghost btn-icon msg-more";
  const label = i18n.t("chat.message.more");
  return opened ? (
    <Menu
      className={look}
      title={label}
      sections={[{ key: "message", ...(time === null ? {} : { title: time }), items }]}
      align="end"
      defaultOpen
    >
      <Ellipsis className="icon-sm" />
    </Menu>
  ) : (
    <button
      type="button"
      className={look}
      aria-label={label}
      aria-haspopup="menu"
      onClick={() => setOpened(true)}
    >
      <Ellipsis className="icon-sm" />
    </button>
  );
}
