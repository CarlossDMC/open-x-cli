import type { AgentConfig } from "@open-x/daemon";
import type { ContentItem } from "./types.js";

export interface PromptContext {
  personality: string;
  agent: AgentConfig;
  now: Date;
}

/** Shared preamble: who writes, which topics matter and what must never be invented. */
export function preamble(context: PromptContext): string {
  return [
    context.personality ? `Personalidade da conta:\n${context.personality}` : "",
    "Quando as regras de estilo desta tarefa conflitarem com a personalidade (por exemplo, quebras de linha ou gírias nos exemplos), siga as regras da tarefa.",
    `Temas principais da conta: ${context.agent.topics.join(", ")}.`,
    "Fatos: não invente nada sobre o dono da conta (clientes, números, faturamento, conquistas, coisas que ele fez).",
    `Agora: ${context.now.toISOString()}.`
  ].filter(Boolean).join("\n\n");
}

/** Compact, id-addressable listing of collected posts for the model. */
export function listItems(items: ContentItem[]): string {
  return JSON.stringify(items.map((item) => ({
    id: item.tweet.id,
    author: `@${item.tweet.author.handle}`,
    text: item.tweet.text.slice(0, 600),
    likes: item.tweet.metrics.likes,
    replies: item.tweet.metrics.replies,
    created_at: item.tweet.created_at,
    source: item.source,
    ...(item.tweet.in_reply_to ? { in_reply_to: item.tweet.in_reply_to } : {})
  })), null, 1);
}

export const STYLE_RULES = [
  "Curto e simples, como um pensamento rápido, em UM parágrafo só: nunca use quebra de linha nem linha em branco.",
  "Tome uma posição clara e sustente do começo ao fim. Não relativize no final nem termine com \"sla\", \"não sei\" ou \"vamos ver\".",
  "Gírias como \"sla\", \"kkk\" e \"cara\" só de vez em quando, no máximo uma por texto; \"sla\" quase nunca.",
  "Nada de estrutura elaborada, virada de efeito (\"o engraçado é que...\", \"a verdade é que...\"), listas ou tom de thread.",
  "Sem hashtags, sem 🚀, sem emoji na maioria das vezes, sem pergunta no fim só por engajamento.",
  "Se parecer texto de ChatGPT ou de social media, está errado."
].map((rule) => `- ${rule}`).join("\n");
