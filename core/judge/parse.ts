import { z } from "zod";
import type { JudgePass } from "../types";

const score = z.coerce.number().min(1).max(10);
const category = z.object({ a: score, b: score, reason: z.string().trim().min(1).max(400) });

/** Schema for one pass; every requested criterion id must be present. */
export function judgePassSchema(criteriaIds: readonly string[]) {
  return z.object({
    categories: z.object(Object.fromEntries(criteriaIds.map((id) => [id, category]))),
    winner: z
      .string()
      .transform((s) => s.trim().toUpperCase())
      .pipe(z.enum(["A", "B", "TIE"]))
      .transform((w) => (w === "TIE" ? "tie" : w) as JudgePass["winner"]),
    summary: z.string().trim().max(600).default(""),
  });
}

export class JudgeParseError extends Error {
  constructor(
    message: string,
    readonly raw: string,
  ) {
    super(message);
    this.name = "JudgeParseError";
  }
}

/**
 * Pull the first balanced JSON object out of model output. Models often wrap
 * JSON in prose or ```json fences; braces inside strings are handled.
 */
export function extractJsonObject(text: string): string | null {
  const start = text.indexOf("{");
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) return text.slice(start, i + 1);
  }
  return null;
}

export function parseJudgePass(raw: string, criteriaIds: readonly string[]): JudgePass {
  const json = extractJsonObject(raw);
  if (!json) throw new JudgeParseError("Judge reply contained no JSON object", raw);
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    throw new JudgeParseError("Judge reply was not valid JSON", raw);
  }
  const result = judgePassSchema(criteriaIds).safeParse(data);
  if (!result.success) {
    const issue = result.error.issues[0];
    throw new JudgeParseError(`Judge JSON had the wrong shape: ${issue?.path.join(".")} ${issue?.message}`, raw);
  }
  // Keep only the requested criteria, in the requested order.
  const categories = Object.fromEntries(criteriaIds.map((id) => [id, result.data.categories[id]!]));
  return { ...result.data, categories } as JudgePass;
}
