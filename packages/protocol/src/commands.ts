import { z } from "zod";
import { ErrorDetailSchema } from "./errors";

export const COMMAND_LIMITS = {
  count: 500,
  name: 120,
  description: 300,
  argumentHint: 200,
  aliases: 12,
} as const;

export const SlashCommandSchema = z.object({
  name: z.string().min(1).max(COMMAND_LIMITS.name),
  description: z.string().max(COMMAND_LIMITS.description),
  argumentHint: z.string().max(COMMAND_LIMITS.argumentHint),
  aliases: z.array(z.string().min(1).max(COMMAND_LIMITS.name)).max(COMMAND_LIMITS.aliases),
});
export type SlashCommand = z.infer<typeof SlashCommandSchema>;

export const ClaudeCommandsSchema = z.object({
  commands: z.array(SlashCommandSchema).max(COMMAND_LIMITS.count).nullable(),
  checkedAt: z.number().nullable(),
});
export type ClaudeCommands = z.infer<typeof ClaudeCommandsSchema>;

export const HUB_COMMANDS = ["update-claude", "clear", "resume"] as const;
export type HubCommand = (typeof HUB_COMMANDS)[number];

export const HUB_COMMAND_ALIASES: Readonly<Record<HubCommand, readonly string[]>> = {
  "update-claude": [],
  clear: ["reset", "new"],
  resume: [],
};

export const ClaudeUpdateResultSchema = z.object({
  state: z.enum(["current", "updated", "behind", "failed", "unreachable", "missing"]),
  from: z.string().nullable(),
  to: z.string().nullable(),
  message: z.string().nullable(),
  reason: ErrorDetailSchema.optional(),
});
export type ClaudeUpdateResult = z.infer<typeof ClaudeUpdateResultSchema>;

function firstLine(text: string): string {
  const line = text.split(/\r?\n/).find((part) => part.trim() !== "") ?? "";
  return line.trim();
}

function clip(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit - 1).trimEnd()}…` : text;
}

export function slashCommandsOf(raw: unknown): SlashCommand[] | null {
  if (!Array.isArray(raw)) {
    return null;
  }
  const found: SlashCommand[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null || found.length >= COMMAND_LIMITS.count) {
      continue;
    }
    const name: unknown = Reflect.get(entry, "name");
    if (typeof name !== "string" || name === "" || name.length > COMMAND_LIMITS.name || seen.has(name)) {
      continue;
    }
    const description: unknown = Reflect.get(entry, "description");
    const hint: unknown = Reflect.get(entry, "argumentHint");
    const aliases: unknown = Reflect.get(entry, "aliases");
    seen.add(name);
    found.push({
      name,
      description:
        typeof description === "string" ? clip(firstLine(description), COMMAND_LIMITS.description) : "",
      argumentHint: typeof hint === "string" ? clip(hint.trim(), COMMAND_LIMITS.argumentHint) : "",
      aliases: Array.isArray(aliases)
        ? aliases
            .filter(
              (alias): alias is string =>
                typeof alias === "string" && alias !== "" && alias.length <= COMMAND_LIMITS.name,
            )
            .slice(0, COMMAND_LIMITS.aliases)
        : [],
    });
  }
  return found;
}
