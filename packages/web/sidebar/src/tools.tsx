import { type I18n, MenuAt, type MenuItem, type MenuSection } from "@apex-hub/web-kit";
import {
  Archive,
  ArchiveRestore,
  Copy,
  FolderDown,
  Link,
  Mail,
  MailOpen,
  Pencil,
  Pin,
  PinOff,
  SquarePen,
  Trash2,
} from "lucide-react";
import { type ReactNode, useId } from "react";
import type { SidebarSession } from "./rows";
import { DEFAULT_VIEW, hides, isDefault, LAYOUTS, type ListView, type SidebarGroup, SORTS } from "./view";

export { orderAfter, watchGestures } from "./gestures";

export interface SidebarActions {
  readonly pin: (sessionId: string, pin: "all" | "folder" | null) => void;
  readonly rename: (sessionId: string, title: string) => void;
  readonly mark: (sessionId: string, unread: boolean) => void;
  readonly archive: (sessionIds: readonly string[], archived: boolean) => void;
  readonly remove: (sessionId: string) => void;
  readonly removeArchived: (group: SidebarGroup) => void;
  readonly copyLink: (sessionId: string) => void;
  readonly copyPath: (path: string) => void;
}

function Choices<T extends string>({
  i18n,
  name,
  choices,
  chosen,
  word,
  onChoose,
}: {
  readonly i18n: I18n;
  readonly name: string;
  readonly choices: readonly T[];
  readonly chosen: T;
  readonly word?: (choice: T) => string;
  readonly onChoose: (choice: T) => void;
}) {
  const id = useId();
  return choices.map((choice) => (
    <label key={choice} className="lview-opt">
      <input
        type="radio"
        className="radio"
        name={`${id}-${name}`}
        checked={choice === chosen}
        tabIndex={choice === chosen ? 0 : undefined}
        onChange={() => onChoose(choice)}
      />
      {word?.(choice) ?? i18n.t(`sidebar.form.${name}.${choice}`)}
    </label>
  ));
}

function Tick({
  label,
  on,
  onChange,
}: {
  readonly label: string;
  readonly on: boolean;
  readonly onChange: (on: boolean) => void;
}) {
  return (
    <label className="lview-opt">
      <input
        type="checkbox"
        className="checkbox"
        checked={on}
        onChange={(event) => onChange(event.target.checked)}
      />
      {label}
    </label>
  );
}

const SHOWN = ["all", "active", "archived"] as const;

export function ViewForm({
  i18n,
  view,
  machines,
  onView,
}: {
  readonly i18n: I18n;
  readonly view: ListView;
  readonly machines: readonly string[];
  readonly onView: (view: ListView) => void;
}) {
  const { t } = i18n;
  const change = (part: Partial<ListView>): void => onView({ ...view, ...part });
  return (
    <div className="lview-form">
      <fieldset>
        <legend>{t("sidebar.form.layout")}</legend>
        <Choices
          i18n={i18n}
          name="layout"
          choices={LAYOUTS}
          chosen={view.layout}
          onChoose={(layout) => change({ layout })}
        />
      </fieldset>
      <fieldset>
        <legend>{t("sidebar.form.sort")}</legend>
        <Choices
          i18n={i18n}
          name="sort"
          choices={SORTS}
          chosen={view.sort}
          onChoose={(sort) => change({ sort })}
        />
        <Tick
          label={t("sidebar.form.activeFirst")}
          on={view.activeFirst}
          onChange={(activeFirst) => change({ activeFirst })}
        />
      </fieldset>
      <fieldset>
        <legend>{t("sidebar.form.show")}</legend>
        <Choices
          i18n={i18n}
          name="show"
          choices={SHOWN}
          chosen={view.show}
          onChoose={(show) => change({ show })}
        />
        <Tick label={t("sidebar.form.unread")} on={view.unread} onChange={(unread) => change({ unread })} />
        <Tick
          label={t("sidebar.form.working")}
          on={view.working}
          onChange={(working) => change({ working })}
        />
      </fieldset>
      {machines.length < 2 ? null : (
        <fieldset>
          <legend>{t("sidebar.form.machine")}</legend>
          <Choices
            i18n={i18n}
            name="machine"
            choices={["", ...machines]}
            chosen={view.machine ?? ""}
            word={(machine) => (machine === "" ? t("sidebar.form.machine.all") : machine)}
            onChoose={(machine) => change({ machine: machine === "" ? null : machine })}
          />
        </fieldset>
      )}
      <button
        type="button"
        className="btn btn-outline"
        disabled={isDefault(view)}
        onClick={() => onView(DEFAULT_VIEW)}
      >
        {t("sidebar.form.reset")}
      </button>
    </div>
  );
}

