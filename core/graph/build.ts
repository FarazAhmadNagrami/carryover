import type { TopicSet } from "../topics/topics";
import type { ConversationSummary, Source } from "../types";
import type { ChatLink } from "./links";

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

export type GraphView = "session" | "topic" | "tool" | "time" | "project";

/** Auto mode: few chats read best as sessions; many need grouping. */
export const AUTO_SESSION_LIMIT = 30;
export function autoView(conversationCount: number, hasTopics: boolean): GraphView {
  if (conversationCount < AUTO_SESSION_LIMIT) return "session";
  return hasTopics ? "topic" : "tool";
}

/** Distinct, readable hub colours for topics (sessions keep their app colour). */
const TOPIC_COLORS = ["#0ea5e9", "#f59e0b", "#14b8a6", "#e11d48", "#6366f1", "#84cc16", "#d946ef", "#64748b"];

/** Renderer-agnostic graph. The UI maps this onto React Flow nodes/edges. */
export interface GraphNode {
  id: string;
  kind: "session" | "hub";
  label: string;
  /** App the chat came from; absent on topic hubs. */
  source?: Source;
  /** Topic name, on topic hubs. */
  topic?: string;
  color: string;
  position: { x: number; y: number };
  /** Present on session nodes. */
  conversationId?: number;
  meta?: { project?: string; updatedAt?: string; messageCount?: number };
  /** On a carried-over copy: the app the original chat lives in. */
  copiedFrom?: Source;
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  kind: "same-project" | "hub" | "link";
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

interface Cluster {
  id: string;
  label: string;
  color: string;
  source?: Source;
  topic?: string;
  convs: ConversationSummary[];
  /** Chats carried over to this cluster's app from another one. */
  copies?: ConversationSummary[];
}

/**
 * One hub per cluster with its conversations on concentric rings around it.
 * Ring radii and capacities come from the card size, so cards never overlap
 * (positions are card centres converted to React Flow's top-left).
 */
function clusterGraph(clusters: Cluster[]): Graph {
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  let left = 0; // left edge of the next cluster

  for (const cl of clusters) {
    const own = [...cl.convs].sort(byUpdatedDesc);
    const copies = [...(cl.copies ?? [])].sort(byUpdatedDesc);
    const list = [...own, ...copies];
    if (list.length === 0) continue;

    const rings = ringSizes(list.length);
    const extent = ringRadius(rings.length - 1) + NODE_W / 2; // half-width of this cluster
    const cx = left + extent;
    nodes.push({
      id: cl.id,
      kind: "hub",
      label: `${cl.label} · ${own.length}${copies.length ? ` + ${copies.length}` : ""}`,
      source: cl.source,
      topic: cl.topic,
      color: cl.color,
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
        const px = Math.round(x - NODE_W / 2);
        const py = Math.round(y - NODE_H / 2);
        if (idx < own.length) {
          // a chat sits in one cluster only, so node ids stay unique
          nodes.push(sessionNode(c, px, py));
          edges.push({ id: `${cl.id}-${c.id}`, source: cl.id, target: `c${c.id}`, kind: "hub" });
        } else {
          // carried-over copy: its own id, joined to the hub and to the original
          const id = `l${c.id}-${cl.source}`;
          nodes.push({ ...sessionNode(c, px, py), id, copiedFrom: c.source });
          edges.push({ id: `${cl.id}-${id}`, source: cl.id, target: id, kind: "hub" });
          edges.push({ id: `link-${id}`, source: `c${c.id}`, target: id, kind: "link" });
        }
      }
    });
    left = cx + extent + GAP * 6;
  }
  return { nodes, edges };
}

/**
 * Tool view: one hub per app that has conversations. Chats carried over to
 * another app also appear under that app, linked to the original.
 */
