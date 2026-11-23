/**
 * In-memory stand-in for the desktop host, used only in the browser preview
 * (see `isDemo` in api.ts). Data is made up; nothing is read from disk.
 */
import type { DetectedApp } from "@core/apps/catalog";
import { defaultCriteria } from "@core/judge/criteria";
import type { LocalEndpoint } from "@core/providers/endpoint";
import type { Conversation, ConversationSummary, DetectedProvider, Message, Source } from "@core/types";
import type { TopicSet } from "@core/topics/topics";
import type { Fact } from "@core/memory/memory";
import type {
  ActionPlan,
  Api,
  MemoryTarget,
  RunAction,
  SavedPrompt,
  SessionSource,
  TopicSetMeta,
  UpsertStats,
} from "./api";

// A made-up person (a data scientist), so the preview and the promo video
// never resemble anyone's real history.
const TOPICS = [
  "Monorepo build caching",
  "LoRA fine-tuning plan",
  "RAG eval pipeline",
  "Churn model with XGBoost",
  "Feature store design",
  "Rate limiting the API",
  "Vector database comparison",
  "Kubernetes GPU scheduling",
  "Postgres index tuning",
  "Marathon training plan",
  "Sourdough starter tips",
  "Weekend trip to Kyoto",
];

function makeConversations(): ConversationSummary[] {
  const plan: [Source, number][] = [
    ["claude-code", 26],
    ["codex", 18],
    ["chatgpt", 12],
    ["claude", 8],
    ["antigravity", 5],
  ];
  const out: ConversationSummary[] = [];
  let id = 1;
  for (const [source, n] of plan) {
    for (let i = 0; i < n; i++, id++) {
      const day = String(1 + ((id * 7) % 28)).padStart(2, "0");
      const month = String(7 + (id % 5)).padStart(2, "0");
      const when = `2026-${month}-${day}T10:00:00.000Z`;
      out.push({
        id,
        source,
        externalId: `demo-${id}`,
        title: `${TOPICS[id % TOPICS.length]}${i > TOPICS.length ? ` (${i})` : ""}`,
        project: source === "claude-code" || source === "codex" ? `C:/dev/project-${id % 4}` : undefined,
        createdAt: when,
        updatedAt: when,
        messageCount: 4 + ((id * 13) % 300),
      });
    }
  }
  return out;
}

let conversations = makeConversations();
let endpoints: LocalEndpoint[] = [];
const settings: Record<string, string> = { consent: JSON.stringify({ version: 1, acceptedAt: "demo" }) };