export type MenuTarget =
  | { readonly kind: "row"; readonly session: SidebarSession }
  | { readonly kind: "folder"; readonly group: SidebarGroup };

function rowSections(
  i18n: I18n,
  { id, pin, unread, archived }: SidebarSession,
  actions: SidebarActions,
  onRename: (sessionId: string) => void,
): MenuSection[] {
  const item = (key: string, icon: ReactNode, onSelect: () => void): MenuItem => ({
    key,
    label: i18n.t(`sidebar.row.${key}`),
    icon,
    onSelect,
  });
  return [
    {
      key: "pin",
      items: [
        ...(pin === "folder"
          ? []
          : [item("pinFolder", <FolderDown className="icon-sm" />, () => actions.pin(id, "folder"))]),
        ...(pin === "all" ? [] : [item("pinTop", <Pin className="icon-sm" />, () => actions.pin(id, "all"))]),
        ...(pin === null ? [] : [item("unpin", <PinOff className="icon-sm" />, () => actions.pin(id, null))]),
      ],
    },
    {
      key: "session",
      items: [
        item("rename", <Pencil className="icon-sm" />, () => onRename(id)),
        unread
          ? item("read", <MailOpen className="icon-sm" />, () => actions.mark(id, false))
          : item("unread", <Mail className="icon-sm" />, () => actions.mark(id, true)),
        item("link", <Link className="icon-sm" />, () => actions.copyLink(id)),
        archived
          ? item("unarchive", <ArchiveRestore className="icon-sm" />, () => actions.archive([id], false))
          : item("archive", <Archive className="icon-sm" />, () => actions.archive([id], true)),
      ],
    },
    {
      key: "danger",
      items: [{ ...item("delete", <Trash2 className="icon-sm" />, () => actions.remove(id)), danger: true }],
    },
  ];
}

function folderSections(
  i18n: I18n,
  group: SidebarGroup,
  some: boolean,
  actions: SidebarActions,
  onNewIn: ((group: SidebarGroup) => void) | undefined,
): MenuSection[] {
  const active = group.sessions.filter(({ archived }) => !archived).map(({ id }) => id);
  const n = active.length;
  return [
    {
      key: "work",
      items: [
        ...(onNewIn === undefined || group.grantId === null
          ? []
          : [
              {
                key: "new",
                label: i18n.t("sidebar.folder.new"),
                icon: <SquarePen className="icon-sm" />,
                onSelect: () => onNewIn(group),
              },
            ]),
        {
          key: "path",
          label: i18n.t("sidebar.folder.path"),
          icon: <Copy className="icon-sm" />,
          onSelect: () => actions.copyPath(group.cwd),
        },
        ...(n === 0
          ? []
          : [
              {
                key: "archive",
                label: some
                  ? i18n.t(`sidebar.folder.archiveShown.${n === 1 ? "one" : "other"}`, { n })
                  : i18n.t("sidebar.folder.archive"),
                icon: <Archive className="icon-sm" />,
                onSelect: () => actions.archive(active, true),
              },
            ]),
      ],
    },
    {
      key: "danger",
      items: [
        {
          key: "delete",
          label: i18n.t("sidebar.folder.deleteArchived"),
          icon: <Trash2 className="icon-sm" />,
          danger: true,
          onSelect: () => actions.removeArchived(group),
        },
      ],
    },
  ];
}

export function SideMenu({
  i18n,
  anchor,
  target,
  view,
  searching,
  actions,
  onNewIn,
  onRename,
  onClose,
}: {
  readonly i18n: I18n;
  readonly anchor: DOMRect;
  readonly target: MenuTarget;
  readonly view: ListView;
  readonly searching: boolean;
  readonly actions: SidebarActions;
  readonly onNewIn?: ((group: SidebarGroup) => void) | undefined;
  readonly onRename: (sessionId: string) => void;
  readonly onClose: () => void;
}) {
  return (
    <MenuAt
      anchor={anchor}
      sections={
        target.kind === "row"
          ? rowSections(i18n, target.session, actions, onRename)
          : folderSections(i18n, target.group, searching || hides(view), actions, onNewIn)
      }
      onClose={onClose}
    />
  );
}
