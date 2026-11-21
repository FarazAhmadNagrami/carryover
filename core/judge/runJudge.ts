import type { JudgePass, JudgeVerdict } from "../types";
import { combinePasses } from "./consistency";
import { JudgeParseError, parseJudgePass } from "./parse";
import { buildJudgePrompt, JSON_RETRY_SUFFIX } from "./prompt";

/** Runs a prompt on a provider and resolves with the full text reply. */
export type RunPrompt = (providerId: string, prompt: string) => Promise<string>;

export interface JudgeInput {
  question: string;
  judgeProviderId: string;
  /** Exactly two responses; the first is "Model A" in pass one. */
  responses: readonly [{ id: string; content: string }, { id: string; content: string }];
  run: RunPrompt;
}

async function onePass(run: RunPrompt, judgeId: string, prompt: string): Promise<JudgePass> {
  const first = await run(judgeId, prompt);
  try {
    return parseJudgePass(first);
  } catch (err) {
    if (!(err instanceof JudgeParseError)) throw err;
    // One retry: small models often add prose the first time.
    return parseJudgePass(await run(judgeId, prompt + JSON_RETRY_SUFFIX));
  }
}

/** Judge two answers twice, swapping their order, and combine the passes. */
export async function runJudge({ question, judgeProviderId, responses, run }: JudgeInput): Promise<JudgeVerdict> {
  const [x, y] = responses;
  if (x.id === y.id) throw new Error("Judge needs two different responses");
  const [pass1, pass2] = await Promise.all([
    onePass(run, judgeProviderId, buildJudgePrompt(question, x.content, y.content)),
    onePass(run, judgeProviderId, buildJudgePrompt(question, y.content, x.content)),
  ]);
  return combinePasses(judgeProviderId, [x.id, y.id], pass1, pass2);
}
