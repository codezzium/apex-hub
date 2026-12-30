import { z } from "zod";

export const PastConversationSchema = z.object({
  id: z.uuid(),
  title: z.string(),
  asked: z.string(),
  folder: z.string(),
  startedIn: z.string().nullable(),
  bytes: z.number().nonnegative(),
  at: z.number(),
  sessionId: z.string().nullable(),
  elsewhere: z.string().nullable().default(null),
});
export type PastConversation = z.infer<typeof PastConversationSchema>;

export const PastConversationsSchema = z.object({
  conversations: z.array(PastConversationSchema),
  older: z.number().int().nonnegative(),
  lost: z.number().int().nonnegative(),
});
export type PastConversations = z.infer<typeof PastConversationsSchema>;

export interface BroughtNotice {
  readonly messages: number;
  readonly from: number;
  readonly to: number;
  readonly older: boolean;
}
