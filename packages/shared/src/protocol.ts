import { z } from "zod";
import { ErrorInfoSchema } from "./errors.js";
import { NotificationSchema, TweetSchema } from "./domain.js";

export const PROTOCOL_VERSION = 2;
export const MAX_MEDIA_FILES = 4;
export const MAX_MEDIA_BYTES = 512 * 1024 * 1024;

const CommandBaseSchema = z.object({ id: z.string().uuid() });
const WriteInputSchema = z.object({
  text: z.string().min(1),
  mediaPaths: z.array(z.string()).max(MAX_MEDIA_FILES),
  dryRun: z.boolean().default(false)
});

export const ClientCommandSchema = z.discriminatedUnion("type", [
  CommandBaseSchema.extend({ type: z.literal("status") }).strict(),
  CommandBaseSchema.extend({ type: z.literal("timeline"), count: z.number().int().min(1).max(100) }).strict(),
  CommandBaseSchema.extend({
    type: z.literal("notifications"), count: z.number().int().min(1).max(100), mentionsOnly: z.boolean()
  }).strict(),
  CommandBaseSchema.extend({
    type: z.literal("search"), query: z.string().trim().min(1).max(500), count: z.number().int().min(1).max(100), sort: z.enum(["top", "latest"])
  }).strict(),
  CommandBaseSchema.extend({ type: z.literal("post") }).merge(WriteInputSchema).strict(),
  CommandBaseSchema.extend({ type: z.literal("reply"), tweetId: z.string().min(1) }).merge(WriteInputSchema).strict(),
  CommandBaseSchema.extend({ type: z.literal("notify"), text: z.string().min(1).max(2000) }).strict()
]);

export type ClientCommand = z.infer<typeof ClientCommandSchema>;
export type Command = ClientCommand;

export const ResultDataSchema = z.union([
  z.object({ status: z.object({ browserRunning: z.boolean(), loggedIn: z.boolean().nullable(), headless: z.boolean() }).strict() }).strict(),
  z.object({ tweets: z.array(TweetSchema) }).strict(),
  z.object({ notifications: z.array(NotificationSchema) }).strict(),
  z.object({ tweet: TweetSchema }).strict(),
  z.object({ validated: z.literal(true) }).strict(),
  z.object({ delivered: z.literal(true) }).strict()
]);

export const ResultSchema = z.discriminatedUnion("ok", [
  z.object({ id: z.string().uuid(), ok: z.literal(true), data: ResultDataSchema }).strict(),
  z.object({ id: z.string().uuid(), ok: z.literal(false), error: ErrorInfoSchema }).strict()
]);
export type Result = z.infer<typeof ResultSchema>;

export const EnvelopeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("hello"), version: z.literal(PROTOCOL_VERSION), role: z.literal("client"), token: z.string().min(1) }).strict(),
  z.object({ kind: z.literal("client-command"), version: z.literal(PROTOCOL_VERSION), command: ClientCommandSchema }).strict(),
  z.object({ kind: z.literal("result"), version: z.literal(PROTOCOL_VERSION), result: ResultSchema }).strict()
]);
export type Envelope = z.infer<typeof EnvelopeSchema>;
