import type { AgentStore } from "./store.js";
import type { Decision, DecisionKind } from "./types.js";

const LABELS: Record<DecisionKind, string> = {
  "trend-skipped": "trend skipped",
  "post-skipped": "post skipped",
  "post-queued": "post queued",
  "post-published": "post published",
  "post-expired": "post expired",
  "reply-skipped": "reply candidate skipped",
  "reply-accepted": "reply candidate accepted",
  "reply-sent": "reply sent",
  "reply-dismissed": "reply dismissed",
  "collector-failed": "collector failed"
};

/** "reply candidate accepted: score 0.87, about AI agents [@user/123]" */
export function formatDecision(decision: Decision): string {
  const parts = [decision.score === undefined ? undefined : `score ${decision.score.toFixed(2)}`, decision.reason || undefined].filter(Boolean);
  return `${LABELS[decision.kind]}: ${parts.join(", ")} [${decision.subject}]`;
}

export interface DecisionLog {
  record(kind: DecisionKind, subject: string, reason: string, score?: number, details?: Record<string, unknown>): Promise<void>;
}

/** Writes decisions.jsonl and a one-line summary to stderr (daemon-style logs, `docker compose logs`). */
export function decisionLog(store: AgentStore, write: (line: string) => void = (line) => process.stderr.write(`${line}\n`), now = () => new Date()): DecisionLog {
  return {
    async record(kind, subject, reason, score, details) {
      const decision: Decision = { at: now().toISOString(), kind, subject, reason, ...(score === undefined ? {} : { score: Number(score.toFixed(3)) }), ...(details ? { details } : {}) };
      await store.appendDecision(decision);
      write(`${decision.at} ${formatDecision(decision)}`);
    }
  };
}
