import type { Conversation, Message } from "../types";
import { isRecord, mergeConsecutive, str, titleFrom, toIso, UNKNOWN_DATE } from "./util";

/**
 * Parse one Codex conversation in rollout JSONL form: a CLI session file
 * (~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl) or a Codex app thread the host
 * converted from its SQLite store (which adds a `thread_title` record).
 *
 * Records are `{ timestamp, type, payload }`. We keep `response_item` messages
 * from the user and assistant (input_text / output_text). Reasoning, tool calls,
 * developer messages and the harness-injected environment context are dropped.
 */
export function parseCodexSession(jsonl: string, fallbackId: string): Conversation | null {
  let sessionId: string | undefined;
  let cwd: string | undefined;
  let model: string | undefined;
  let started: string | undefined;
  let threadTitle: string | undefined;
  let first: string | undefined;
  let last: string | undefined;
  const messages: Message[] = [];

  for (const line of jsonl.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let rec: unknown;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isRecord(rec) || !isRecord(rec.payload)) continue;
    const p = rec.payload;

    if (rec.type === "session_meta") {
      sessionId ??= str(p.id) ?? str(p.session_id);
      cwd ??= str(p.cwd);
      started ??= str(p.timestamp) ?? str(rec.timestamp);
      continue;
    }
    if (rec.type === "thread_title") {
      threadTitle ??= str(p.title)?.trim() || undefined;
      continue;
    }
    if (rec.type === "turn_context") {
      model ??= str(p.model);
      continue;
    }
    if (rec.type !== "response_item" || p.type !== "message") continue;
    if (p.role !== "user" && p.role !== "assistant") continue;

    const text = extractText(p.content);
    if (!text || isHarnessText(text)) continue;
    const ts = str(rec.timestamp);
    if (ts) {
      first ??= ts;
      last = ts;
    }
    messages.push({ role: p.role, content: text, createdAt: toIso(ts) });
  }

  const merged = mergeConsecutive(messages);
  const firstUser = merged.find((m) => m.role === "user");
  if (!firstUser) return null;

  return {
    source: "codex",
    externalId: sessionId ?? fallbackId,
    title: titleFrom(threadTitle ?? firstUser.content),
    project: cwd,
    model,
    createdAt: toIso(started) ?? toIso(first) ?? UNKNOWN_DATE,
    updatedAt: toIso(last) ?? toIso(started) ?? UNKNOWN_DATE,
    messages: merged,
  };
}

function extractText(content: unknown): string {
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  return content
    .filter((b) => isRecord(b) && (b.type === "input_text" || b.type === "output_text") && typeof b.text === "string")
    .map((b) => (b as { text: string }).text)
    .join("\n")
    .trim();
}

/** Context blocks Codex injects into the user turn. */
const HARNESS_TAGS = [
  "<environment_context",
  "<user_instructions",
  "<turn_aborted",
  "<user_shell_command",
  "<permissions",
];
function isHarnessText(text: string): boolean {
  const t = text.trimStart();
  return HARNESS_TAGS.some((tag) => t.startsWith(tag)) || t.startsWith("# AGENTS.md instructions");
}
