import { readSettings, SETTINGS_TOPIC, type SettingsPatch, type UserSettings } from "@apex-hub/protocol";
import type { SyncClient } from "@apex-hub/web-sync";
import { useCallback, useEffect, useRef, useState } from "react";

export interface SettingsSource {
  load(): Promise<UserSettings>;
  change(patch: SettingsPatch): Promise<UserSettings>;
  watch(onChange: () => void): () => void;
}

export function settingsSource(
  sync: Pick<SyncClient, "request" | "subscribe">,
  newId: () => string,
): SettingsSource {
  return {
    load: async () =>
      readSettings(await sync.request("identity.settings", {}, { patient: true, resend: true })),
    change: async (patch) =>
      readSettings(
        await sync.request("identity.changeSettings", patch, { opId: newId(), resend: true, patient: true }),
      ),
    watch(onChange) {
      return sync.subscribe(SETTINGS_TOPIC, {
        after: () => undefined,
        behind: () => undefined,
        head: () => false,
        event: (kind) => {
          if (kind === "changed") {
            onChange();
          }
        },
      });
    },
  };
}

export function mergeSettings(current: UserSettings, patch: SettingsPatch): UserSettings {
  return readSettings({
    ...current,
    ...Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)),
  });
}

export interface SettingsState {
  readonly settings: UserSettings;
  change(patch: SettingsPatch): void;
}

export function useSettings(
  source: SettingsSource | undefined,
  initial: UserSettings,
  live: boolean,
  fail: (error: unknown) => void,
): SettingsState {
  const [settings, setSettings] = useState(initial);
  const writing = useRef(0);
  const reload = useCallback(() => {
    source?.load().then((next) => {
      if (writing.current === 0) {
        setSettings(next);
      }
    }, fail);
  }, [source, fail]);
  useEffect(() => {
    if (source === undefined || !live) {
      return;
    }
    return source.watch(reload);
  }, [source, live, reload]);
  const change = useCallback(
    (patch: SettingsPatch) => {
      setSettings((current) => mergeSettings(current, patch));
      if (source === undefined) {
        return;
      }
      writing.current += 1;
      source.change(patch).then(
        (next) => {
          writing.current -= 1;
          if (writing.current === 0) {
            setSettings(next);
          }
        },
        (error: unknown) => {
          writing.current -= 1;
          fail(error);
          if (writing.current === 0) {
            reload();
          }
        },
      );
    },
    [source, fail, reload],
  );
  return { settings, change };
}
