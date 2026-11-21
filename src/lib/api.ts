/**
 * The only module that talks to the native host. Everything else imports
 * these typed functions, which keeps components testable (mock this file)
 * and the IPC surface easy to audit.
 */
import { Channel, invoke } from "@tauri-apps/api/core";
import type { Conversation, ConversationSummary, DetectedProvider, JudgeVerdict, Message } from "@core/types";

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

export const api = {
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

  listClaudeCodeSessions: (force = false) => invoke<SessionFile[]>("list_claude_code_sessions", { force }),
  readClaudeCodeSession: (path: string) => invoke<string>("read_claude_code_session", { path }),
  markClaudeCodeImported: (files: [string, number][]) => invoke<void>("mark_claude_code_imported", { files }),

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

export type Api = typeof api;
