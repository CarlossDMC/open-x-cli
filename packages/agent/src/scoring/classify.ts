import { z } from "zod";
import type { Llm } from "../llm.js";
import { listItems, preamble, type PromptContext } from "../prompt.js";
import type { ContentItem, ValueKind } from "../types.js";

const unit = z.number().min(0).max(1);

export interface PostClassification {
  id: string;
  relevance: number;
  topic: string;
  /** The account's own take; empty when there is nothing to add beyond repeating the news. */
  angle: string;
  originality: number;
}

const PostClassificationSchema = z.object({
  items: z.array(z.object({ id: z.string(), relevance: unit, topic: z.string(), angle: z.string(), originality: unit }))
});

const POST_JSON_SCHEMA = {
  type: "object",
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          relevance: { type: "number", minimum: 0, maximum: 1 },
          topic: { type: "string" },
          angle: { type: "string" },
          originality: { type: "number", minimum: 0, maximum: 1 }
        },
        required: ["id", "relevance", "topic", "angle", "originality"],
        additionalProperties: false
      }
    }
  },
  required: ["items"],
  additionalProperties: false
};

/** Scores collected posts as inspiration for an original post: niche relevance and whether the account has its own angle. */
export async function classifyForPosts(llm: Llm, items: ContentItem[], context: PromptContext): Promise<PostClassification[]> {
  if (items.length === 0) return [];
  const prompt = `${preamble(context)}

Você está avaliando posts de outras pessoas como INSPIRAÇÃO para um post próprio da conta (não é para responder a eles).
Para cada item devolva:
- relevance (0..1): quanto o assunto importa para os temas da conta. Meme, política, fofoca, anúncio e assunto fora do nicho ficam abaixo de 0.3.
- topic: o assunto em até 6 palavras.
- angle: o ângulo PRÓPRIO que a conta teria, em uma frase curta — uma opinião, uma consequência de segunda ordem, uma ligação com o que ela constrói. Deixe "" se só daria para repetir a notícia ou concordar.
- originality (0..1): quanto esse ângulo acrescenta algo que o post original não diz. 0 quando angle for "".
Seja exigente: a maioria dos itens não deve render post.

Itens:
${listItems(items)}`;
  const result = await llm.complete(prompt, PostClassificationSchema, POST_JSON_SCHEMA, "classify-posts");
  const known = new Set(items.map((item) => item.tweet.id));
  return result.items.filter((item) => known.has(item.id));
}

export interface ReplyClassification {
  id: string;
  relevance: number;
  value: number;
  valueKind: ValueKind | "none";
  conversation: number;
  reason: string;
}

const VALUE_KINDS = ["experience", "technical", "counterpoint", "example", "complement", "question", "none"] as const;

const ReplyClassificationSchema = z.object({
  items: z.array(z.object({ id: z.string(), relevance: unit, value: unit, valueKind: z.enum(VALUE_KINDS), conversation: unit, reason: z.string() }))
});

const REPLY_JSON_SCHEMA = {
  type: "object",
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          relevance: { type: "number", minimum: 0, maximum: 1 },
          value: { type: "number", minimum: 0, maximum: 1 },
          valueKind: { type: "string", enum: [...VALUE_KINDS] },
          conversation: { type: "number", minimum: 0, maximum: 1 },
          reason: { type: "string", maxLength: 120 }
        },
        required: ["id", "relevance", "value", "valueKind", "conversation", "reason"],
        additionalProperties: false
      }
    }
  },
  required: ["items"],
  additionalProperties: false
};

/** Answers "do we have something genuinely useful to add?" for each post, before any reply is written. */
export async function classifyForReplies(llm: Llm, items: ContentItem[], context: PromptContext): Promise<ReplyClassification[]> {
  if (items.length === 0) return [];
  const prompt = `${preamble(context)}

Você está procurando posts em que a conta poderia ENTRAR NA CONVERSA com um reply. Nada será publicado automaticamente.
Para cada item devolva:
- relevance (0..1): quanto o assunto é dos temas da conta.
- value (0..1): quanto a conta teria algo realmente útil para acrescentar.
- valueKind: o tipo desse valor — experience (experiência pessoal relevante e verdadeira), technical (detalhe técnico), counterpoint (contra-argumento), example (exemplo concreto), complement (informação complementar), question (pergunta genuína baseada no contexto), ou none.
  Use none e value abaixo de 0.3 quando só daria para elogiar, concordar ("great post", "totally agree") ou responder sem conteúdo.
- conversation (0..1): chance de o reply gerar conversa de verdade (post com discussão aberta, autor que responde, pergunta no ar). Post de anúncio, meme e post com milhares de replies valem pouco.
- reason: motivo curto em até 12 palavras, por exemplo "detalhe técnico sobre índices em Postgres".

Itens:
${listItems(items)}`;
  const result = await llm.complete(prompt, ReplyClassificationSchema, REPLY_JSON_SCHEMA, "classify-replies");
  const known = new Set(items.map((item) => item.tweet.id));
  return result.items.filter((item) => known.has(item.id));
}
