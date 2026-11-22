import type { JudgeVerdict } from "../types";

/** Rough subject of a prompt, decided locally with keyword rules (nothing is sent anywhere). */
export type Domain = "coding" | "math" | "research" | "writing" | "general";

const RULES: [Domain, RegExp][] = [
  [
    "coding",
    /\b(code|bug|error|stack ?trace|function|class|api|regex|sql|rust|python|typescript|javascript|java|react|css|html|compile|refactor|test|git|docker|kubernetes|deploy)\b|```/i,
  ],
  [
    "math",
    /\b(prove|proof|equation|integral|derivative|probability|matrix|calculate|solve for|theorem)\b|[=+\-*/^]\s*\d/i,
  ],
  [
    "research",
    /\b(compare|research|sources?|evidence|studies|history of|pros and cons|what is the difference|explain why|summari[sz]e)\b/i,
  ],
  ["writing", /\b(write|rewrite|essay|email|letter|blog|story|poem|tone|proofread|cover letter|caption)\b/i],
];

/**
 * The subject with the most keyword hits wins ("write a blog post about Rust"
 * is writing: write + blog beats rust). Ties go to the earlier rule.
 */
export function classifyPrompt(prompt: string): Domain {
  let best: Domain = "general";
  let bestHits = 0;
  for (const [domain, re] of RULES) {
    const hits = prompt.match(new RegExp(re.source, "gi"))?.length ?? 0;
    if (hits > bestHits) {
      best = domain;
      bestHits = hits;
    }
  }
  return best;
}

export const DOMAIN_LABELS: Record<Domain, string> = {
  coding: "coding",
  math: "maths",
  research: "research",
  writing: "writing",
  general: "general questions",
};

/** A saved verdict as the host returns it. */
export interface VerdictRecord {
  comparisonId: number;
  prompt: string;
  verdict: JudgeVerdict;
  createdAt: string;
}

interface Tally {
  wins: number;
  losses: number;
  ties: number;
}
const tally = (): Tally => ({ wins: 0, losses: 0, ties: 0 });

export interface ProviderStanding extends Tally {
  providerId: string;
  byDomain: Partial<Record<Domain, Tally>>;
  byCriterion: Record<string, Tally>;
}

export interface Leaderboard {
  standings: ProviderStanding[];
  /** Verdicts counted (consistent, with known contestants). */
  decided: number;
  /** Verdicts where the judge changed its mind when the order was swapped. */
  undecided: number;
  /** Older verdicts saved before contestants were recorded. */
  unattributed: number;
}

/**
 * Tally wins, losses and ties per model from past verdicts. Only consistent
 * verdicts count (the same result with the answers in both orders).
 */
export function buildLeaderboard(records: VerdictRecord[]): Leaderboard {
  const byId = new Map<string, ProviderStanding>();
  const get = (id: string) => {
    let s = byId.get(id);
    if (!s) byId.set(id, (s = { providerId: id, ...tally(), byDomain: {}, byCriterion: {} }));
    return s;
  };
  const board: Leaderboard = { standings: [], decided: 0, undecided: 0, unattributed: 0 };

  for (const { prompt, verdict } of records) {
    const contestants = verdict.contestants;
    if (!contestants || verdict.order.some((r) => !contestants[r])) {
      board.unattributed++;
      continue;
    }
    if (!verdict.overall.consistent) {
      board.undecided++;
      continue;
    }
    board.decided++;
    const domain = classifyPrompt(prompt);
    const [a, b] = verdict.order.map((r) => get(contestants[r]!)) as [ProviderStanding, ProviderStanding];
    const record = (winner: string | "tie" | null, key: (s: ProviderStanding) => Tally) => {
      if (winner === null) return;
      if (winner === "tie") {
        key(a).ties++;
        key(b).ties++;
        return;
      }
      const [w, l] = contestants[winner] === a.providerId ? [a, b] : [b, a];
      key(w).wins++;
      key(l).losses++;
    };
    record(verdict.overall.winner, (s) => s);
    record(verdict.overall.winner, (s) => (s.byDomain[domain] ??= tally()));
    for (const c of verdict.categories) {
      if (c.consistent) record(c.winner, (s) => (s.byCriterion[c.label] ??= tally()));
    }
  }
  board.standings = [...byId.values()].sort((x, y) => rate(y) - rate(x) || y.wins - x.wins);
  return board;
}

const decidedCount = (t: Tally) => t.wins + t.losses + t.ties;
/** Win rate counting a tie as half a win. */
export const rate = (t: Tally) => (decidedCount(t) ? (t.wins + t.ties / 2) / decidedCount(t) : 0);

export interface Suggestion {
  providerId: string;
  domain: Domain;
  wins: number;
  decided: number;
}

/** Best model for this kind of prompt, once it has won at least `min` judged comparisons of that kind. */
export function suggestFor(prompt: string, board: Leaderboard, min = 2): Suggestion | null {
  const domain = classifyPrompt(prompt);
  let best: Suggestion | null = null;
  let bestRate = 0.5; // must beat a coin flip
  for (const s of board.standings) {
    const t = s.byDomain[domain];
    if (!t || t.wins < min) continue;
    const r = rate(t);
    if (r > bestRate) {
      bestRate = r;
      best = { providerId: s.providerId, domain, wins: t.wins, decided: decidedCount(t) };
    }
  }
  return best;
}

/** One-line takeaways such as "Codex wins coding (3 of 4)". */
export function headlines(board: Leaderboard, label: (providerId: string) => string): string[] {
  const out: string[] = [];
  for (const domain of Object.keys(DOMAIN_LABELS) as Domain[]) {
    const ranked = board.standings
      .map((s) => ({ s, t: s.byDomain[domain] }))
      .filter((x): x is { s: ProviderStanding; t: Tally } => !!x.t && x.t.wins > 0)
      .sort((x, y) => rate(y.t) - rate(x.t) || y.t.wins - x.t.wins);
    const top = ranked[0];
    if (top && rate(top.t) > 0.5) {
      out.push(`${label(top.s.providerId)} wins ${DOMAIN_LABELS[domain]} (${top.t.wins} of ${decidedCount(top.t)})`);
    }
  }
  return out;
}