export function buildToolGraph(convs: ConversationSummary[], links: ChatLink[] = []): Graph {
  const byId = new Map(convs.map((c) => [c.id, c]));
  return clusterGraph(
    SOURCES.map((source) => ({
      id: `hub-${source}`,
      label: SOURCE_LABELS[source],
      color: SOURCE_COLORS[source],
      source,
      convs: convs.filter((c) => c.source === source),
      copies: links.flatMap((l) => {
        const c = byId.get(l.conversationId);
        return l.target === source && c && c.source !== source ? [c] : [];
      }),
    })),
  );
}

/**
 * Topic view: one hub per topic. Conversations imported after the topic set
 * was built (not in any topic) are grouped under "Not in a topic yet".
 */
export function buildTopicGraph(convs: ConversationSummary[], set: TopicSet): Graph {
  const byId = new Map(convs.map((c) => [c.id, c]));
  const placed = new Set<number>();
  const clusters: Cluster[] = set.topics.map((t, i) => ({
    id: `topic-${i}`,
    label: t.name,
    topic: t.name,
    color: TOPIC_COLORS[i % TOPIC_COLORS.length]!,
    convs: t.conversationIds.flatMap((id) => {
      const c = byId.get(id);
      if (!c || placed.has(id)) return [];
      placed.add(id);
      return [c];
    }),
  }));
  const unplaced = convs.filter((c) => !placed.has(c.id));
  if (unplaced.length) {
    clusters.push({ id: "topic-new", label: "Not in a topic yet", topic: "", color: "#94a3b8", convs: unplaced });
  }
  return clusterGraph(clusters);
}

/** Time view: one hub per month of last activity, oldest on the left. */
export function buildTimeGraph(convs: ConversationSummary[]): Graph {
  const months = new Map<string, ConversationSummary[]>();
  for (const c of convs) {
    const key = c.updatedAt.slice(0, 7); // YYYY-MM
    months.set(key, [...(months.get(key) ?? []), c]);
  }
  const keys = [...months.keys()].sort();
  return clusterGraph(
    keys.map((k, i) => ({
      id: `month-${k}`,
      label: new Date(`${k}-01T00:00:00Z`).toLocaleDateString(undefined, {
        year: "numeric",
        month: "short",
        timeZone: "UTC",
      }),
      color: TOPIC_COLORS[i % TOPIC_COLORS.length]!,
      convs: months.get(k)!,
    })),
  );
}

/** Last path segment of a working folder, for project hub labels. */
export function projectName(project: string): string {
  const parts = project.replace(/[\\/]+$/, "").split(/[\\/]/);
  return parts[parts.length - 1] || project;
}

/** Project view: one hub per working folder; chats without one (web chats) together. */
export function buildProjectGraph(convs: ConversationSummary[]): Graph {
  const groups = new Map<string, ConversationSummary[]>();
  for (const c of convs) {
    const key = c.project ? c.project.toLowerCase().replace(/\\/g, "/").replace(/\/+$/, "") : "";
    groups.set(key, [...(groups.get(key) ?? []), c]);
  }
  const keys = [...groups.keys()].sort((a, b) =>
    a === "" ? 1 : b === "" ? -1 : groups.get(b)!.length - groups.get(a)!.length || a.localeCompare(b),
  );
  return clusterGraph(
    keys.map((k, i) => ({
      id: `project-${i}`,
      label: k === "" ? "No project" : projectName(groups.get(k)![0]!.project!),
      color: k === "" ? "#94a3b8" : TOPIC_COLORS[i % TOPIC_COLORS.length]!,
      convs: groups.get(k)!,
    })),
  );
}

export function buildGraph(
  view: GraphView,
  convs: ConversationSummary[],
  topics?: TopicSet | null,
  links: ChatLink[] = [],
): Graph {
  if (view === "session") return buildSessionGraph(convs);
  if (view === "time") return buildTimeGraph(convs);
  if (view === "project") return buildProjectGraph(convs);
  if (view === "topic" && topics) return buildTopicGraph(convs, topics);
  return buildToolGraph(convs, links);
}
