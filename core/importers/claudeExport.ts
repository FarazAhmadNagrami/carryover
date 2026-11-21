import type { Conversation, Message } from "../types";
import { isRecord, mergeConsecutive, str, titleFrom, toIso, UNKNOWN_DATE } from "./util";

/**
 * Parse `conversations.json` from the official claude.ai data export
 * (Settings → Privacy → Export data). Shape: array of
 * { uuid, name, created_at, updated_at, chat_messages: [{ sender, text, content[], created_at }] }.
 */
export function parseClaudeExport(data: unknown): Conversation[] {
  if (!Array.isArray(data)) throw new Error("Claude export: expected an array of conversations");
  const out: Conversation[] = [];
  for (const conv of data) {
    if (!isRecord(conv) || !Array.isArray(conv.chat_messages)) continue;
    const id = str(conv.uuid);
    if (!id) continue;

    const messages: Message[] = [];
    for (const m of conv.chat_messages) {
      if (!isRecord(m)) continue;
      const role = m.sender === "human" ? "user" : m.sender === "assistant" ? "assistant" : null;
      if (!role) continue;
      messages.push({ role, content: messageText(m), createdAt: toIso(m.created_at) });
    }
    const merged = mergeConsecutive(messages);
    if (merged.length === 0) continue;

    const created = toIso(conv.created_at) ?? merged[0]?.createdAt ?? UNKNOWN_DATE;
    out.push({
      source: "claude",
      externalId: id,
      title: titleFrom(str(conv.name) || merged.find((m) => m.role === "user")?.content),
      createdAt: created,
      updatedAt: toIso(conv.updated_at) ?? created,
      messages: merged,
    });
  }
  return out;
}

/** Newer exports put text in content blocks; older ones only in `text`. */
function messageText(m: Record<string, unknown>): string {
  if (Array.isArray(m.content)) {
    const parts = m.content
      .filter((b) => isRecord(b) && b.type === "text" && typeof b.text === "string")
      .map((b) => (b as { text: string }).text);
    if (parts.length) return parts.join("\n");
  }
  return str(m.text) ?? "";
}
