import type { CategoryVerdict, JudgeCriterion, JudgePass, JudgeVerdict, SlotWinner } from "../types";

/** Map a slot in a given pass back to a response id ("tie" passes through). */
function resolve(winner: SlotWinner, order: readonly [string, string]): string | "tie" {
  if (winner === "tie") return "tie";
  return winner === "A" ? order[0] : order[1];
}

function slotFromScores(a: number, b: number): SlotWinner {
  if (a === b) return "tie";
  return a > b ? "A" : "B";
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/**
 * Combine two judge passes run with swapped order into one verdict.
 *
 * Pass 1 saw [first, second] as [A, B]; pass 2 saw [second, first].
 * A winner is only declared when both passes pick the same response (or both
 * call a tie); otherwise the result is marked inconsistent with winner `null`.
 * This cancels out position bias, a well-known LLM-judge failure mode.
 */
export function combinePasses(
  judgeProviderId: string,
  order: readonly [string, string],
  pass1: JudgePass,
  pass2: JudgePass,
  criteria: readonly JudgeCriterion[],
  instructions?: string,
): JudgeVerdict {
  const swapped = [order[1], order[0]] as const;

  const agree = (w1: SlotWinner, w2: SlotWinner) => {
    const r1 = resolve(w1, order);
    const r2 = resolve(w2, swapped);
    const consistent = r1 === r2;
    return { winner: consistent ? r1 : null, consistent };
  };

  const categories: CategoryVerdict[] = criteria.map(({ id, label }) => {
    const c1 = pass1.categories[id];
    const c2 = pass2.categories[id];
    if (!c1 || !c2) throw new Error(`Judge pass is missing criterion "${id}"`);
    const { winner, consistent } = agree(slotFromScores(c1.a, c1.b), slotFromScores(c2.a, c2.b));
    return {
      category: id,
      label,
      winner,
      consistent,
      // pass 2 scored `second` as A and `first` as B
      scores: { [order[0]]: round1((c1.a + c2.b) / 2), [order[1]]: round1((c1.b + c2.a) / 2) },
      // pass 1's reason uses the same A/B labels the UI shows
      reason: c1.reason,
    };
  });

  return {
    judgeProviderId,
    order: [order[0], order[1]],
    criteria: [...criteria],
    ...(instructions?.trim() ? { instructions: instructions.trim() } : {}),
    overall: agree(pass1.winner, pass2.winner),
    categories,
    passes: [pass1, pass2],
  };
}
