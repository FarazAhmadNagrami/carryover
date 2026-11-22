import type { ConversationSummary, Source } from "../types";

/** Fixed per-source colors (spec: Claude orange, ChatGPT green, Claude Code blue). */
export const SOURCE_COLORS: Record<Source, string> = {
  claude: "#f97316",
  chatgpt: "#10b981",
  "claude-code": "#3b82f6",
  codex: "#8b5cf6",
  antigravity: "#ec4899",
};

export const SOURCE_LABELS: Record<Source, string> = {
  claude: "Claude",
  chatgpt: "ChatGPT",
  "claude-code": "Claude Code",
  codex: "Codex",
  antigravity: "Antigravity",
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

const SESSION_W = 240; // NODE_W + gap
const SESSION_H = 110; // NODE_H + gap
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

const SOURCES: Source[] = ["claude", "chatgpt", "claude-code", "codex", "antigravity"];

/** Rendered size of a session card (GraphPage: w-52, two-line title + meta). */
export const NODE_W = 208;
export const NODE_H = 76;
const HUB_W = 200;
const HUB_H = 44;
const GAP = 16;
/**
 * Two cards overlap only if their centres are closer than (W+gap, H+gap) on
 * both axes, i.e. within a distance of at most this diagonal. Keeping every
 * pair of centres at least this far apart therefore guarantees no overlap.
 */
const MIN_CENTRE_DIST = Math.ceil(Math.hypot(NODE_W + GAP, NODE_H + GAP));
/** First ring clears the hub with the same diagonal rule. */
const FIRST_RING = Math.ceil(Math.hypot((HUB_W + NODE_W) / 2 + GAP, (HUB_H + NODE_H) / 2 + GAP)) + GAP;
const RING_GAP = MIN_CENTRE_DIST;

const ringRadius = (ring: number) => FIRST_RING + ring * RING_GAP;

/** How many cards fit on a ring so neighbours are at least MIN_CENTRE_DIST apart. */
export function ringCapacity(radius: number): number {
  return Math.max(1, Math.floor(Math.PI / Math.asin(Math.min(1, MIN_CENTRE_DIST / (2 * radius)))));
}

/** How many nodes go on each ring, filling inner rings first. */
export function ringSizes(total: number): number[] {
  const sizes: number[] = [];
  let left = total;
  for (let ring = 0; left > 0; ring++) {
    const cap = ringCapacity(ringRadius(ring));
    sizes.push(Math.min(cap, left));
    left -= cap;
  }
  return sizes;
}

/**
 * Tool view: one hub per tool with its conversations on concentric rings
 * around it. Ring radii and capacities come from the card size, so cards never
 * overlap (positions are card centres converted to React Flow's top-left).
 * Only tools with at least one conversation get a hub.
 */
export function buildToolGraph(convs: ConversationSummary[]): Graph {
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  let left = 0; // left edge of the next cluster

  for (const source of SOURCES) {
    const list = convs.filter((c) => c.source === source).sort(byUpdatedDesc);
    if (list.length === 0) continue;

    const rings = ringSizes(list.length);
    const extent = ringRadius(rings.length - 1) + NODE_W / 2; // half-width of this cluster
    const cx = left + extent;
    const hubId = `hub-${source}`;
    nodes.push({
      id: hubId,
      kind: "hub",
      label: `${SOURCE_LABELS[source]} · ${list.length}`,
      source,
      color: SOURCE_COLORS[source],
      position: { x: cx - HUB_W / 2, y: -HUB_H / 2 },
    });

    let idx = 0;
    rings.forEach((count, ring) => {
      const r = ringRadius(ring);
      // stagger alternate rings so spokes don't line up
      const offset = ring % 2 === 0 ? 0 : Math.PI / count;
      for (let k = 0; k < count; k++, idx++) {
        const angle = (2 * Math.PI * k) / count - Math.PI / 2 + offset;
        const c = list[idx]!;
        const x = cx + r * Math.cos(angle);
        const y = r * Math.sin(angle);
        nodes.push(sessionNode(c, Math.round(x - NODE_W / 2), Math.round(y - NODE_H / 2)));
        edges.push({ id: `h${c.id}`, source: hubId, target: `c${c.id}`, kind: "hub" });
      }
    });
    left = cx + extent + GAP * 6;
  }
  return { nodes, edges };
}

export function buildGraph(view: GraphView, convs: ConversationSummary[]): Graph {
  return view === "session" ? buildSessionGraph(convs) : buildToolGraph(convs);
}
