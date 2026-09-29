import { z } from "zod";
import type { Llm } from "../llm.js";
import { preamble, STYLE_RULES, type PromptContext } from "../prompt.js";
import type { ContentItem } from "../types.js";

const DraftSchema = z.object({ post: z.string().nullable(), quality: z.number().min(0).max(1), reason: z.string() });
export type Draft = z.infer<typeof DraftSchema>;

const DRAFT_JSON_SCHEMA = {
  type: "object",
  properties: {
    post: { type: ["string", "null"] },
    quality: { type: "number", minimum: 0, maximum: 1 },
    reason: { type: "string", maxLength: 120 }
  },
  required: ["post", "quality", "reason"],
  additionalProperties: false
};

/** Writes the account's own post from an angle chosen during classification, or declines with post: null. */
export async function draftPost(llm: Llm, item: ContentItem, angle: string, recentPosts: string[], context: PromptContext): Promise<Draft> {
  const prompt = `${preamble(context)}

Escreva UM post próprio da conta, em português brasileiro, a partir deste ângulo: "${angle}"
Ele foi inspirado neste post (não é um reply, não cite ninguém, não use @):
${JSON.stringify({ author: `@${item.tweet.author.handle}`, text: item.tweet.text.slice(0, 600) })}

Estilo:
${STYLE_RULES}
- Máximo de 260 caracteres.
- Comente o que o post realmente diz; não trate boato como fato.

Não repita assunto nem jeito de escrever destes posts recentes da conta:
${recentPosts.length ? recentPosts.map((text) => `- ${text.replace(/\n+/g, " / ")}`).join("\n") : "- (nenhum)"}

Devolva:
- post: o texto, ou null se o ângulo não render um post natural (não publicar é melhor que forçar).
- quality (0..1): sua avaliação honesta de quão bom e natural o post ficou.
- reason: motivo curto em até 12 palavras.`;
  return llm.complete(prompt, DraftSchema, DRAFT_JSON_SCHEMA, "draft-post");
}
