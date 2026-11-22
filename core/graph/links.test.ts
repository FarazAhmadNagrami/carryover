// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { ConversationSummary, Source } from "../types";
import { buildToolGraph } from "./build";
import { addLink, hubSource, liveLinks, removeLink, type ChatLink } from "./links";

const conv = (id: number, source: Source): ConversationSummary => ({
  id,
  source,
  externalId: `e${id}`,
  title: `Chat ${id}`,
  createdAt: "2026-11-01T00:00:00Z",
  updatedAt: `2026-11-0${id}T00:00:00Z`,
  messageCount: 2,
});
const convs = [conv(1, "claude"), conv(2, "codex"), conv(3, "claude")];
const link = (conversationId: number, target: Source): ChatLink => ({
  conversationId,
  target,
  at: "2026-11-20T00:00:00Z",
});

describe("chat links", () => {
  it("adds once per chat and app, and never back to the chat's own app", () => {
    let links = addLink([], link(1, "codex"), convs);
    links = addLink(links, link(1, "codex"), convs);
    expect(links).toHaveLength(1);
    expect(addLink(links, link(1, "claude"), convs)).toBe(links);
    expect(addLink(links, link(99, "codex"), convs)).toBe(links);
    expect(addLink(links, link(1, "chatgpt"), convs)).toHaveLength(2);
    expect(removeLink(links, 1, "codex")).toEqual([]);
  });

  it("drops links to forgotten chats and bad saved data", () => {
    expect(liveLinks([link(1, "codex"), link(42, "codex")], convs)).toEqual([link(1, "codex")]);
    expect(liveLinks(null, convs)).toEqual([]);
    expect(liveLinks("junk" as unknown as ChatLink[], convs)).toEqual([]);
  });

  it("reads app hubs only", () => {
    expect(hubSource("hub-claude-code")).toBe("claude-code");
    expect(hubSource("hub-codex")).toBe("codex");
    expect(hubSource("topic-1")).toBeNull();
    expect(hubSource("c12")).toBeNull();
    expect(hubSource(undefined)).toBeNull();
  });
});

describe("tool graph with carried-over chats", () => {
  it("shows the chat under both apps, joined by a link edge", () => {
    const g = buildToolGraph(convs, [link(1, "codex")]);
    expect(g.nodes.filter((n) => n.conversationId === 1).map((n) => n.id)).toEqual(["c1", "l1-codex"]);
    const copy = g.nodes.find((n) => n.id === "l1-codex")!;
    expect(copy.copiedFrom).toBe("claude");
    expect(g.edges).toContainEqual({ id: "hub-codex-l1-codex", source: "hub-codex", target: "l1-codex", kind: "hub" });
    expect(g.edges).toContainEqual({ id: "link-l1-codex", source: "c1", target: "l1-codex", kind: "link" });
    expect(g.nodes.find((n) => n.id === "hub-codex")!.label).toBe("Codex · 1 + 1");
    expect(g.nodes.find((n) => n.id === "hub-claude")!.label).toBe("Claude · 2");
    expect(new Set(g.nodes.map((n) => n.id)).size).toBe(g.nodes.length);
  });

  it("gives an app with only carried-over chats its own hub", () => {
    const g = buildToolGraph(convs, [link(2, "chatgpt")]);
    expect(g.nodes.find((n) => n.id === "hub-chatgpt")!.label).toBe("ChatGPT · 0 + 1");
  });
});
