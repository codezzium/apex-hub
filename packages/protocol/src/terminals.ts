import { z } from "zod";

export const TERMINAL_ID = /^[A-Za-z0-9_-]{8,64}$/;
export const TERMINAL_COLS_MAX = 1000;
export const TERMINAL_ROWS_MAX = 500;
export const TERMINALS_EACH = 16;
export const TERMINAL_INPUT_BYTES = 64 * 1024;

const Color = z.string().regex(/^#[0-9a-f]{6}$/i);
const Cols = z.number().int().min(2).max(TERMINAL_COLS_MAX);
const Rows = z.number().int().min(1).max(TERMINAL_ROWS_MAX);

export const TerminalLookSchema = z.object({
  dark: z.boolean(),
  foreground: Color,
  background: Color,
  cursor: Color,
});
export type TerminalLook = Readonly<z.infer<typeof TerminalLookSchema>>;

export const TerminalSizeSchema = z.object({ cols: Cols, rows: Rows });
export type TerminalFit = Readonly<z.infer<typeof TerminalSizeSchema>>;

export const TerminalSchema = z.object({
  id: z.string(),
  grantId: z.string(),
  machineName: z.string(),
  home: z.string(),
  cwd: z.string(),
  name: z.string().nullable(),
  busy: z.boolean(),
  kept: z.boolean(),
  createdAt: z.number(),
});
export type TerminalSummary = Readonly<z.infer<typeof TerminalSchema>>;

export const TerminalsSchema = z.object({ items: z.array(TerminalSchema) });
export const TerminalClosedSchema = z.object({ busy: z.string().nullable() });
export type TerminalClosed = Readonly<z.infer<typeof TerminalClosedSchema>>;

export const TerminalSaySchema = z.discriminatedUnion("t", [
  z.object({ t: z.literal("hi"), cols: Cols, rows: Rows, take: z.boolean(), look: TerminalLookSchema }),
  z.object({ t: z.literal("size"), cols: Cols, rows: Rows, take: z.boolean() }),
  z.object({ t: z.literal("ack"), n: z.number().int().min(0) }),
  z.object({ t: z.literal("look"), look: TerminalLookSchema }),
  z.object({ t: z.literal("ping") }),
]);
export type TerminalSay = Readonly<z.infer<typeof TerminalSaySchema>>;

export const TERMINAL_ENDS = ["exited", "gone", "closed"] as const;
export type TerminalEnd = (typeof TERMINAL_ENDS)[number];

export const TerminalToldSchema = z.discriminatedUnion("t", [
  z.object({ t: z.literal("snap"), cols: Cols, rows: Rows, data: z.string() }),
  z.object({ t: z.literal("size"), cols: Cols, rows: Rows }),
  z.object({ t: z.literal("pong") }),
  z.object({
    t: z.literal("info"),
    name: z.string().nullable(),
    busy: z.boolean(),
    cwd: z.string(),
    up: z.boolean(),
    kept: z.boolean(),
  }),
  z.object({
    t: z.literal("end"),
    how: z.enum(TERMINAL_ENDS),
    code: z.number().nullable(),
    quick: z.boolean(),
  }),
]);
export type TerminalTold = Readonly<z.infer<typeof TerminalToldSchema>>;

export function readTerminalTold(raw: string): TerminalTold | null {
  try {
    const parsed = TerminalToldSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function readTerminalSay(raw: string): TerminalSay | null {
  try {
    const parsed = TerminalSaySchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export const terminalSocketPath = (id: string): string => `/ws/terminals/${id}`;
