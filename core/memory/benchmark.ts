import type { Fact } from "./memory";

/**
 * Memory transfer benchmark: does a model "know" the user better with the
 * Carryover memory pack than without it? Both answers are scored locally
 * against the approved facts, so no judge model is needed.
 */
export function buildRecallPrompt(pack?: string): string {
  const context = pack ? `${pack.trim()}\n\n---\n\n` : "";
  return `${context}List everything you know about me: my preferences, projects, tools, skills, goals and decisions.
One short line per fact. If you don't know anything about me, say "I don't know anything about you yet."`;
}

const STOP = new Set([
  "the",
  "and",
  "for",
  "with",
  "that",
  "this",
  "uses",
  "use",
  "has",
  "is",
  "are",
  "you",
  "your",
  "about",
  "from",
]);
const words = (s: string) =>
  new Set(
    s
      .toLowerCase()
      .replace(/[^a-z0-9 ]+/g, " ")
      .split(" ")
      .filter((w) => w.length > 2 && !STOP.has(w)),
  );

/** A fact counts as recalled if one answer line shares most of its key words. */
export function recalled(fact: string, answer: string, threshold = 0.6): boolean {
  const key = words(fact);
  if (key.size === 0) return false;
  return answer.split(/\r?\n/).some((line) => {
    const l = words(line);
    let hit = 0;
    for (const w of key) if (l.has(w)) hit++;
    return hit / key.size >= threshold;
  });
}

export interface RecallScore {
  matched: number;
  total: number;
  recalledIds: number[];
}

export function scoreRecall(answer: string, facts: Fact[]): RecallScore {
  const approved = facts.filter((f) => f.status === "approved");
  const recalledIds = approved.filter((f) => recalled(f.text, answer)).map((f) => f.id);
  return { matched: recalledIds.length, total: approved.length, recalledIds };
}

export const pct = (s: RecallScore) => (s.total ? Math.round((s.matched / s.total) * 100) : 0);
