import type { Conversation, Message } from "../types";
import { isRecord, mergeConsecutive, str, titleFrom, toIso, UNKNOWN_DATE } from "./util";

/**
 * Parse `conversations.json` from the official ChatGPT data export
 * (Settings → Data controls → Export data).
 *
 * Each conversation stores messages as a tree in `mapping` (edits and
 * regenerations create branches). We follow `current_node` up to the root,
 * which is exactly the branch the user last saw.
 */
export function parseChatGptExport(data: unknown): Conversation[] {
  if (!Array.isArray(data)) throw new Error("ChatGPT export: expected an array of conversations");
  const out: Conversation[] = [];
  for (const conv of data) {
    if (!isRecord(conv) || !isRecord(conv.mapping)) continue;
    const id = str(conv.conversation_id) ?? str(conv.id);
    if (!id) continue;

    const messages = mergeConsecutive(walkCurrentBranch(conv.mapping, str(conv.current_node)));
    if (messages.length === 0) continue;

    const created = toIso(conv.create_time) ?? messages[0]?.createdAt ?? UNKNOWN_DATE;
    out.push({
      source: "chatgpt",
      externalId: id,
      title: titleFrom(str(conv.title) || messages.find((m) => m.role === "user")?.content),
      model: str(conv.default_model_slug),
      createdAt: created,
      updatedAt: toIso(conv.update_time) ?? created,
      messages,
    });
  }
  return out;
}

function walkCurrentBranch(mapping: Record<string, unknown>, currentNode: string | undefined): Message[] {
  // Fall back to the last node that has no children if current_node is absent.
  let nodeId =
    currentNode ??
    Object.keys(mapping).findLast((k) => {
      const n = mapping[k];
      return isRecord(n) && (!Array.isArray(n.children) || n.children.length === 0);
    });

  const chain: Message[] = [];
  const seen = new Set<string>();
  while (nodeId && !seen.has(nodeId)) {
    seen.add(nodeId);
    const node = mapping[nodeId];
    if (!isRecord(node)) break;
    const msg = toMessage(node.message);
    if (msg) chain.push(msg);
    nodeId = str(node.parent);
  }
  return chain.reverse();
}

function toMessage(raw: unknown): Message | null {
  if (!isRecord(raw) || !isRecord(raw.author) || !isRecord(raw.content)) return null;
  const role = raw.author.role;
  if (role !== "user" && role !== "assistant") return null; // drop system + tool messages
  if (isRecord(raw.metadata) && raw.metadata.is_visually_hidden_from_conversation === true) return null;

  const { content_type, parts } = raw.content;
  if ((content_type !== "text" && content_type !== "multimodal_text") || !Array.isArray(parts)) return null;
  const text = parts.filter((p): p is string => typeof p === "string").join("\n");
  return { role, content: text, createdAt: toIso(raw.create_time) };
}
