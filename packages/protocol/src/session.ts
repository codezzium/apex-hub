import { z } from "zod";
import { ErrorDetailSchema } from "./errors";
import { OutsideSeenSchema } from "./outside";
import { FileModeSchema } from "./settings";

export const SESSION_STATUSES = [
  "starting",
  "ready",
  "busy",
  "background",
  "waiting_answer",
  "limited",
  "stopped",
  "failed",
  "offline",
  "message_waiting",
] as const;

export const SEND_TEXT_LIMIT = 1_000_000;

export const PERMISSION_MODES = [
  "default",
  "acceptEdits",
  "plan",
  "bypassPermissions",
  "dontAsk",
  "auto",
  "manual",
] as const;
export type PermissionMode = (typeof PERMISSION_MODES)[number];

export const QUESTION_TOOL = "AskUserQuestion";
export const PLAN_TOOL = "ExitPlanMode";
export const FORM_TOOL = "mcp:elicitation";

export const PLAN_MODES = ["auto", "acceptEdits", "default"] as const;
export type PlanMode = (typeof PLAN_MODES)[number];

export const ANSWER_LIMITS = {
  entries: 20,
  questionChars: 20_000,
  chars: 20_000,
  messageChars: 20_000,
} as const;

export const QuestionAnswersSchema = z
  .record(z.string().min(1).max(ANSWER_LIMITS.questionChars), z.string().max(ANSWER_LIMITS.chars))
  .refine(
    (answers) => Object.keys(answers).length <= ANSWER_LIMITS.entries,
    `at most ${ANSWER_LIMITS.entries} questions can be answered at once`,
  );
export type QuestionAnswers = Readonly<z.infer<typeof QuestionAnswersSchema>>;

export const SessionStatusSchema = z.enum(SESSION_STATUSES);
export type SessionStatus = z.infer<typeof SessionStatusSchema>;

const Seq = z.number().int().min(0);

export const SessionItemSchema = z.object({
  seq: Seq,
  ts: z.number(),
  runId: z.string().nullable(),
  stream: z.enum(["out", "err", "hub"]),
  kind: z.string(),
  subtype: z.string().nullable(),
  lane: z.enum(["main", "sub"]),
  visible: z.boolean(),
  opId: z.string().nullable(),
  payload: z.string(),
});
export type SessionItem = z.infer<typeof SessionItemSchema>;

export const SessionWindowSchema = z.object({
  items: z.array(SessionItemSchema),
  olderSeq: Seq.nullable(),
});
export type SessionWindow = z.infer<typeof SessionWindowSchema>;

export const PROMPT_ABOVE_CHARS = 2000;

export const PromptAboveSchema = z.object({
  prompt: z.object({ seq: Seq, text: z.string() }).nullable(),
});
export type PromptAbove = z.infer<typeof PromptAboveSchema>["prompt"];

export const SessionEventsSchema = z.object({ items: z.array(SessionItemSchema) });
export type SessionEvents = z.infer<typeof SessionEventsSchema>;

export const SessionPartialSchema = z.object({
  items: z.array(
    z.object({ message: z.string().min(1).max(200), index: z.number().int().min(0), text: z.string() }),
  ),
});
export type SessionPartial = z.infer<typeof SessionPartialSchema>;

export const QuickQuestionSchema = z.object({ question: z.string(), choices: z.array(z.string()) });
export type QuickQuestion = z.infer<typeof QuickQuestionSchema>;

export const PendingRequestSchema = z.object({
  requestId: z.string(),
  subtype: z.string(),
  toolName: z.string().nullable(),
  input: z.unknown(),
  about: z.string().optional(),
  quick: QuickQuestionSchema.optional(),
});
export type PendingRequestWire = z.infer<typeof PendingRequestSchema>;

export const BackgroundTaskSchema = z.object({
  taskId: z.string(),
  type: z.string(),
  description: z.string(),
  toolUseId: z.string().nullable(),
  parentTaskId: z.string().nullable(),
  owned: z.boolean(),
  subagentType: z.string().nullable(),
  startedAt: z.number().nullable(),
  waiting: z.boolean(),
});
export type BackgroundTaskWire = z.infer<typeof BackgroundTaskSchema>;

export const ContextCategorySchema = z.object({
  id: z.string(),
  name: z.string(),
  tokens: z.number(),
  kind: z.string(),
});

export const ContextUsageSchema = z.object({
  used: z.number(),
  max: z.number(),
  percent: z.number(),
  categories: z.array(ContextCategorySchema),
  model: z.string().optional(),
  memory: z.array(z.object({ path: z.string(), tokens: z.number() })).optional(),
});
export type ContextUsage = z.infer<typeof ContextUsageSchema>;

