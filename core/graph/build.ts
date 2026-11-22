import type { ConversationSummary, Source } from "../types";

/** Fixed per-source colors (spec: Claude orange, ChatGPT green, Claude Code blue). */
export const SOURCE_COLORS: Record<Source, string> = {
  claude: "#f97316",
  chatgpt: "#10b981",
  "claude-code": "#3b82f6",
  codex: "#8b5cf6",
};

export const SOURCE_LABELS: Record<Source, string> = {
  claude: "Claude",
  chatgpt: "ChatGPT",
  "claude-code": "Claude Code",
  codex: "Codex",
};

export type GraphView = "session" | "tool";

/** Renderer-agnostic graph. The UI maps this onto React Flow nodes/edges. */
export interface GraphNode {
  id: string;
  kind: "session" | "hub";
  label: string;
  source: Source;
  color: string;
  position: { x: number; y: number };
  /** Present on session nodes. */
  conversationId?: number;
  meta?: { project?: string; updatedAt?: string; messageCount?: number };
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  kind: "same-project" | "hub";
}

export interface Graph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

const SESSION_W = 240;
const SESSION_H = 110;
const SESSION_COLS = 6;

const byUpdatedDesc = (a: ConversationSummary, b: ConversationSummary) => b.updatedAt.localeCompare(a.updatedAt);

function sessionNode(c: ConversationSummary, x: number, y: number): GraphNode {
  return {
    id: `c${c.id}`,
    kind: "session",
    label: c.title,
    source: c.source,
    color: SOURCE_COLORS[c.source],
    position: { x, y },
    conversationId: c.id,
    meta: { project: c.project, updatedAt: c.updatedAt, messageCount: c.messageCount },
  };
}

/**
 * Session view: one node per conversation, newest first in a grid.
 * Conversations in the same project are chained in time order, so work that
 * spanned several sessions (and tools) shows up as a connected trail.
 */
export function buildSessionGraph(convs: ConversationSummary[]): Graph {
  const sorted = [...convs].sort(byUpdatedDesc);
  const nodes = sorted.map((c, i) =>
    sessionNode(c, (i % SESSION_COLS) * SESSION_W, Math.floor(i / SESSION_COLS) * SESSION_H),
  );

  const edges: GraphEdge[] = [];
  const byProject = new Map<string, ConversationSummary[]>();
  for (const c of sorted) {
    if (!c.project) continue;
    const list = byProject.get(c.project) ?? [];
    list.push(c);
    byProject.set(c.project, list);
  }
  for (const list of byProject.values()) {
    const chrono = [...list].reverse();
    for (let i = 1; i < chrono.length; i++) {
      const [a, b] = [chrono[i - 1]!, chrono[i]!];
      edges.push({ id: `p${a.id}-${b.id}`, source: `c${a.id}`, target: `c${b.id}`, kind: "same-project" });
    }
  }
  return { nodes, edges };
}

const SOURCES: Source[] = ["claude", "chatgpt", "claude-code", "codex"];
const RING_GAP = 150;
const FIRST_RING = 220;
const PER_RING_BASE = 10;

/**
 * Tool view: one hub per tool with its conversations on concentric rings
 * around it. Only tools with at least one conversation get a hub.
 */
export function buildToolGraph(convs: ConversationSummary[]): Graph {
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  let cx = 0;

  for (const source of SOURCES) {
    const list = convs.filter((c) => c.source === source).sort(byUpdatedDesc);
    if (list.length === 0) continue;

    const rings = ringSizes(list.length);
    const radius = FIRST_RING + (rings.length - 1) * RING_GAP;
    cx += radius; // leave room for this cluster's left half
    const hubId = `hub-${source}`;
    nodes.push({
      id: hubId,
      kind: "hub",
      label: `${SOURCE_LABELS[source]} · ${list.length}`,
      source,
      color: SOURCE_COLORS[source],
      position: { x: cx, y: 0 },
    });

    let idx = 0;
    rings.forEach((count, ring) => {
      const r = FIRST_RING + ring * RING_GAP;
      for (let k = 0; k < count; k++, idx++) {
        const angle = (2 * Math.PI * k) / count - Math.PI / 2;
        const c = list[idx]!;
        nodes.push(sessionNode(c, Math.round(cx + r * Math.cos(angle)), Math.round(r * Math.sin(angle))));
        edges.push({ id: `h${c.id}`, source: hubId, target: `c${c.id}`, kind: "hub" });
      }
    });
    cx += radius + SESSION_W; // right half + gap before the next cluster
  }
  return { nodes, edges };
}

/** How many nodes go on each ring; outer rings hold more. */
export function ringSizes(total: number): number[] {
  const sizes: number[] = [];
  let left = total;
  for (let ring = 0; left > 0; ring++) {
    const cap = PER_RING_BASE + ring * 8;
    sizes.push(Math.min(cap, left));
    left -= cap;
  }
  return sizes;
}

export function buildGraph(view: GraphView, convs: ConversationSummary[]): Graph {
  return view === "session" ? buildSessionGraph(convs) : buildToolGraph(convs);
}
