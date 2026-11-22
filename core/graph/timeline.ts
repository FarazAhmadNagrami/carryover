import type { ConversationSummary } from "../types";

const DAY = 86_400_000;

/** First and last day (UTC midnight, ms) covered by the conversations. */
export function timelineBounds(convs: Pick<ConversationSummary, "createdAt" | "updatedAt">[]): [number, number] | null {
  const times = convs.flatMap((c) => [Date.parse(c.createdAt), Date.parse(c.updatedAt)]).filter((t) => t > 0);
  if (times.length === 0) return null;
  const floor = (t: number) => Math.floor(t / DAY) * DAY;
  return [floor(Math.min(...times)), floor(Math.max(...times))];
}

/** Chats that had started by the end of the cutoff day ("what did I know by then?"). */
export function startedBy<T extends Pick<ConversationSummary, "createdAt">>(convs: T[], cutoffDayMs: number): T[] {
  const end = cutoffDayMs + DAY - 1;
  return convs.filter((c) => Date.parse(c.createdAt) <= end);
}

/** Split "[match] in text" snippets from search into plain and highlighted parts. */
export function snippetParts(snippet: string): { text: string; hit: boolean }[] {
  const parts: { text: string; hit: boolean }[] = [];
  const re = /\[([^\]]*)\]/g;
  let last = 0;
  for (let m = re.exec(snippet); m; m = re.exec(snippet)) {
    if (m.index > last) parts.push({ text: snippet.slice(last, m.index), hit: false });
    parts.push({ text: m[1]!, hit: true });
    last = m.index + m[0].length;
  }
  if (last < snippet.length) parts.push({ text: snippet.slice(last), hit: false });
  return parts;
}

export const DAY_MS = DAY;
