import type { Conversation } from "../types";

/** Inclusive date range for imports. Either end may be open. ISO strings. */
export interface DateRange {
  since?: string;
  until?: string;
}

/**
 * True if the conversation was active at some point inside the range:
 * it started before the range ends and was last updated after it starts.
 * (A long chat begun earlier that continued into the range counts.)
 */
export function activeInRange(c: Pick<Conversation, "createdAt" | "updatedAt">, r: DateRange): boolean {
  if (r.since && c.updatedAt < r.since) return false;
  if (r.until && c.createdAt > r.until) return false;
  return true;
}

/**
 * A file not modified since `since` can't contain activity after it,
 * so it can be skipped without reading.
 */
export function fileMaySpanRange(mtimeMs: number, r: DateRange): boolean {
  return !r.since || mtimeMs <= 0 || mtimeMs >= Date.parse(r.since);
}

/** "2026-11-01" from a date input -> start / end of that day in local time, as ISO. */
export function dayStart(day: string): string {
  return new Date(`${day}T00:00:00`).toISOString();
}
export function dayEnd(day: string): string {
  return new Date(`${day}T23:59:59.999`).toISOString();
}

export function validateRange(r: DateRange): string | null {
  if (r.since && Number.isNaN(Date.parse(r.since))) return "Start date is not valid.";
  if (r.until && Number.isNaN(Date.parse(r.until))) return "End date is not valid.";
  if (r.since && r.until && r.since > r.until) return "Start date must be before the end date.";
  return null;
}
