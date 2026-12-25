import { z } from "zod";
import { WireErrorSchema } from "./errors";
import { OP_NAME_PATTERN, TOPIC_PATTERN } from "./names";
import { RealmSchema } from "./principal";

export const PROTOCOL_VERSION = 1;
export const PROTOCOL_RANGE: readonly [number, number] = [1, 1];

const Seq = z.number().int().min(0);
const Version = z.number().int().min(1);
const TopicSchema = z.string().regex(TOPIC_PATTERN);
const OpNameSchema = z.string().regex(OP_NAME_PATTERN);
const OpIdSchema = z.string().min(1).max(128);
const RequestIdSchema = z.number().int().min(1);

const SubscriptionSchema = z.object({
  topic: TopicSchema,
  after: Seq.optional(),
});

export const ClientFrameSchema = z.discriminatedUnion("t", [
  z.object({
    t: z.literal("hello"),
    proto: z.tuple([Version, Version]).refine(([min, max]) => min <= max, "min above max"),
    build: z.string().min(1).max(64),
    subs: z.array(SubscriptionSchema).max(256),
  }),
  z.object({
    t: z.literal("req"),
    id: RequestIdSchema,
    op: OpNameSchema,
    args: z.unknown(),
    opId: OpIdSchema.optional(),
  }),
  z.object({ t: z.literal("sub"), topic: TopicSchema, after: Seq.optional() }),
  z.object({ t: z.literal("unsub"), topic: TopicSchema }),
  z.object({ t: z.literal("pause") }),
  z.object({ t: z.literal("focus"), on: z.boolean() }),
  z.object({ t: z.literal("resume"), subs: z.array(SubscriptionSchema).max(256) }),
]);
export type ClientFrame = z.infer<typeof ClientFrameSchema>;

const ResultFrameSchema = z.discriminatedUnion("ok", [
  z.object({ t: z.literal("res"), id: RequestIdSchema, ok: z.literal(true), data: z.unknown() }),
  z.object({ t: z.literal("res"), id: RequestIdSchema, ok: z.literal(false), err: WireErrorSchema }),
]);

export const HubFrameSchema = z.discriminatedUnion("t", [
  z.object({
    t: z.literal("welcome"),
    proto: Version,
    bootId: z.string().min(1).max(64),
    me: z.object({ realm: RealmSchema, id: z.string().min(1), locale: z.string().min(2).max(16) }),
    heads: z.record(TopicSchema, Seq),
  }),
  ResultFrameSchema,
  z.object({ t: z.literal("ev"), topic: TopicSchema, kind: z.string().min(1).max(64), data: z.unknown() }),
  z.object({ t: z.literal("behind"), topic: TopicSchema, head: Seq }),
  z.object({ t: z.literal("reload") }),
]);
export type HubFrame = z.infer<typeof HubFrameSchema>;

export function negotiateProtocol(
  client: readonly [number, number],
  hub: readonly [number, number] = PROTOCOL_RANGE,
): number | null {
  const high = Math.min(client[1], hub[1]);
  const low = Math.max(client[0], hub[0]);
  return high >= low ? high : null;
}

export function parseClientFrame(raw: string): ClientFrame | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = ClientFrameSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function parseHubFrame(raw: string): HubFrame | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = HubFrameSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
