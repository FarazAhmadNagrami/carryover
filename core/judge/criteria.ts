import type { JudgeCriterion } from "../types";

/** Built-in criteria the user can tick. The first four are on by default. */
export const PRESET_CRITERIA: readonly JudgeCriterion[] = [
  { id: "accuracy", label: "Accuracy", description: "Facts, code and claims are correct." },
  { id: "reasoning", label: "Reasoning", description: "The logic is sound and the steps follow." },
  { id: "completeness", label: "Completeness", description: "Covers everything the question asked." },
  { id: "clarity", label: "Clarity", description: "Easy to read and well organized." },
  { id: "conciseness", label: "Conciseness", description: "No padding; says it in as few words as needed." },
  { id: "code-quality", label: "Code quality", description: "Code is idiomatic, safe, runnable and maintainable." },
  { id: "creativity", label: "Creativity", description: "Original ideas or approaches." },
  { id: "safety", label: "Safety", description: "Avoids harmful, insecure or misleading advice." },
  { id: "beginner-friendly", label: "Beginner friendly", description: "Understandable without expert knowledge." },
];

export const DEFAULT_CRITERIA_IDS = ["accuracy", "reasoning", "completeness", "clarity"] as const;

export const MAX_CRITERIA = 8;
export const MAX_LABEL = 40;
export const MAX_INSTRUCTIONS = 500;

export function defaultCriteria(): JudgeCriterion[] {
  return PRESET_CRITERIA.filter((c) => (DEFAULT_CRITERIA_IDS as readonly string[]).includes(c.id));
}

/**
 * Turn a user-typed name into a criterion, or return an error message.
 * The id is a slug so it is a safe JSON key in the judge's reply.
 */
export function customCriterion(
  name: string,
  existing: readonly JudgeCriterion[],
): { criterion: JudgeCriterion } | { error: string } {
  const label = name.replace(/\s+/g, " ").trim();
  if (!label) return { error: "Type a name for the criterion." };
  if (label.length > MAX_LABEL) return { error: `Keep it under ${MAX_LABEL} characters.` };
  const slug = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  if (!slug) return { error: "Use letters or numbers in the name." };
  const id = `custom-${slug}`;
  if (existing.some((c) => c.id === id || c.label.toLowerCase() === label.toLowerCase())) {
    return { error: "That criterion is already in the list." };
  }
  if (existing.length >= MAX_CRITERIA) return { error: `Pick at most ${MAX_CRITERIA} criteria.` };
  return { criterion: { id, label, description: `Judge by: ${label}.` } };
}
