import type { Message } from "../types";

export const TITLE_MAX = 80;

/** First line of a message, trimmed to a readable title. */
export function titleFrom(text: string | undefined, fallback = "Untitled chat"): string {
  const line =
    (text ?? "")
      .split(/\r?\n/)
      .find((l) => l.trim())
      ?.trim() ?? "";
  if (!line) return fallback;
  return line.length > TITLE_MAX ? `${line.slice(0, TITLE_MAX - 1).trimEnd()}…` : line;
}

/** Unix seconds (ChatGPT) or ISO string (Claude) -> ISO string. */
export function toIso(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return new Date(value * 1000).toISOString();
  if (typeof value === "string") {
    const d = new Date(value);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  return undefined;
}

/** Used when a source has no usable timestamp at all. */
export const UNKNOWN_DATE = new Date(0).toISOString();

/** Merge consecutive messages from the same role (streamed chunks, tool turns). */
export function mergeConsecutive(messages: Message[]): Message[] {
  const out: Message[] = [];
  for (const m of messages) {
    const content = m.content.trim();
    if (!content) continue;
    const prev = out.at(-1);
    if (prev && prev.role === m.role) prev.content += `\n\n${content}`;
    else out.push({ ...m, content });
  }
  return out;
}

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
