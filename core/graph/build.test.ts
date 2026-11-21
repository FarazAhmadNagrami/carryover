// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { ConversationSummary, Source } from "../types";
import { buildSessionGraph, buildToolGraph, ringSizes, SOURCE_COLORS } from "./build";

let nextId = 1;
function conv(source: Source, updatedAt: string, project?: string): ConversationSummary {
  const id = nextId++;
  return { id, source, externalId: `e${id}`, title: `t${id}`, project, createdAt: updatedAt, updatedAt, messageCount: 2 };
}

describe("buildSessionGraph", () => {
  it("orders nodes newest first and colors them by source", () => {
    const old = conv("chatgpt", "2026-01-01T00:00:00Z");
    const recent = conv("claude", "2026-03-01T00:00:00Z");
    const g = buildSessionGraph([old, recent]);
    expect(g.nodes.map((n) => n.conversationId)).toEqual([recent.id, old.id]);
    expect(g.nodes[0]?.color).toBe(SOURCE_COLORS.claude);
    expect(g.nodes[1]?.color).toBe(SOURCE_COLORS.chatgpt);
  });

  it("chains sessions of the same project in time order", () => {
    const a = conv("claude-code", "2026-01-01T00:00:00Z", "C:/dev/x");
    const b = conv("claude-code", "2026-01-02T00:00:00Z", "C:/dev/x");
    const c = conv("claude-code", "2026-01-03T00:00:00Z", "C:/dev/x");
    const lone = conv("claude-code", "2026-01-04T00:00:00Z", "C:/dev/y");
    const g = buildSessionGraph([c, lone, a, b]);
    expect(g.edges.map((e) => [e.source, e.target])).toEqual([
      [`c${a.id}`, `c${b.id}`],
      [`c${b.id}`, `c${c.id}`],
    ]);
  });

  it("does not overlap nodes", () => {
    const g = buildSessionGraph(Array.from({ length: 20 }, (_, i) => conv("claude", `2026-01-${String(i + 1).padStart(2, "0")}T00:00:00Z`)));
    const keys = new Set(g.nodes.map((n) => `${n.position.x},${n.position.y}`));
    expect(keys.size).toBe(20);
  });
});

describe("buildToolGraph", () => {
  it("creates one hub per tool that has conversations", () => {
    const g = buildToolGraph([conv("claude", "2026-01-01T00:00:00Z"), conv("claude-code", "2026-01-01T00:00:00Z")]);
    expect(g.nodes.filter((n) => n.kind === "hub").map((n) => n.id)).toEqual(["hub-claude", "hub-claude-code"]);
    expect(g.edges.every((e) => e.kind === "hub")).toBe(true);
  });

  it("keeps clusters apart horizontally", () => {
    const g = buildToolGraph([
      ...Array.from({ length: 30 }, () => conv("claude", "2026-01-01T00:00:00Z")),
      ...Array.from({ length: 30 }, () => conv("chatgpt", "2026-01-01T00:00:00Z")),
    ]);
    const xs = (s: Source) => g.nodes.filter((n) => n.source === s).map((n) => n.position.x);
    expect(Math.max(...xs("claude"))).toBeLessThan(Math.min(...xs("chatgpt")));
  });

  it("returns an empty graph for no conversations", () => {
    expect(buildToolGraph([])).toEqual({ nodes: [], edges: [] });
  });
});

describe("ringSizes", () => {
  it("fills inner rings first and accounts for every node", () => {
    expect(ringSizes(0)).toEqual([]);
    expect(ringSizes(5)).toEqual([5]);
    expect(ringSizes(30)).toEqual([10, 18, 2]);
    expect(ringSizes(500).reduce((a, b) => a + b, 0)).toBe(500);
  });
});