export const SessionStateSchema = z.object({
  sessionId: z.string(),
  status: SessionStatusSchema,
  looping: z.boolean(),
  background: z.boolean(),
  model: z.string().nullable(),
  permissionMode: z.string(),
  effort: z.string().nullable(),
  appliedModel: z.string().nullable().default(null),
  appliedEffort: z.string().nullable().default(null),
  ultracode: z.boolean().default(false),
  ultracodeAvailable: z.boolean().nullable().default(null),
  accountMode: z.string().default("auto"),
  fileMode: FileModeSchema.nullable().default(null),
  activeAccountId: z.string().nullable().default(null),
  modelsAt: z.number().nullable().optional(),
  headSeq: Seq,
  pending: z.array(PendingRequestSchema),
  tasks: z.array(BackgroundTaskSchema).default([]),
  compacting: z.boolean().default(false),
  mcp: z.array(z.object({ name: z.string(), state: z.enum(["failed", "needs-auth"]) })).default([]),
  context: ContextUsageSchema.nullable().default(null),
  lastActivityAt: z.number(),
  contentSeq: Seq.default(0),
  readSeq: Seq.default(0),
  marked: z.boolean().default(false),
  asked: z.string().default(""),
  said: z.string().default(""),
  updatedAt: z.number().optional(),
  problem: ErrorDetailSchema.optional(),
  outside: OutsideSeenSchema.optional(),
});
export type SessionStateWire = z.infer<typeof SessionStateSchema>;

export const FoundMessageSchema = z.object({
  sessionId: z.string(),
  seq: Seq,
  at: z.number(),
  role: z.enum(["user", "claude"]),
  title: z.string(),
  spaceId: z.string(),
  machine: z.string(),
  cwd: z.string(),
  archived: z.boolean(),
  parts: z.array(z.object({ text: z.string(), hit: z.boolean() })),
});
export type FoundMessage = z.infer<typeof FoundMessageSchema>;

export const FoundMessagesSchema = z.object({
  hits: z.array(FoundMessageSchema),
  more: z.boolean(),
  behind: z.boolean(),
});
export type FoundMessages = z.infer<typeof FoundMessagesSchema>;

export const ModelChoiceSchema = z.object({
  value: z.string(),
  resolved: z.string().nullable(),
  label: z.string(),
  efforts: z.array(z.string()),
});
export type ModelChoice = z.infer<typeof ModelChoiceSchema>;

export const ModelCatalogSchema = z.object({ models: z.array(ModelChoiceSchema) });
export type ModelCatalog = z.infer<typeof ModelCatalogSchema>;

export const SessionSummarySchema = z.object({
  id: z.string(),
  grantId: z.string(),
  spaceId: z.string(),
  machineName: z.string(),
  cwd: z.string(),
  title: z.string(),
  createdAt: z.number(),
  updatedAt: z.number(),
  archived: z.boolean(),
  pinnedAt: z.number().nullable().default(null),
  pinnedInFolder: z.boolean().default(false),
  readOnly: z.boolean(),
  state: SessionStateSchema.nullable(),
});
export type SessionSummary = z.infer<typeof SessionSummarySchema>;

export const ForkedSchema = z.object({ session: SessionSummarySchema, text: z.string().nullable() });
export type Forked = z.infer<typeof ForkedSchema>;

export const OptionsResultSchema = SessionSummarySchema.extend({ later: ErrorDetailSchema.optional() });
export type OptionsResult = z.infer<typeof OptionsResultSchema>;

export const TakenBackSchema = z.object({
  opIds: z.array(z.string()),
  text: z.string().optional(),
  unreached: ErrorDetailSchema.optional(),
});
export type TakenBack = z.infer<typeof TakenBackSchema>;

export const StopResultSchema = TakenBackSchema.extend({ failed: ErrorDetailSchema.optional() });
export type StopResult = z.infer<typeof StopResultSchema>;

export const SessionListSchema = z.array(SessionSummarySchema);

export const MANY_SESSIONS = 1000;
export const ManyResultSchema = z.object({
  done: z.array(z.string()),
  problem: ErrorDetailSchema.optional(),
});
export type ManyResult = z.infer<typeof ManyResultSchema>;

export const SidebarRemoveSchema = z.object({ sessionId: z.string() });

export const GrantSummarySchema = z.object({
  id: z.string(),
  spaceId: z.string(),
  machineName: z.string(),
  osUser: z.string(),
  claudeVersion: z.string().nullable().optional(),
  checkedAt: z.number().nullable().optional(),
  problem: ErrorDetailSchema.optional(),
});
export type GrantSummary = z.infer<typeof GrantSummarySchema>;

export const GrantListSchema = z.array(GrantSummarySchema);

export const FolderListingSchema = z.object({
  home: z.string(),
  status: z.enum(["ok", "moved", "denied", "missing"]),
  path: z.string(),
  folders: z.array(z.string()),
  total: z.number(),
});
export type FolderListing = z.infer<typeof FolderListingSchema>;

export const SendResultSchema = z.object({ seq: Seq });

export function sessionTopic(sessionId: string): string {
  return `s:${sessionId}`;
}
