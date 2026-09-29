import { z } from "zod";
import type { Llm } from "../llm.js";
import { preamble, STYLE_RULES, type PromptContext } from "../prompt.js";
import type { ValueKind } from "../types.js";
import { normalizePostText, validateReplyText } from "../posts/validation.js";

const MAX_SUGGESTIONS = 3;

const SuggestionSchema = z.object({ replies: z.array(z.string()).max(MAX_SUGGESTIONS) });

const SUGGESTION_JSON_SCHEMA = {
  type: "object",
  properties: { replies: { type: "array", items: { type: "string", maxLength: 280 }, maxItems: MAX_SUGGESTIONS } },
  required: ["replies"],
  additionalProperties: false
};

const KIND_HINTS: Record<ValueKind, string> = {
  experience: "experiência pessoal relevante — só use fatos reais da conta; se não houver, troque por outro tipo de valor",
  technical: "um detalhe técnico concreto",
  counterpoint: "um contra-argumento direto, sem agressividade",
  example: "um exemplo concreto",
  complement: "uma informação complementar que o post não traz",
  question: "uma pergunta genuína baseada no contexto do post"
};

export interface ReplyTarget {
  author: string;
  text: string;
  valueKind: ValueKind;
  reason: string;
}

/** Up to three distinct replies that each carry the value identified during scoring; generic ones are dropped. */
export async function suggestReplies(llm: Llm, target: ReplyTarget, context: PromptContext): Promise<string[]> {
  const prompt = `${preamble(context)}

Sugira até ${MAX_SUGGESTIONS} replies diferentes para este post. Um humano vai escolher e publicar manualmente.
Post de @${target.author}:
${JSON.stringify(target.text.slice(0, 800))}

O que a conta tem para acrescentar: ${KIND_HINTS[target.valueKind]} (${target.reason}).

Regras:
- Responda no MESMO idioma do post.
- Cada reply precisa trazer esse valor de verdade. Nada de "great post", "totally agree", elogio genérico ou resposta vazia.
- As sugestões devem ter abordagens diferentes entre si, não variações da mesma frase.
- Não comece com @ e não marque ninguém.
${STYLE_RULES}
- Máximo de 240 caracteres cada.
Se não der para acrescentar nada útil, devolva replies: [].`;
  const result = await llm.complete(prompt, SuggestionSchema, SUGGESTION_JSON_SCHEMA, "suggest-replies");
  const unique = [...new Set(result.replies.map(normalizePostText))];
  return unique.filter((reply) => validateReplyText(reply) === null).slice(0, MAX_SUGGESTIONS);
}
