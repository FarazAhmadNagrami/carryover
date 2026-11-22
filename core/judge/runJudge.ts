import type { JudgeCriterion, JudgePass, JudgeVerdict } from "../types";
import { combinePasses } from "./consistency";
import { defaultCriteria } from "./criteria";
import { JudgeParseError, parseJudgePass } from "./parse";
import { buildJudgePrompt, JSON_RETRY_SUFFIX } from "./prompt";

/** Runs a prompt on a provider and resolves with the full text reply. */
export type RunPrompt = (providerId: string, prompt: string) => Promise<string>;

export interface JudgeInput {
  question: string;
  judgeProviderId: string;
  /** Exactly two responses; the first is "Model A" in pass one. */
  responses: readonly [{ id: string; content: string }, { id: string; content: string }];
  /** What to score on. Defaults to accuracy, reasoning, completeness, clarity. */
  criteria?: readonly JudgeCriterion[];
  /** Optional judging notes from the user ("prefer answers a beginner can follow"). */
  instructions?: string;
  run: RunPrompt;
}

async function onePass(run: RunPrompt, judgeId: string, prompt: string, ids: string[]): Promise<JudgePass> {
  const first = await run(judgeId, prompt);
  try {
    return parseJudgePass(first, ids);
  } catch (err) {
    if (!(err instanceof JudgeParseError)) throw err;
    // One retry: small models often add prose the first time.
    return parseJudgePass(await run(judgeId, prompt + JSON_RETRY_SUFFIX), ids);
  }
}

/** Judge two answers twice, swapping their order, and combine the passes. */
export async function runJudge(input: JudgeInput): Promise<JudgeVerdict> {
  const { question, judgeProviderId, responses, run, instructions } = input;
  const criteria = input.criteria?.length ? input.criteria : defaultCriteria();
  const ids = criteria.map((c) => c.id);
  if (new Set(ids).size !== ids.length) throw new Error("Each criterion can be used only once");
  const [x, y] = responses;
  if (x.id === y.id) throw new Error("Judge needs two different responses");
  const [pass1, pass2] = await Promise.all([
    onePass(run, judgeProviderId, buildJudgePrompt(question, x.content, y.content, criteria, instructions), ids),
    onePass(run, judgeProviderId, buildJudgePrompt(question, y.content, x.content, criteria, instructions), ids),
  ]);
  return combinePasses(judgeProviderId, [x.id, y.id], pass1, pass2, criteria, instructions);
}
