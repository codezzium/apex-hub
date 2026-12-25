import {
  CHAT_WIDTHS,
  FILE_MODES,
  IDEAS,
  LANGUAGES,
  type Language,
  SEND_KEYS,
  type SettingsPatch,
  THEMES,
  type UserSettings,
} from "@apex-hub/protocol";
import { Dialog, type I18n, Radio, RadioGroup } from "@apex-hub/web-kit";
import { type ReactNode, useId } from "react";

function SettingRow<T extends string>({
  label,
  value,
  options,
  name,
  onPick,
  children,
}: {
  readonly label: string;
  readonly value: T;
  readonly options: readonly T[];
  readonly name: (option: T) => string;
  readonly onPick: (option: T) => void;
  readonly children?: ReactNode;
}) {
  const id = useId();
  return (
    <div className="settings-row">
      <span className="settings-label" id={id}>
        {label}
      </span>
      <RadioGroup
        className="seg"
        aria-labelledby={id}
        value={value}
        onValueChange={(picked) => {
          const next = options.find((option) => option === picked);
          if (next !== undefined && next !== value) {
            onPick(next);
          }
        }}
      >
        {options.map((option) => (
          <Radio key={option} value={option} look="plain" className="seg-opt">
            {name(option)}
          </Radio>
        ))}
      </RadioGroup>
      {children}
    </div>
  );
}

const LANGUAGE_NAMES: Readonly<Record<Exclude<Language, "system">, string>> = { en: "English", tr: "Türkçe" };

export function SettingsDialog({
  i18n,
  settings,
  onChange,
  onClose,
}: {
  readonly i18n: I18n;
  readonly settings: UserSettings;
  readonly onChange: (patch: SettingsPatch) => void;
  readonly onClose: () => void;
}) {
  return (
    <Dialog
      title={i18n.t("app.settings.title")}
      closeLabel={i18n.t("app.close")}
      onClose={onClose}
      className="settings"
    >
      <p className="settings-note">{i18n.t("app.settings.synced")}</p>
      <SettingRow
        label={i18n.t("app.settings.theme")}
        value={settings.theme}
        options={THEMES}
        name={(theme) => i18n.t(`app.settings.theme.${theme}`)}
        onPick={(theme) => onChange({ theme })}
      />
      <SettingRow
        label={i18n.t("app.settings.language")}
        value={settings.language}
        options={LANGUAGES}
        name={(language) =>
          language === "system" ? i18n.t("app.settings.language.system") : LANGUAGE_NAMES[language]
        }
        onPick={(language) => onChange({ language })}
      />
      <SettingRow
        label={i18n.t("app.settings.width")}
        value={settings.chatWidth}
        options={CHAT_WIDTHS}
        name={(width) => i18n.t(`app.settings.width.${width}`)}
        onPick={(chatWidth) => onChange({ chatWidth })}
      />
      <SettingRow
        label={i18n.t("app.settings.send")}
        value={settings.sendKey}
        options={SEND_KEYS}
        name={(key) => i18n.t(`app.settings.send.${key}`)}
        onPick={(sendKey) => onChange({ sendKey })}
      >
        <small className="settings-about">{i18n.t(`app.settings.send.about.${settings.sendKey}`)}</small>
      </SettingRow>
      <SettingRow
        label={i18n.t("app.settings.ideas")}
        value={settings.ideas}
        options={IDEAS}
        name={(ideas) => i18n.t(`app.settings.ideas.${ideas}`)}
        onPick={(ideas) => onChange({ ideas })}
      >
        <small className="settings-about">{i18n.t(`app.settings.ideas.about.${settings.ideas}`)}</small>
      </SettingRow>
      <SettingRow
        label={i18n.t("app.settings.files")}
        value={settings.fileMode}
        options={FILE_MODES}
        name={(mode) => i18n.t(`app.settings.files.${mode}`)}
        onPick={(fileMode) => onChange({ fileMode })}
      >
        <small className="settings-about">{i18n.t(`app.settings.files.about.${settings.fileMode}`)}</small>
      </SettingRow>
    </Dialog>
  );
}
