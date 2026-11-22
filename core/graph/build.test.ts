// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { ConversationSummary, Source } from "../types";
import {
  autoView,
  buildProjectGraph,
  buildSessionGraph,
  buildTimeGraph,
  projectName,
  buildTopicGraph,
  buildToolGraph,
  NODE_H,
  NODE_W,
  ringSizes,
  SOURCE_COLORS,
  type GraphNode,
} from "./build";

let nextId = 1;
function conv(source: Source, updatedAt: string, project?: string): ConversationSummary {
  const id = nextId++;
  return {
    id,
    source,
    externalId: `e${id}`,
    title: `t${id}`,
    project,
    createdAt: updatedAt,
    updatedAt,
    messageCount: 2,
  };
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
    const g = buildSessionGraph(
      Array.from({ length: 20 }, (_, i) => conv("claude", `2026-01-${String(i + 1).padStart(2, "0")}T00:00:00Z`)),
    );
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
    expect(ringSizes(3)).toEqual([3]);
    const sizes = ringSizes(500);
    expect(sizes.reduce((a, b) => a + b, 0)).toBe(500);
    // outer rings hold more
    expect(sizes[2]!).toBeGreaterThan(sizes[0]!);
  });
});

/** Real rendered boxes: hubs ~200x44, session cards NODE_W x NODE_H. */
function overlaps(nodes: GraphNode[]): string[] {
  const box = (n: GraphNode) =>
    n.kind === "hub"
      ? { x: n.position.x, y: n.position.y, w: 200, h: 44 }
      : { x: n.position.x, y: n.position.y, w: NODE_W, h: NODE_H };
  const bad: string[] = [];
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const a = box(nodes[i]!);
      const b = box(nodes[j]!);
      if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h)
        bad.push(`${nodes[i]!.id}/${nodes[j]!.id}`);
    }
  }
  return bad;
}

describe("graph layouts never overlap cards", () => {
  it.each([1, 2, 5, 7, 8, 26, 44, 60, 120, 300])("tool view with %i conversations in one tool", (n) => {
    const g = buildToolGraph(Array.from({ length: n }, () => conv("claude-code", "2026-01-01T00:00:00Z")));
    expect(overlaps(g.nodes)).toEqual([]);
  });

  it("tool view with several tools side by side", () => {
    const sources = ["claude", "chatgpt", "claude-code", "codex", "antigravity"] as const;
    const convs = sources.flatMap((s, i) =>
      Array.from({ length: [3, 40, 26, 44, 5][i]! }, () => conv(s, "2026-01-01T00:00:00Z")),
    );
    expect(overlaps(buildToolGraph(convs).nodes)).toEqual([]);
  });

  it("session view", () => {
    const g = buildSessionGraph(
      Array.from({ length: 100 }, (_, i) => conv("codex", `2026-01-01T00:00:${String(i % 60).padStart(2, "0")}Z`)),
    );
    expect(overlaps(g.nodes)).toEqual([]);
  });
});

describe("buildTopicGraph", () => {
  it("makes one hub per topic and groups chats imported later separately", () => {
    const a = conv("codex", "2026-01-01T00:00:00Z");
    const b = conv("claude-code", "2026-01-02T00:00:00Z");
    const c = conv("chatgpt", "2026-01-03T00:00:00Z");
    const late = conv("codex", "2026-01-04T00:00:00Z");
    const g = buildTopicGraph([a, b, c, late], {
      topics: [
        { name: "Rust", description: "", conversationIds: [a.id, b.id, 999] }, // 999: deleted chat
        { name: "Travel", description: "", conversationIds: [c.id, a.id] }, // a listed twice
      ],
    });
    const hubs = g.nodes.filter((n) => n.kind === "hub");
    expect(hubs.map((h) => h.label)).toEqual(["Rust · 2", "Travel · 1", "Not in a topic yet · 1"]);
    const sessions = g.nodes.filter((n) => n.kind === "session");
    expect(new Set(sessions.map((n) => n.id)).size).toBe(sessions.length); // each chat once
    expect(sessions.find((n) => n.conversationId === b.id)?.color).toBe(SOURCE_COLORS["claude-code"]);
    expect(overlaps(g.nodes)).toEqual([]);
  });
});

describe("autoView", () => {
  it("uses sessions for small histories, topics (or tools) for large ones", () => {
    expect(autoView(10, true)).toBe("session");
    expect(autoView(75, true)).toBe("topic");
    expect(autoView(75, false)).toBe("tool");
  });
});

describe("buildTimeGraph", () => {
  it("groups by month, oldest first", () => {
    const g = buildTimeGraph([
      conv("codex", "2026-03-10T00:00:00Z"),
      conv("claude", "2026-01-05T00:00:00Z"),
      conv("codex", "2026-03-20T00:00:00Z"),
    ]);
    const hubs = g.nodes.filter((n) => n.kind === "hub");
    expect(hubs.map((h) => h.id)).toEqual(["month-2026-01", "month-2026-03"]);
    expect(hubs[1]?.label).toMatch(/· 2$/);
    expect(overlaps(g.nodes)).toEqual([]);
  });
});

describe("buildProjectGraph", () => {
  it("groups by folder regardless of slash style or case, web chats last", () => {
    const g = buildProjectGraph([
      conv("claude-code", "2026-01-01T00:00:00Z", "C:\\dev\\api"),
      conv("codex", "2026-01-02T00:00:00Z", "c:/dev/api/"),
      conv("claude-code", "2026-01-03T00:00:00Z", "C:\\dev\\web"),
      conv("chatgpt", "2026-01-04T00:00:00Z"),
    ]);
    const hubs = g.nodes.filter((n) => n.kind === "hub").map((h) => h.label);
    expect(hubs).toEqual(["api · 2", "web · 1", "No project · 1"]);
    expect(overlaps(g.nodes)).toEqual([]);
  });

  it("names projects by their last folder", () => {
    expect(projectName("C:\\Users\\me\\carryover\\")).toBe("carryover");
    expect(projectName("/home/me/site")).toBe("site");
  });
});
