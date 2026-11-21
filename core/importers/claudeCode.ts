import type { Conversation, Message } from "../types";
import { isRecord, mergeConsecutive, str, titleFrom, toIso, UNKNOWN_DATE } from "./util";

/**
 * Parse one Claude Code session file (~/.claude/projects/<dir>/<session>.jsonl).
 *
 * Each line is a JSON record. We keep what a person would call "the chat":
 * user prompts and assistant text. Tool calls, tool results, thinking blocks,
 * sub-agent sidechains and harness-injected messages are dropped.
 * Returns null for files without a single real user prompt.
 */
export function parseClaudeCodeSession(jsonl: string, fallbackId: string): Conversation | null {
  let sessionId: string | undefined;
  let customTitle: string | undefined;
  let aiTitle: string | undefined;
  let cwd: string | undefined;
  let model: string | undefined;
  let first: string | undefined;
  let last: string | undefined;
  const messages: Message[] = [];

  for (const line of jsonl.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let rec: unknown;
    try {
      rec = JSON.parse(line);
    } catch {
      continue; // a partially written last line is normal for a live session
    }
    if (!isRecord(rec)) continue;

    sessionId ??= str(rec.sessionId);
    if (rec.type === "custom-title") customTitle = str(rec.customTitle) ?? customTitle;
    if (rec.type === "ai-title") aiTitle = str(rec.aiTitle) ?? aiTitle;
    if ((rec.type !== "user" && rec.type !== "assistant") || rec.isSidechain === true || rec.isMeta === true) continue;

    const msg = rec.message;
    if (!isRecord(msg)) continue;
    const text = extractText(msg.content);
    if (!text || isHarnessText(text)) continue;

    const ts = str(rec.timestamp);
    if (ts) {
      first ??= ts;
      last = ts;
    }
    cwd ??= str(rec.cwd);
    if (rec.type === "assistant") {
      const m = str(msg.model);
      if (m && !m.startsWith("<")) model ??= m;
    }
    messages.push({ role: rec.type, content: text, createdAt: toIso(ts) });
  }

  const merged = mergeConsecutive(messages);
  const firstUser = merged.find((m) => m.role === "user");
  if (!firstUser) return null;

  return {
    source: "claude-code",
    externalId: sessionId ?? fallbackId,
    title: titleFrom(customTitle ?? aiTitle ?? firstUser.content),
    project: cwd,
    model,
    createdAt: toIso(first) ?? UNKNOWN_DATE,
    updatedAt: toIso(last) ?? toIso(first) ?? UNKNOWN_DATE,
    messages: merged,
  };
}

/** String content, or the text blocks of an array of content blocks. */
function extractText(content: unknown): string {
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  return content
    .filter((b): b is { type: "text"; text: string } => isRecord(b) && b.type === "text" && typeof b.text === "string")
    .map((b) => b.text)
    .join("\n")
    .trim();
}

/** Slash-command echoes, hook output and other text the harness injects. */
const HARNESS_PREFIXES = [
  "<command-name>",
  "<command-message>",
  "<local-command-",
  "<system-reminder>",
  "<bash-input>",
  "<bash-stdout>",
  "[Request interrupted",
  "Caveat: The messages below were generated",
];
function isHarnessText(text: string): boolean {
  return HARNESS_PREFIXES.some((p) => text.startsWith(p));
}
