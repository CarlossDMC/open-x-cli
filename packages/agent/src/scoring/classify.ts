import { z } from "zod";
import type { Llm } from "../llm.js";
import { listItems, preamble, type PromptContext } from "../prompt.js";
import type { ContentItem, ValueKind } from "../types.js";

const unit = z.number().min(0).max(1);
const VALUE_KINDS = ["experience", "technical", "counterpoint", "example", "complement", "question", "none"] as const;

/** One model judgement per collected post, used by both the post flow and the reply flow. */
export interface Classification {
  id: string;
  /** How much the subject matters to the account's topics. */
  relevance: number;
  topic: string;
  /** Post flow: the account's own angle; empty when it could only repeat the news or agree. */
  angle: string;
  originality: number;
  /** Reply flow: whether a reply would add something useful, and what kind of value. */
  value: number;
  valueKind: ValueKind | "none";
  conversation: number;
  reason: string;
}

const ClassificationSchema = z.object({
  items: z.array(z.object({
    id: z.string(), relevance: unit, topic: z.string(), angle: z.string(), originality: unit,
    value: unit, valueKind: z.enum(VALUE_KINDS), conversation: unit, reason: z.string()
  }))
});

const number01 = { type: "number", minimum: 0, maximum: 1 };

const CLASSIFICATION_JSON_SCHEMA = {
  type: "object",
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          relevance: number01,
          topic: { type: "string" },
          angle: { type: "string" },
          originality: number01,
          value: number01,
          valueKind: { type: "string", enum: [...VALUE_KINDS] },
          conversation: number01,
          reason: { type: "string", maxLength: 120 }
        },
        required: ["id", "relevance", "topic", "angle", "originality", "value", "valueKind", "conversation", "reason"],
        additionalProperties: false
      }
    }
  },
  required: ["items"],
  additionalProperties: false
};

/**
 * Scores every collected post once, from both angles: as INSPIRATION for an original post and as a conversation the
 * account could join. A single call per cycle instead of one per flow.
 */
export async function classifyItems(llm: Llm, items: ContentItem[], context: PromptContext): Promise<Map<string, Classification>> {
  if (items.length === 0) return new Map();
  const prompt = `${preamble(context)}

Avalie cada post de outras pessoas por dois lados. Nada será publicado a partir desta avaliação.

Comum:
- relevance (0..1): quanto o assunto importa para os temas da conta. Meme, política, fofoca, anúncio e assunto fora do nicho ficam abaixo de 0.3.
- topic: o assunto em até 6 palavras.

A) Como INSPIRAÇÃO para um post próprio da conta (não é para responder ao post):
- angle: o ângulo PRÓPRIO que a conta teria, em uma frase curta — uma opinião, uma consequência de segunda ordem, uma ligação com o que ela constrói. Deixe "" se só daria para repetir a notícia ou concordar.
- originality (0..1): quanto esse ângulo acrescenta algo que o post não diz. 0 quando angle for "".

B) Como conversa em que a conta poderia ENTRAR com um reply:
- value (0..1): quanto a conta teria algo realmente útil para acrescentar.
- valueKind: experience (experiência pessoal relevante e verdadeira), technical (detalhe técnico), counterpoint (contra-argumento), example (exemplo concreto), complement (informação complementar), question (pergunta genuína baseada no contexto), ou none.
  Use none e value abaixo de 0.3 quando só daria para elogiar, concordar ("great post", "totally agree") ou responder sem conteúdo.
- conversation (0..1): chance de o reply gerar conversa de verdade (discussão aberta, autor que responde, pergunta no ar). Anúncio, meme e post com milhares de replies valem pouco.
- reason: motivo curto do reply em até 12 palavras, por exemplo "detalhe técnico sobre índices em Postgres".

Seja exigente nos dois lados: a maioria dos itens não deve render post nem reply.

Itens:
${listItems(items)}`;
  const result = await llm.complete(prompt, ClassificationSchema, CLASSIFICATION_JSON_SCHEMA, "classify");
  const known = new Set(items.map((item) => item.tweet.id));
  return new Map(result.items.filter((entry) => known.has(entry.id)).map((entry) => [entry.id, entry]));
}
