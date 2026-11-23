/**
 * The only module that talks to the native host. Everything else imports
 * these typed functions, which keeps components testable (mock this file)
 * and the IPC surface easy to audit.
 */
import { Channel, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { demoApi } from "./demoApi";
import type { DetectedApp, SetupStep } from "@core/apps/catalog";
import type { LocalEndpoint } from "@core/providers/endpoint";
import type { VerdictRecord } from "@core/insights/leaderboard";
import type { Fact, FactStatus, MemoryInput, NewFact } from "@core/memory/memory";
import type { TopicInput, TopicSet } from "@core/topics/topics";
import type { Conversation, ConversationSummary, DetectedProvider, JudgeVerdict, Message, Source } from "@core/types";

/** Local agent tools whose session folders Carryover can read. */
export type SessionSource = Extract<Source, "claude-code" | "codex" | "antigravity">;
/** Actions a Play button can ask the host to run. The host builds the command. */
export type RunAction =
  | { kind: "setup"; appId: string; step: SetupStep }
  | { kind: "mcpAdd"; client: "claude-code" | "codex" }
  | { kind: "openApp"; app: string; conversationId?: number };
export interface ActionPlan {
  command?: string | null;
  dir?: string | null;
  url?: string | null;
}

export type SettingKey = "consent" | "endpoints" | "autoSync" | "topicConsent" | "memoryConsent" | "chatLinks";
export type MemoryTarget = "claude-code" | "codex";

export interface SearchHit {
  conversationId: number;
  source: Source;
  title: string;
  updatedAt: string;
  /** Matching text with hits wrapped in [ ]; empty for title-only matches. */
  snippet: string;
}

export interface SavedPrompt {
  id: number;
  name: string;
  text: string;
  createdAt: string;
}

export interface MemoryFileStatus {
  path: string;
  exists: boolean;
  /** Text inside the Carryover section, if present. */
  section: string | null;
}

export interface McpInfo {
  serverPath: string | null;
  dbPath: string;
}

export interface TopicSetMeta {
  id: number;
  providerId: string;
  providerLabel: string;
  conversationCount: number;
  createdAt: string;
  topicCount: number;
}

export interface SessionFile {
  path: string;
  mtimeMs: number;
  size: number;
}

export interface UpsertStats {
  inserted: number;
  updated: number;
  unchanged: number;
}

export interface ResponseRecord {
  providerId: string;
  status: "done" | "error";
  content: string;
  error?: string;
  durationMs?: number;
}

type RunEvent = { type: "chunk"; text: string };

export const isTauri = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/**
 * Browser preview (`pnpm dev` opened in a normal browser): sample data instead
 * of the desktop host, for UI work, screenshots and end-to-end tests.
 * `import.meta.env.DEV` is false in release builds, so this is compiled out.
 */
export const isDemo = () => import.meta.env.DEV && !isTauri();

const tauriApi = {
  detectProviders: () => invoke<DetectedProvider[]>("detect_providers"),

  /** Run a prompt; `onChunk` receives streamed text. Resolves with the full reply. */
  runPrompt(providerId: string, prompt: string, opts: { runId?: string; onChunk?: (t: string) => void } = {}) {
    const channel = new Channel<RunEvent>();
    channel.onmessage = (e) => opts.onChunk?.(e.text);
    return invoke<string>("run_prompt", {
      runId: opts.runId ?? crypto.randomUUID(),
      providerId,
      prompt,
      onEvent: channel,
    });
  },

  cancelRun: (runId: string) => invoke<boolean>("cancel_run", { runId }),

  detectApps: () => invoke<DetectedApp[]>("detect_apps"),

  listSessions: (source: SessionSource, force = false) => invoke<SessionFile[]>("list_sessions", { source, force }),
  readSession: (source: SessionSource, path: string) => invoke<string>("read_session", { source, path }),
  markSessionsImported: (files: [string, number][]) => invoke<void>("mark_sessions_imported", { files }),

  async getSetting<T>(key: SettingKey): Promise<T | null> {
    const raw = await invoke<string | null>("get_setting", { key });
    return raw === null ? null : (JSON.parse(raw) as T);
  },
  setSetting: (key: Exclude<SettingKey, "endpoints" | "autoSync">, value: unknown) =>
    invoke<void>("set_setting", { key, value: JSON.stringify(value) }),
  listEndpoints: () => invoke<LocalEndpoint[]>("list_endpoints"),
  saveEndpoints: (endpoints: LocalEndpoint[]) => invoke<void>("save_endpoints", { endpoints }),
  /** Turn the folder watcher on or off (persisted). */
  setAutoSync: (enabled: boolean) => invoke<void>("set_auto_sync", { enabled }),
  /** Called when a watched app's chats changed and then went quiet. Returns an unsubscribe function. */
  onSourcesChanged: (cb: (source: SessionSource) => void) =>
    listen<SessionSource>("sources-changed", (e) => cb(e.payload)),
  /** Opens a terminal running an allow-listed setup command; returns the command. */
  runSetupStep: (appId: string, step: SetupStep) => invoke<string>("run_setup_step", { appId, step }),
  /** What a Play button would run (built by the host from its allow-list). */
  actionPlan: (action: RunAction) => invoke<ActionPlan>("action_plan", { action }),
  /** Run it, after the user approved it. */
  runAction: (action: RunAction) => invoke<ActionPlan>("run_action", { action }),

  search: (query: string) => invoke<SearchHit[]>("search", { query }),
  /** Delete a chat from Carryover and never import it again (source files untouched). */
  forgetConversation: (conversationId: number) => invoke<void>("forget_conversation", { conversationId }),
  listVerdicts: () => invoke<VerdictRecord[]>("list_verdicts"),

  /** Title + the user's own messages (max 1,500 chars, cut by the host) per chat. */
  /** With `full`, each chat's user text comes whole (up to the host's limit) instead of its first 1,500 characters. */
  memoryInputs: (onlyNew: boolean, full = false) => invoke<MemoryInput[]>("memory_inputs", { onlyNew, full }),
  markMemoryProcessed: (conversationIds: number[]) => invoke<void>("mark_memory_processed", { conversationIds }),
  saveFacts: (facts: NewFact[]) => invoke<number[]>("save_facts", { facts }),
  listFacts: () => invoke<Fact[]>("list_facts"),
  setFactStatus: (id: number, status: FactStatus) => invoke<void>("set_fact_status", { id, status }),
  updateFactText: (id: number, text: string) => invoke<void>("update_fact_text", { id, text }),
  deleteFact: (id: number) => invoke<void>("delete_fact", { id }),
  memoryFileStatus: (target: MemoryTarget) => invoke<MemoryFileStatus>("memory_file_status", { target }),
  /** Writes only Carryover's marked section; returns the file path. */
  writeMemoryFile: (target: MemoryTarget, section: string) => invoke<string>("write_memory_file", { target, section }),
  removeMemorySection: (target: MemoryTarget) => invoke<void>("remove_memory_section", { target }),
  mcpInfo: () => invoke<McpInfo>("mcp_info"),
  /** Encrypted backup of everything, written to the Downloads folder. */
  createBackup: (password: string) => invoke<{ path: string; bytes: number }>("create_backup", { password }),
  /** Restore from backup bytes (sent raw, not as JSON); the page should reload afterwards. */
  restoreBackup: (bytes: Uint8Array, password: string) =>
    invoke<void>("restore_backup", bytes, { headers: { "x-carryover-password": password } }),
  listPrompts: () => invoke<SavedPrompt[]>("list_prompts"),
  savePrompt: (name: string, text: string) => invoke<number>("save_prompt", { name, text }),
  deletePrompt: (id: number) => invoke<void>("delete_prompt", { id }),

  /** Title + first 200 chars of the first user message per chat (cut by the host). */
  listTopicInputs: () => invoke<TopicInput[]>("list_topic_inputs"),
  saveTopicSet: (providerId: string, providerLabel: string, conversationCount: number, topics: TopicSet) =>
    invoke<number>("save_topic_set", { providerId, providerLabel, conversationCount, topics }),
  listTopicSets: () => invoke<TopicSetMeta[]>("list_topic_sets"),
  getTopicSet: (id: number) => invoke<TopicSet>("get_topic_set", { id }),
  deleteTopicSet: (id: number) => invoke<void>("delete_topic_set", { id }),

  saveConversations: (conversations: Conversation[]) => invoke<UpsertStats>("save_conversations", { conversations }),
  listConversations: () => invoke<ConversationSummary[]>("list_conversations"),
  getMessages: (conversationId: number) => invoke<Message[]>("get_messages", { conversationId }),

  saveComparison: (prompt: string, responses: ResponseRecord[]) =>
    invoke<{ comparisonId: number; responseIds: number[] }>("save_comparison", { prompt, responses }),
  saveVerdict: (comparisonId: number, verdict: JudgeVerdict) =>
    invoke<number>("save_verdict", { comparisonId, judgeProviderId: verdict.judgeProviderId, verdict }),
  saveExplanation: (responseId: number, providerId: string, quote: string, answer: string) =>
    invoke<number>("save_explanation", { responseId, providerId, quote, answer }),
};

export type Api = typeof tauriApi;

// `import.meta.env.DEV` must appear literally here so release builds fold it
// to `false` and drop the demo module entirely.
export const api: Api = import.meta.env.DEV && !isTauri() ? demoApi : tauriApi;
