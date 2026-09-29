import type { ReplyOpportunity } from "../types.js";

const percent = (value: number): string => `${Math.round(value * 100)}`;

/** Terminal rendering for `x replies show`. */
export function renderOpportunity(entry: ReplyOpportunity): string {
  const lines = [
    `Reply opportunity — ${percent(entry.finalScore)}/100  [${entry.status}]`,
    "",
    `@${entry.author}${entry.authorName && entry.authorName !== entry.author ? ` (${entry.authorName})` : ""} · ${entry.source} · ${entry.createdAt}`,
    `"${entry.text}"`,
    entry.url,
    "",
    "Motivo:",
    `${entry.reason} (${entry.valueKind})`,
    `relevância ${percent(entry.relevanceScore)} · valor ${percent(entry.valueScore)} · conversa ${percent(entry.conversationScore)} · frescor ${percent(entry.freshnessScore)}${entry.relationshipScore > 0 ? ` · relação ${percent(entry.relationshipScore)}` : ""}`,
    "",
    "Sugestões:",
    ...entry.suggestedReplies.map((reply, index) => `  ${index + 1}. "${reply}"`),
    ""
  ];
  if (entry.status === "pending") {
    lines.push(
      "Ações:",
      `  send        x replies send ${entry.postId} --suggestion 1`,
      `  edit        x replies send ${entry.postId} --text "..."`,
      `  skip        x replies skip ${entry.postId}`,
      `  regenerate  x replies regenerate ${entry.postId}`
    );
  } else if (entry.sentUrl) {
    lines.push(`Enviado: ${entry.sentUrl}`);
  }
  return lines.join("\n");
}

export function renderOpportunityLine(entry: ReplyOpportunity): string {
  const text = entry.text.replace(/\s+/g, " ");
  return `${percent(entry.finalScore).padStart(3)}  ${entry.postId}  @${entry.author}: ${text.length > 70 ? `${text.slice(0, 69)}…` : text}`;
}
