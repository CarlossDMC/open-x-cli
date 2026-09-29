import type { Command } from "commander";
import {
  AgentStore, chooseReplyText, summarizeUsage, ClaudeCliLlm, decisionLog, formatDecision, listOpportunities, publishCandidate, regenerateSuggestions,
  renderOpportunity, renderOpportunityLine, runCycle, sendReply, skipCandidate, skipOpportunity,
  type Flow, type PostCandidate, type XGateway
} from "@open-x/agent";
import { DiscordNotifier, ensureToken, loadConfig, type Config } from "@open-x/daemon";
import type { Result, Tweet } from "@open-x/shared";
import { DaemonClient, type CommandInput } from "./client.js";

/** Agent reads wait behind the daemon's rate limiter, so they get a longer timeout than interactive commands. */
const AGENT_TIMEOUT_MS = 5 * 60_000;

function unwrap(result: Result): Extract<Result, { ok: true }>["data"] {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.data;
}

export function daemonGateway(client: DaemonClient): XGateway {
  const run = async (command: CommandInput) => unwrap(await client.command(command));
  const tweets = (data: Awaited<ReturnType<typeof run>>): Tweet[] => ("tweets" in data ? data.tweets : []);
  const tweet = (data: Awaited<ReturnType<typeof run>>): Tweet => {
    if (!("tweet" in data)) throw new Error("The daemon did not return the published tweet");
    return data.tweet;
  };
  return {
    timeline: async (count) => tweets(await run({ type: "timeline", count })),
    search: async (query, count, sort) => tweets(await run({ type: "search", query, count, sort })),
    notifications: async (count, mentionsOnly) => {
      const data = await run({ type: "notifications", count, mentionsOnly });
      return "notifications" in data ? data.notifications : [];
    },
    post: async (text) => tweet(await run({ type: "post", text, mediaPaths: [], dryRun: false })),
    reply: async (tweetId, text) => tweet(await run({ type: "reply", tweetId, text, mediaPaths: [], dryRun: false }))
  };
}

interface Runtime {
  config: Config;
  store: AgentStore;
  client: DaemonClient;
  x: XGateway;
  log: ReturnType<typeof decisionLog>;
}

async function runtime(): Promise<Runtime> {
  await ensureToken();
  const config = await loadConfig();
  const store = new AgentStore();
  const client = new DaemonClient({ port: config.port, token: config.token, timeoutMs: AGENT_TIMEOUT_MS });
  return { config, store, client, x: daemonGateway(client), log: decisionLog(store) };
}

/** Classification runs on agent.classifyModel; writing (drafts, suggestions) on AUTOPOST_MODEL or agent.model. */
function llm(config: Config, store = new AgentStore()): ClaudeCliLlm {
  const writeModel = process.env.AUTOPOST_MODEL || config.agent.model;
  return new ClaudeCliLlm({
    ...(writeModel ? { model: writeModel } : {}),
    modelFor: (label) => (label === "classify" ? config.agent.classifyModel || undefined : undefined),
    onUsage: (usage) => store.appendUsage(usage)
  });
}

const print = (value: string): void => { process.stdout.write(`${value}\n`); };

function renderPost(post: PostCandidate): string {
  return `${Math.round(post.scores.final * 100).toString().padStart(3)}  ${post.id}  [${post.status}]  ${post.draft.replace(/\s+/g, " ")}`;
}

