import { z } from "zod";

export const ActorSchema = z.object({ handle: z.string(), name: z.string() }).strict();

export const MediaSchema = z.object({
  type: z.enum(["image", "video", "gif"]),
  url: z.string().url(),
  alt_text: z.string().optional()
}).strict();

export const MetricsSchema = z.object({
  likes: z.number().int().nonnegative(),
  reposts: z.number().int().nonnegative(),
  replies: z.number().int().nonnegative(),
  views: z.number().int().nonnegative()
}).strict();

export const TweetSchema = z.object({
  id: z.string().min(1),
  url: z.string().url(),
  author: ActorSchema,
  text: z.string(),
  created_at: z.string(),
  media: z.array(MediaSchema),
  metrics: MetricsSchema,
  in_reply_to: z.string().optional()
}).strict();

export type Tweet = z.infer<typeof TweetSchema>;

export const NotificationSchema = z.object({
  id: z.string().min(1),
  type: z.enum(["mention", "reply", "like", "repost", "follow", "quote"]),
  actor: ActorSchema,
  tweet: TweetSchema.optional(),
  created_at: z.string()
}).strict();

export type Notification = z.infer<typeof NotificationSchema>;
