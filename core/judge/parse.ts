import { z } from "zod";
import type { JudgePass } from "../types";

const score = z.coerce.number().min(1).max(10);
const category = z.object({ a: score, b: score, reason: z.string().trim().min(1).max(400) });

export const JudgePassSchema = z.object({
  categories: z.object({
    accuracy: category,
    reasoning: category,
    completeness: category,
    clarity: category,
  }),
  winner: z
    .string()
    .transform((s) => s.trim().toUpperCase())
    .pipe(z.enum(["A", "B", "TIE"]))
    .transform((w) => (w === "TIE" ? "tie" : w) as JudgePass["winner"]),
  summary: z.string().trim().max(600).default(""),
});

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

export function parseJudgePass(raw: string): JudgePass {
  const json = extractJsonObject(raw);
  if (!json) throw new JudgeParseError("Judge reply contained no JSON object", raw);
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    throw new JudgeParseError("Judge reply was not valid JSON", raw);
  }
  const result = JudgePassSchema.safeParse(data);
  if (!result.success) {
    const issue = result.error.issues[0];
    throw new JudgeParseError(`Judge JSON had the wrong shape: ${issue?.path.join(".")} ${issue?.message}`, raw);
  }
  return result.data;
}
