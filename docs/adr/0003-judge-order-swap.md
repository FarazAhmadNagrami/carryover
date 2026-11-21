# ADR 0003: Judge twice with swapped order; only report consistent verdicts

* Status: accepted (2026-11-22)

## Context
LLM judges show position bias (they prefer whichever answer comes first or
second) and self-preference bias. A single pass therefore can't be trusted.

## Decision
* Anonymize answers as Model A / Model B; never name the products.
* Run two passes in parallel: [x, y] and [y, x].
* Score four fixed categories (accuracy, reasoning, completeness, clarity) from
  1 to 10, each with a one-line reason, plus an overall winner.
* Declare a winner only if both passes resolve to the same response, or both say
  tie. Otherwise show "No verdict" or "Inconsistent".
* Validate output with a strict schema and retry once on invalid JSON.
* Default the judge to a provider that wrote neither answer, and warn when the
  user picks one that did.

## Consequences
* Each judgement costs two judge calls.
* Inconsistent results are shown as such. That is useful information, and V3's
  personal leaderboard will count only consistent verdicts.
