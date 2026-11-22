import type { ConversationSummary, Source } from "../types";

/**
 * A chat the user carried over to another app from the memory graph. The
 * original stays where it was (Carryover can't add to or delete from another
 * app's history), so the graph shows it under both apps, joined by a link.
 */
export interface ChatLink {
  conversationId: number;
  target: Source;
  /** ISO time the user carried it over. */
  at: string;
  /** Opening message written for the target app, so it can be pasted there again later. */
  prompt?: string;
}

/** Provider that can continue a chat inside Carryover, per target app. */
export const CONTINUE_PROVIDER: Partial<Record<Source, string>> = {
  "claude-code": "claude-cli",
  codex: "codex-cli",
};

/** Add a link, replacing an older one for the same chat and app. Linking a chat to its own app does nothing. */
export function addLink(links: ChatLink[], link: ChatLink, convs: ConversationSummary[]): ChatLink[] {
  const conv = convs.find((c) => c.id === link.conversationId);
  if (!conv || conv.source === link.target) return links;
  return [...links.filter((l) => !(l.conversationId === link.conversationId && l.target === link.target)), link];
}

export function removeLink(links: ChatLink[], conversationId: number, target: Source): ChatLink[] {
  return links.filter((l) => !(l.conversationId === conversationId && l.target === target));
}

/** Drop links whose chat is gone (forgotten) or that point back at the chat's own app. */
export function liveLinks(links: ChatLink[] | null | undefined, convs: ConversationSummary[]): ChatLink[] {
  if (!Array.isArray(links)) return [];
  const byId = new Map(convs.map((c) => [c.id, c]));
  return links.filter((l) => {
    const c = byId.get(l.conversationId);
    return !!c && c.source !== l.target;
  });
}

/** Read the hub a drop landed on: tool-view hubs have ids like "hub-codex". */
export function hubSource(nodeId: string | undefined): Source | null {
  const m = nodeId?.match(/^hub-(claude|chatgpt|claude-code|codex|antigravity)$/);
  return m ? (m[1] as Source) : null;
}