export function registerAgentCommands(program: Command): void {
  const agent = program.command("agent").description("social presence agent: collect, score, queue posts and reply opportunities");
  agent.command("run").description("run one cycle: collect sources, score, queue posts, publish when due and find reply opportunities")
    .option("--posts", "only the post flow").option("--replies", "only the reply flow")
    .option("--dry-run", "score and queue, but never publish").option("--json", "print the cycle summary as JSON")
    .action(async (options: { posts?: boolean; replies?: boolean; dryRun?: boolean; json?: boolean }) => {
      const { config, store, x, log } = await runtime();
      const flows: Flow[] = options.posts || options.replies ? [...(options.posts ? ["posts" as const] : []), ...(options.replies ? ["replies" as const] : [])] : ["posts", "replies"];
      const notifier = new DiscordNotifier(config.discord);
      const summary = await runCycle({ x, llm: llm(config, store), store, log, config, now: new Date(), notify: (embed) => notifier.send("actions", embed) },
        { flows, dryRun: options.dryRun ?? false, personality: config.personality.systemPrompt });
      if (options.json) return print(JSON.stringify(summary));
      print(`collected ${summary.collected} posts`);
      for (const post of summary.queuedPosts) print(`queued post ${post.id} (${Math.round(post.scores.final * 100)}/100): ${post.draft}`);
      if (summary.publish) print(`publisher: ${summary.publish.status}${"reason" in summary.publish ? ` — ${summary.publish.reason}` : ""}${"candidate" in summary.publish && summary.publish.candidate.publishedUrl ? ` ${summary.publish.candidate.publishedUrl}` : ""}`);
      for (const entry of summary.replyOpportunities) print(`reply opportunity ${renderOpportunityLine(entry)}`);
    });
  agent.command("log").description("recent decisions (skips, queued posts, accepted reply candidates)")
    .option("--count <number>", "number of decisions", "30").option("--json")
    .action(async (options: { count: string; json?: boolean }) => {
      const decisions = await new AgentStore().loadDecisions(Number.parseInt(options.count, 10) || 30);
      for (const decision of decisions) print(options.json ? JSON.stringify(decision) : `${decision.at} ${formatDecision(decision)}`);
    });
  agent.command("usage").description("tokens and estimated cost of claude -p calls, per day and per step")
    .option("--days <number>", "days to show", "7").option("--json")
    .action(async (options: { days: string; json?: boolean }) => {
      const days = Number.parseInt(options.days, 10) || 7;
      const since = Date.now() - days * 86_400_000;
      const usage = (await new AgentStore().loadUsage()).filter((entry) => Date.parse(entry.at) >= since);
      const summary = summarizeUsage(usage);
      if (options.json) return print(JSON.stringify(summary));
      if (usage.length === 0) return print("No claude -p calls recorded yet.");
      print("day         calls   input+cache      output   est. USD");
      for (const [day, total] of Object.entries(summary.byDay)) print(`${day}  ${String(total.calls).padStart(5)}  ${String(total.inputTokens).padStart(12)}  ${String(total.outputTokens).padStart(10)}   ${total.costUsd.toFixed(2).padStart(8)}`);
      print("\nby step:");
      for (const [label, total] of Object.entries(summary.byLabel)) print(`  ${label.padEnd(17)} ${String(total.calls).padStart(4)} calls  ${total.costUsd.toFixed(2).padStart(7)} USD  avg ${(total.costUsd / total.calls).toFixed(3)}`);
      print("\nCosts are Claude Code's list-price estimate; with a subscription token they count against plan limits, not a bill.");
    });
  agent.command("authors").description("author memory, strongest relationships first").option("--json")
    .action(async (options: { json?: boolean }) => {
      const authors = Object.values(await new AgentStore().loadAuthors()).sort((a, b) => b.relationshipScore - a.relationshipScore || b.seenCount - a.seenCount);
      if (options.json) return print(JSON.stringify(authors));
      for (const author of authors.slice(0, 50)) print(`${author.relationshipScore.toFixed(2)}  @${author.username}  seen ${author.seenCount} · interactions ${author.interactionCount}${author.lastReplyAt ? ` · last reply ${author.lastReplyAt}` : ""}`);
    });

  const posts = program.command("posts").description("editorial queue of post candidates");
  posts.command("list").option("--all", "include published, skipped and expired").option("--json")
    .action(async (options: { all?: boolean; json?: boolean }) => {
      const list = (await new AgentStore().loadPosts()).filter((post) => options.all || post.status === "queued").sort((a, b) => b.scores.final - a.scores.final);
      if (options.json) return print(JSON.stringify(list));
      if (list.length === 0) print("The editorial queue is empty.");
      for (const post of list) print(renderPost(post));
    });
  posts.command("publish").argument("<id>").description("publish a queued candidate now, ignoring the cadence")
    .action(async (id: string) => {
      const { config, store, x, log } = await runtime();
      const outcome = await publishCandidate({ x, store, log, agent: config.agent, now: new Date(), dryRun: false }, id);
      if (outcome.status === "failed") throw new Error(outcome.reason);
      if (outcome.status === "published") print(outcome.candidate.publishedUrl ?? "published");
    });
  posts.command("skip").argument("<id>").action(async (id: string) => {
    const store = new AgentStore();
    await skipCandidate({ store, log: decisionLog(store), now: new Date() }, id);
    print(`Post candidate ${id} skipped.`);
  });

  const replies = program.command("replies").description("reply opportunities waiting for manual approval");
  replies.command("list").option("--all", "include sent and skipped").option("--json")
    .action(async (options: { all?: boolean; json?: boolean }) => {
      const list = await listOpportunities(new AgentStore(), options.all ?? false);
      if (options.json) return print(JSON.stringify(list));
      if (list.length === 0) print("No reply opportunities waiting.");
      for (const entry of list) print(renderOpportunityLine(entry));
    });
  replies.command("show").argument("<post-id>").action(async (postId: string) => {
    const entry = (await listOpportunities(new AgentStore(), true)).find((item) => item.postId === postId);
    if (!entry) throw new Error(`No reply opportunity for post ${postId}`);
    print(renderOpportunity(entry));
  });
  replies.command("send").argument("<post-id>").description("publish a reply; this is the only way a suggestion is sent")
    .option("--suggestion <n>", "which suggestion to send", "1").option("--text <text>", "send edited or custom text instead")
    .option("--dry-run", "fill and verify the composer without publishing")
    .action(async (postId: string, options: { suggestion: string; text?: string; dryRun?: boolean }) => {
      const { store, x, log, client } = await runtime();
      const choice = { suggestion: Number.parseInt(options.suggestion, 10), ...(options.text === undefined ? {} : { text: options.text }) };
      if (options.dryRun) {
        const entry = (await store.loadReplies()).find((item) => item.postId === postId);
        if (!entry) throw new Error(`No reply opportunity for post ${postId}`);
        const text = chooseReplyText(entry, choice);
        unwrap(await client.command({ type: "reply", tweetId: postId, text, mediaPaths: [], dryRun: true }));
        return print(`Composer validated; nothing was published.\n"${text}"`);
      }
      const entry = await sendReply({ x, store, log, now: new Date() }, postId, choice);
      print(entry.sentUrl ?? "sent");
    });
  replies.command("skip").argument("<post-id>").action(async (postId: string) => {
    const store = new AgentStore();
    await skipOpportunity({ store, log: decisionLog(store), now: new Date() }, postId);
    print(`Reply opportunity ${postId} skipped.`);
  });
  replies.command("regenerate").argument("<post-id>").description("ask for new suggestions")
    .action(async (postId: string) => {
      const config = await loadConfig();
      const store = new AgentStore();
      const entry = await regenerateSuggestions({ llm: llm(config), store, context: { personality: config.personality.systemPrompt, agent: config.agent, now: new Date() } }, postId);
      print(renderOpportunity(entry));
    });
}
