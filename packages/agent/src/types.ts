import type { Notification, Tweet } from "@open-x/shared";

export type SourceName = "trends" | "timeline" | "watchlist" | "mentions" | "topics" | "conversations";

/** A post seen by a collector, before any scoring. */
export interface ContentItem {
  tweet: Tweet;
  source: SourceName;
  collectedAt: string;
}

/** The subset of the daemon the agent uses; the CLI implements it with DaemonClient. */
export interface XGateway {
  timeline(count: number): Promise<Tweet[]>;
  search(query: string, count: number, sort: "top" | "latest"): Promise<Tweet[]>;
  notifications(count: number, mentionsOnly: boolean): Promise<Notification[]>;
  post(text: string): Promise<Tweet>;
  reply(tweetId: string, text: string): Promise<Tweet>;
}

export type PostCandidateStatus = "queued" | "published" | "skipped" | "expired" | "failed";

export interface PostCandidate {
  id: string;
  createdAt: string;
  status: PostCandidateStatus;
  draft: string;
  topic: string;
  angle: string;
  basedOn: string[];
  source: SourceName;
  scores: { relevance: number; originality: number; quality: number; duplication: number; final: number };
  reason: string;
  publishedUrl?: string;
  decidedAt?: string;
}

export type ReplyStatus = "pending" | "sent" | "skipped" | "failed";

export type ValueKind = "experience" | "technical" | "counterpoint" | "example" | "complement" | "question";

export interface ReplyOpportunity {
  postId: string;
  author: string;
  authorName: string;
  text: string;
  url: string;
  createdAt: string;
  source: SourceName;
  relevanceScore: number;
  valueScore: number;
  conversationScore: number;
  freshnessScore: number;
  relationshipScore: number;
  finalScore: number;
  valueKind: ValueKind;
  reason: string;
  suggestedReplies: string[];
  status: ReplyStatus;
  foundAt: string;
  decidedAt?: string;
  sentText?: string;
  sentUrl?: string;
}

export interface AuthorMemory {
  username: string;
  name: string;
  topics: string[];
  followedByMe: boolean | null;
  seenCount: number;
  interactionCount: number;
  firstSeenAt: string;
  lastSeenAt: string;
  lastInteractionAt: string | null;
  lastReplyAt: string | null;
  relationshipScore: number;
}

export type DecisionKind =
  | "trend-skipped" | "post-skipped" | "post-queued" | "post-published" | "post-expired"
  | "reply-skipped" | "reply-accepted" | "reply-sent" | "reply-dismissed" | "collector-failed";

/** One structured line per decision; reasons are short labels, never model reasoning. */
export interface Decision {
  at: string;
  kind: DecisionKind;
  subject: string;
  reason: string;
  score?: number;
  details?: Record<string, unknown>;
}