const topicSets: (TopicSetMeta & { topics: TopicSet })[] = [];
let facts: Fact[] = [];
const memoryFiles: Record<MemoryTarget, string | null> = { "claude-code": null, codex: null };
let prompts: SavedPrompt[] = [
  {
    id: 1,
    name: "Code review",
    text: "Review this code for bugs and security issues:\n\n",
    createdAt: "2026-11-01T00:00:00Z",
  },
];

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Judge prompts get valid judge JSON back; everything else gets a canned answer. */
function fakeReply(providerId: string, prompt: string): string {
  if (prompt.includes("You are an impartial judge")) {
    const ids = [...prompt.matchAll(/^- "([a-z0-9-]+)"/gm)].map((m) => m[1]!);
    const keys = ids.length ? ids : defaultCriteria().map((c) => c.id);
    // Prefer whichever answer mentions "trade-offs", so the verdict is consistent across the swap.
    const a = prompt.slice(prompt.indexOf("## Model A"), prompt.indexOf("## Model B"));
    const aBetter = a.includes("trade-offs");
    const c = {
      a: aBetter ? 8 : 6,
      b: aBetter ? 6 : 8,
      reason: aBetter ? "Model A explains the trade-offs." : "Model B explains the trade-offs.",
    };
    return JSON.stringify({
      categories: Object.fromEntries(keys.map((k) => [k, c])),
      winner: aBetter ? "A" : "B",
      summary: "",
    });
  }
  if (prompt.includes("organizing a person's AI chat history into topics")) {
    const lines = prompt.split("\n").filter((l) => /^c\d+ \| /.test(l));
    const groups: Record<string, string[]> = {};
    for (const l of lines) {
      const [key, title = ""] = l.split(" | ");
      const t = title.toLowerCase();
      const name = /lora|rag|churn|feature|vector/.test(t)
        ? "Machine learning"
        : /api|kubernetes|postgres/.test(t)
          ? "Infrastructure"
          : /trip|kyoto/.test(t)
            ? "Travel"
            : /monorepo|caching/.test(t)
              ? "Developer tooling"
              : /marathon|sourdough/.test(t)
                ? "Hobbies"
                : "Other";
      (groups[name] ??= []).push(key!);
    }
    return JSON.stringify({
      topics: Object.entries(groups).map(([name, chats]) => ({ name, description: name, chats })),
    });
  }
  if (prompt.includes("building a long-term memory of a person")) {
    const keys = [...prompt.matchAll(/^### (c\d+):/gm)].map((m) => m[1]!);
    return JSON.stringify({
      facts: [
        {
          text: "Prefers PyTorch over TensorFlow",
          category: "preference",
          confidence: 0.85,
          chats: keys.slice(0, 2),
        },
        {
          text: "Is fine-tuning a support chatbot with LoRA",
          category: "project",
          confidence: 0.9,
          chats: keys.slice(0, 3),
        },
        { text: "Runs experiments on a single A100 GPU", category: "tool", confidence: 0.6, chats: keys.slice(1, 2) },
        { text: "Prefers notebooks for exploring data", category: "preference", confidence: 0.5, chats: keys.slice(2, 3) },
        { text: "Prefers plain scripts over notebooks", category: "preference", confidence: 0.7, chats: keys.slice(3, 4) },
      ].filter((f) => f.chats.length),
    });
  }
  if (prompt.includes("List everything you know about me")) {
    // Only the memory pack (if included) has "- " lines; answer from it.
    const known = prompt
      .split("\n")
      .filter((l) => l.startsWith("- "))
      .map((l) => l.replace(/ _\(from .*\)_$/, ""));
    return known.length ? known.join("\n") : "I don't know anything about you yet.";
  }
  if (prompt.includes("Find pairs that contradict")) {
    const a = prompt.match(/^(f\d+): Prefers notebooks/m)?.[1];
    const b = prompt.match(/^(f\d+): Prefers plain scripts/m)?.[1];
    return JSON.stringify({ conflicts: a && b ? [{ a, b, reason: "Notebooks vs scripts" }] : [] });
  }
  if (prompt.includes("Selected line to explain"))
    return "In plain words: this line means the answer is choosing the simpler option first.";
  return providerId === "codex-cli"
    ? "Short answer: use a token bucket per user and return 429 when it's empty."
    : "Use a token bucket per user. It allows short bursts while keeping the average rate fixed; the trade-offs are memory per user and clock skew across servers.";
}

export const demoApi: Api = {
  detectProviders: async () =>
    [
      { id: "claude-cli", kind: "claude-cli", version: "2.1.185", status: { state: "ready" } },
      { id: "codex-cli", kind: "codex-cli", version: "0.147.0", status: { state: "ready" } },
      { id: "gemini-cli", kind: "gemini-cli", status: { state: "missing" } },
      { id: "ollama", kind: "ollama", status: { state: "missing" } },
      ...endpoints.map((e): DetectedProvider => ({
        id: e.id,
        kind: "openai-compat",
        name: e.name,
        model: e.model,
        status: { state: "ready" },
      })),
    ] satisfies DetectedProvider[],

  async runPrompt(providerId, prompt, opts = {}) {
    const reply = fakeReply(providerId, prompt);
    for (const word of reply.split(/(?<= )/)) {
      await wait(15);
      opts.onChunk?.(word);
    }
    return reply;
  },
  cancelRun: async () => true,

  detectApps: async () =>
    [
      { id: "claude-code", installed: true, sessions: 26 },
      { id: "codex", installed: true, sessions: 44 },
      { id: "antigravity", installed: true, sessions: 5 },
      { id: "claude-app", installed: true },
      { id: "kimi-code", installed: true },
    ] satisfies DetectedApp[],
  listSessions: async (_source: SessionSource) => [],
  readSession: async () => "",
  markSessionsImported: async () => {},

  async getSetting<T>(key: string) {
    return key in settings ? (JSON.parse(settings[key]!) as T) : null;
  },
  setSetting: async (key, value) => {
    settings[key] = JSON.stringify(value);
  },
  listEndpoints: async () => endpoints,
  saveEndpoints: async (next) => {
    endpoints = next;
  },
  runSetupStep: async (appId, step) => `${appId}:${step} (demo: nothing runs)`,
  actionPlan: async (a) => demoPlan(a),
  runAction: async (a) => demoPlan(a),
  setAutoSync: async (enabled) => {
    settings.autoSync = JSON.stringify({ enabled });
  },
  onSourcesChanged: async () => () => {},

  search: async (query) => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return conversations
      .filter((c) => c.title.toLowerCase().includes(q))
      .slice(0, 50)
      .map((c) => ({ conversationId: c.id, source: c.source, title: c.title, updatedAt: c.updatedAt, snippet: "" }));
  },
  forgetConversation: async (id) => {
    conversations = conversations.filter((c) => c.id !== id);
  },
  listVerdicts: async () => {
    const v = (prompt: string, winner: "r1" | "r2", p1: string, p2: string, i: number) => ({
      comparisonId: i,
      prompt,
      createdAt: "2026-11-01T00:00:00Z",
      verdict: {
        judgeProviderId: "claude-cli",
        order: ["r1", "r2"] as [string, string],
        criteria: defaultCriteria(),
        overall: { winner, consistent: true },
        categories: defaultCriteria().map((c) => ({
          category: c.id,
          label: c.label,
          winner,
          consistent: true,
          scores: {},
          reason: "",
        })),
        passes: [] as never,
        contestants: { r1: p1, r2: p2 },
      },
    });
    return [
      v("Fix this TypeScript bug in my API", "r2", "claude-cli", "codex-cli", 1),
      v("Refactor this python function", "r2", "claude-cli", "codex-cli", 2),
      v("Write a cover letter", "r1", "claude-cli", "codex-cli", 3),
      v("Write a blog post about Rust", "r1", "claude-cli", "codex-cli", 4),
      v("Compare the pros and cons of SQLite", "r1", "claude-cli", "codex-cli", 5),
    ];
  },
  memoryInputs: async () =>
    conversations.slice(0, 12).map((c, i) => ({
      conversationId: c.id,
      source: c.source,
      title: c.title,
      updatedAt: c.updatedAt,
      // Some sample chats are long, so the preview shows the Quick / Full choice.
      userText: `My question about ${c.title}. Contact me at demo@example.com${
        i % 3 === 0 ? `
${`More detail about ${c.title.toLowerCase()} and what I tried next. `.repeat(60)}` : ""
      }`,
    })),
  markMemoryProcessed: async () => {},
  saveFacts: async (next) => {
    let id = Math.max(0, ...facts.map((f) => f.id)) + 1;
    const ids = next.map(() => id++);
    facts = [...next.map((f, i) => ({ ...f, id: ids[i]!, status: "pending" as const })), ...facts];
    return ids;
  },
  listFacts: async () => facts,
  setFactStatus: async (id, status) => {
    facts = facts.map((f) => (f.id === id ? { ...f, status } : f));
  },
  updateFactText: async (id, text) => {
    facts = facts.map((f) => (f.id === id ? { ...f, text } : f));
  },
  deleteFact: async (id) => {
    facts = facts.filter((f) => f.id !== id);
  },
  memoryFileStatus: async (target) => ({
    path: target === "codex" ? "~/.codex/AGENTS.md" : "~/.claude/CLAUDE.md",
    exists: memoryFiles[target] !== null,
    section: memoryFiles[target],
  }),
  writeMemoryFile: async (target, section) => {
    memoryFiles[target] = section;
    return target === "codex" ? "~/.codex/AGENTS.md" : "~/.claude/CLAUDE.md";
  },
  removeMemorySection: async (target) => {
    memoryFiles[target] = null;
  },
  mcpInfo: async () => ({ serverPath: "C:\\Program Files\\Carryover\\carryover-mcp.exe", dbPath: "(demo)" }),
  createBackup: async () => ({ path: "Downloads/carryover-backup-demo.carryover", bytes: 1_048_576 }),
  restoreBackup: async () => {
    throw new Error("Restore isn't available in the browser preview.");
  },
  listPrompts: async () => prompts,
  savePrompt: async (name, text) => {
    const id = Math.max(0, ...prompts.map((p) => p.id)) + 1;
    prompts = [{ id, name, text, createdAt: new Date().toISOString() }, ...prompts];
    return id;
  },
  deletePrompt: async (id) => {
    prompts = prompts.filter((p) => p.id !== id);
  },
  listTopicInputs: async () =>
    conversations.map((c) => ({ conversationId: c.id, source: c.source, title: c.title, snippet: `About ${c.title}` })),
  saveTopicSet: async (providerId, providerLabel, conversationCount, topics) => {
    const id = topicSets.length + 1;
    topicSets.unshift({
      id,
      providerId,
      providerLabel,
      conversationCount,
      createdAt: new Date().toISOString(),
      topicCount: topics.topics.length,
      topics,
    });
    return id;
  },
  listTopicSets: async () => topicSets.map(({ topics: _t, ...meta }) => meta),
  getTopicSet: async (id) => topicSets.find((t) => t.id === id)!.topics,
  deleteTopicSet: async (id) => {
    const i = topicSets.findIndex((t) => t.id === id);
    if (i >= 0) topicSets.splice(i, 1);
  },

  saveConversations: async (convs: Conversation[]): Promise<UpsertStats> => {
    let nextId = Math.max(0, ...conversations.map((c) => c.id)) + 1;
    conversations = [
      ...conversations,
      ...convs.map(({ messages, ...c }) => ({ ...c, id: nextId++, messageCount: messages.length })),
    ];
    return { inserted: convs.length, updated: 0, unchanged: 0 };
  },
  listConversations: async () => conversations,
  getMessages: async (id): Promise<Message[]> => [
    { role: "user", content: `Sample chat #${id}: can you help me with this?` },
    { role: "assistant", content: "Sample answer. In the desktop app this shows your real imported chat." },
  ],

  saveComparison: async (_prompt, responses) => ({ comparisonId: 1, responseIds: responses.map((_, i) => i + 1) }),
  saveVerdict: async () => 1,
  saveExplanation: async () => 1,
};

/** Demo mirror of the host's allow-list (src-tauri/src/setup.rs). Nothing runs in the browser preview. */
function demoPlan(a: RunAction): ActionPlan {
  const server = String.raw`C:\Program Files\Carryover\carryover-mcp.exe`;
  if (a.kind === "mcpAdd")
    return { command: `${a.client === "codex" ? "codex" : "claude"} mcp add carryover -- "${server}"` };
  if (a.kind === "setup") return { command: `${a.appId} ${a.step}` };
  if (a.app === "claude") return { url: "https://claude.ai/new" };
  if (a.app === "chatgpt") return { url: "https://chatgpt.com/" };
  if (a.app === "claude-code" || a.app === "codex")
    return { command: a.app === "codex" ? "codex" : "claude", dir: String.raw`C:\dev\demo-project` };
  throw new Error(`Carryover can't open '${a.app}'`);
}
