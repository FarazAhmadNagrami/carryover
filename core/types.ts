/**
 * Shared domain types. `core/` is pure TypeScript: no Tauri, no DOM, no I/O.
 * Everything here is serializable so it can cross the IPC boundary unchanged.
 */

/** Where a conversation originally came from. Drives graph colors. */
export type Source = "claude" | "chatgpt" | "claude-code" | "codex" | "antigravity";

export type Role = "user" | "assistant";

export interface Message {
  role: Role;
  content: string;
  /** ISO-8601, if the source records it. */
  createdAt?: string;
}

/** A normalized conversation, regardless of which product it came from. */
export interface Conversation {
  source: Source;
  /** The id the source product uses. (source, externalId) is unique. */
  externalId: string;
  title: string;
  /** Working directory for Claude Code; project name for claude.ai, if any. */
  project?: string;
  model?: string;
  createdAt: string;
  updatedAt: string;
  messages: Message[];
}

/** Stored conversation without its messages (what list/graph views need). */
export interface ConversationSummary extends Omit<Conversation, "messages"> {
  id: number;
  messageCount: number;
}

// ---------------------------------------------------------------- providers

/** "local" never leaves the machine; "cloud" sends the prompt to a vendor. */
export type Locality = "local" | "cloud";

export type ProviderKind = "claude-cli" | "codex-cli" | "gemini-cli" | "ollama" | "openai-compat";

export type ProviderStatus =
  | { state: "ready"; version?: string }
  | { state: "missing" }
  | { state: "signed-out"; hint: string }
  | { state: "error"; message: string };

/** What the host reports after probing the machine. */
export interface DetectedProvider {
  id: string;
  kind: ProviderKind;
  /** Model passed to the CLI / Ollama, or undefined for the CLI default. */
  model?: string;
  /** Display name for user-configured providers (local endpoints). */
  name?: string;
  version?: string;
  status: ProviderStatus;
}

/** Detected provider enriched with display metadata for the UI. */
export interface ProviderInfo extends DetectedProvider {
  label: string;
  vendor: string;
  locality: Locality;
}

// ---------------------------------------------------------------- judging

/** One thing the judge scores. Presets live in core/judge/criteria.ts; users can add their own. */
export interface JudgeCriterion {
  /** Lowercase slug used as the JSON key, e.g. "accuracy" or "custom-beginner-friendly". */
  id: string;
  label: string;
  /** What the judge should look for. */
  description: string;
}

/** Which anonymized slot won. "tie" is a legitimate verdict from the judge. */
export type Slot = "A" | "B";
export type SlotWinner = Slot | "tie";

/** Score for one criterion, as returned by the judge for one ordering. */
export interface CategoryScore {
  a: number;
  b: number;
  reason: string;
}

/** One judge pass, in the anonymized frame it was asked in. Keyed by criterion id. */
export interface JudgePass {
  categories: Record<string, CategoryScore>;
  winner: SlotWinner;
  summary: string;
}

/** Final per-criterion result, mapped back to real response ids. */
export interface CategoryVerdict {
  category: string;
  label: string;
  /** Response id of the winner, "tie", or null when the two passes disagree. */
  winner: string | "tie" | null;
  consistent: boolean;
  /** Average score per response id across both passes (1-10). */
  scores: Record<string, number>;
  reason: string;
}

export interface JudgeVerdict {
  judgeProviderId: string;
  /** Response ids in the order they were labelled A, B in the first pass. */
  order: [string, string];
  criteria: JudgeCriterion[];
  /** Extra instructions the user gave the judge, if any. */
  instructions?: string;
  /** Which provider wrote each answer (response id -> provider id); used by the leaderboard. */
  contestants?: Record<string, string>;
  overall: { winner: string | "tie" | null; consistent: boolean };
  categories: CategoryVerdict[];
  passes: [JudgePass, JudgePass];
}
