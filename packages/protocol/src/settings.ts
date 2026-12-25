import { z } from "zod";

export const SETTINGS_TOPIC = "settings";

export const CHAT_WIDTHS = ["normal", "wide", "full"] as const;
export const ChatWidthSchema = z.enum(CHAT_WIDTHS);
export type ChatWidth = z.infer<typeof ChatWidthSchema>;

export const SEND_KEYS = ["ctrlEnter", "enter"] as const;
export const SendKeySchema = z.enum(SEND_KEYS);
export type SendKey = z.infer<typeof SendKeySchema>;

export const THEMES = ["system", "light", "dark"] as const;
export const ThemeSchema = z.enum(THEMES);
export type Theme = z.infer<typeof ThemeSchema>;

export const LANGUAGES = ["system", "en", "tr"] as const;
export const LanguageSchema = z.enum(LANGUAGES);
export type Language = z.infer<typeof LanguageSchema>;

export const FILE_MODES = ["folder", "message"] as const;
export const FileModeSchema = z.enum(FILE_MODES);
export type FileMode = z.infer<typeof FileModeSchema>;

export const IDEAS = ["on", "off"] as const;
export const IdeasSchema = z.enum(IDEAS);
export type Ideas = z.infer<typeof IdeasSchema>;

export const UserSettingsSchema = z.object({
  chatWidth: ChatWidthSchema.catch("normal"),
  sendKey: SendKeySchema.catch("ctrlEnter"),
  theme: ThemeSchema.catch("system"),
  language: LanguageSchema.catch("system"),
  fileMode: FileModeSchema.catch("folder"),
  ideas: IdeasSchema.catch("on"),
});
export type UserSettings = z.infer<typeof UserSettingsSchema>;

export const SettingsPatchSchema = z
  .strictObject({
    chatWidth: ChatWidthSchema.optional(),
    sendKey: SendKeySchema.optional(),
    theme: ThemeSchema.optional(),
    language: LanguageSchema.optional(),
    fileMode: FileModeSchema.optional(),
    ideas: IdeasSchema.optional(),
  })
  .refine((patch) => Object.keys(patch).length > 0, "change at least one setting");
export type SettingsPatch = z.infer<typeof SettingsPatchSchema>;

export const DEFAULT_SETTINGS: UserSettings = UserSettingsSchema.parse({});

export function readSettings(value: unknown): UserSettings {
  return UserSettingsSchema.parse(typeof value === "object" && value !== null ? value : {});
}
