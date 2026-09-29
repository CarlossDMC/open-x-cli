import type { Config, DiscordEmbed } from "@open-x/daemon";
import { collect } from "./collectors/index.js";
import type { Llm } from "./llm.js";
import type { DecisionLog } from "./log.js";
import { POST_SOURCES, runPostPipeline, selectPostItems } from "./posts/pipeline.js";
import { publishDue, type PublishOutcome } from "./posts/publisher.js";
import type { PromptContext } from "./prompt.js";
import { knownAuthors, observeAuthors } from "./relationships/authors.js";
import { REPLY_SOURCES, runReplyPipeline, selectReplyItems } from "./replies/pipeline.js";
import { classifyItems } from "./scoring/classify.js";
import type { AgentStore } from "./store.js";
import type { PostCandidate, ReplyOpportunity, SourceName, XGateway } from "./types.js";

export type Flow = "posts" | "replies";

/** Read order for a cycle: sources that matter to replies first, then the broader ones. */
const SOURCE_ORDER: SourceName[] = ["mentions", "conversations", "watchlist", "trends", "topics", "timeline"];

export interface CycleDeps {
  x: XGateway;
  llm: Llm;
  store: AgentStore;
  log: DecisionLog;
  config: Config;
  now: Date;
  notify?: (embed: DiscordEmbed) => Promise<void>;
}

export interface CycleSummary {
  collected: number;
  queuedPosts: PostCandidate[];
  publish: PublishOutcome | null;
  replyOpportunities: ReplyOpportunity[];
}

/** The account's handle from config, or learned from URLs of posts and replies it published. */
export async function ownHandle(config: Config, store: AgentStore): Promise<string> {
  if (config.agent.handle) return config.agent.handle.replace(/^@/, "");
  const urls = [...(await store.loadPosts()).map((post) => post.publishedUrl), ...(await store.loadReplies()).map((entry) => entry.sentUrl)];
  for (const url of urls) {
    const handle = url?.match(/x\.com\/(\w+)\/status\//)?.[1];
    if (handle && handle !== "i") return handle;
  }
  return "";
}

export function cycleSources(flows: Flow[]): SourceName[] {
  const wanted = new Set<SourceName>([...(flows.includes("posts") ? POST_SOURCES : []), ...(flows.includes("replies") ? REPLY_SOURCES : [])]);
  return SOURCE_ORDER.filter((source) => wanted.has(source));
}

function replyEmbed(entry: ReplyOpportunity, now: Date): DiscordEmbed {
  return {
    title: `Reply opportunity — ${Math.round(entry.finalScore * 100)}/100 · @${entry.author}`,
    description: entry.text.slice(0, 1500),
    url: entry.url,
    color: 0x1d9bf0,
    fields: [
      { name: "motivo", value: `${entry.reason} (${entry.valueKind})`.slice(0, 1024) },
      ...entry.suggestedReplies.map((reply, index) => ({ name: `sugestão ${index + 1}`, value: reply.slice(0, 1024) })),
      { name: "aprovar", value: `\`x replies send ${entry.postId} --suggestion 1\`` }
    ],
    timestamp: now.toISOString()
  };
}

function postEmbed(candidate: PostCandidate, status: "queued" | "published" | "dry-run", now: Date): DiscordEmbed {
  const titles = { queued: "post na fila editorial", published: "post publicado", "dry-run": "post seria publicado (dry-run)" };
  return {
    title: `${titles[status]} — ${Math.round(candidate.scores.final * 100)}/100`,
    description: candidate.draft,
    ...(candidate.publishedUrl ? { url: candidate.publishedUrl } : {}),
    color: status === "published" ? 0x2ecc71 : 0xf1c40f,
    fields: [
      { name: "assunto", value: candidate.topic.slice(0, 256), inline: true },
      { name: "ângulo", value: candidate.angle.slice(0, 1024) },
      { name: "baseado em", value: candidate.basedOn.join("\n").slice(0, 1024) }
    ],
    timestamp: now.toISOString()
  };
}

/** One agent cycle: collect once, run the requested flows, publish from the editorial queue when due. */
export async function runCycle(deps: CycleDeps, options: { flows: Flow[]; dryRun: boolean; personality: string }): Promise<CycleSummary> {
  const { config, store, log, now } = deps;
  const flows = options.flows.filter((flow) => (flow === "posts" ? config.agent.posts.enabled : config.agent.replies.enabled));
  const authors = await store.loadAuthors();
  const items = await collect(deps.x, {
    sources: cycleSources(flows),
    agent: config.agent,
    ownHandle: await ownHandle(config, store),
    knownAuthors: knownAuthors(authors, 16),
    now
  }, log);
  const context: PromptContext = { personality: options.personality, agent: config.agent, now };
  const pipeline = { llm: deps.llm, store, log, agent: config.agent, context, now };
  const summary: CycleSummary = { collected: items.length, queuedPosts: [], publish: null, replyOpportunities: [] };
  const notify = async (embed: DiscordEmbed): Promise<void> => {
    await deps.notify?.(embed).catch((error: unknown) => process.stderr.write(`discord notification failed: ${error instanceof Error ? error.message : String(error)}\n`));
  };

  // Both flows share one classification call over the union of what each still needs to evaluate.
  const postItems = flows.includes("posts") ? await selectPostItems(pipeline, items) : [];
  const replyItems = flows.includes("replies") ? await selectReplyItems(pipeline, items) : [];
  const toClassify = [...new Map([...postItems, ...replyItems].map((item) => [item.tweet.id, item])).values()];
  const classified = await classifyItems(deps.llm, toClassify, context);

  if (flows.includes("posts")) {
    summary.queuedPosts = await runPostPipeline(pipeline, postItems, classified);
    for (const candidate of summary.queuedPosts) await notify(postEmbed(candidate, "queued", now));
    summary.publish = await publishDue({ x: deps.x, store, log, agent: config.agent, now, dryRun: options.dryRun });
    if (summary.publish.status === "published" || summary.publish.status === "dry-run") await notify(postEmbed(summary.publish.candidate, summary.publish.status, now));
  }
  if (flows.includes("replies")) {
    const result = await runReplyPipeline(pipeline, replyItems, classified, items, authors);
    summary.replyOpportunities = result.accepted;
    await store.saveAuthors(result.authors);
    for (const entry of result.accepted) await notify(replyEmbed(entry, now));
  } else if (items.length > 0) {
    await store.saveAuthors(observeAuthors(authors, items, now));
  }
  return summary;
}
