import type { ProviderInfo, Source } from "../types";

/**
 * Every AI app Carryover knows about, and what it can do with each:
 *  - provider: it can answer prompts (compare / judge / explain)
 *  - history:  its conversations can be imported, from local files or an official export
 * Apps without either are still listed when installed, so the user knows
 * we saw them and why they can't be used yet.
 */
export type AppId =
  | "claude-code"
  | "codex"
  | "gemini-cli"
  | "claude-app"
  | "chatgpt-app"
  | "ollama"
  | "antigravity"
  | "kimi-code"
  | "cursor";

export type HistorySupport =
  { kind: "local"; source: Source; location: string } | { kind: "export"; source: Source; steps: string };

/** Setup steps the host can run in a terminal (the host keeps its own allow-list). */
export type SetupStep = "install" | "signIn";

export interface AppDef {
  id: AppId;
  name: string;
  vendor: string;
  /** Provider id this app powers, if it can answer prompts. */
  providerId?: string;
  history?: HistorySupport;
  setup: { install?: string; installUrl?: string; signIn?: string; runnable?: SetupStep[] };
  /** Shown for installed apps Carryover can't use at all yet. */
  unsupportedReason?: string;
  /** Shown for apps Carryover can only partly use. */
  limitation?: string;
}

export const APPS: readonly AppDef[] = [
  {
    id: "claude-code",
    name: "Claude Code",
    vendor: "Anthropic",
    providerId: "claude-cli",
    history: { kind: "local", source: "claude-code", location: "~/.claude/projects" },
    setup: {
      install: "npm install -g @anthropic-ai/claude-code",
      installUrl: "https://docs.anthropic.com/en/docs/claude-code",
      signIn: "claude auth login",
      runnable: ["install", "signIn"],
    },
  },
  {
    id: "codex",
    name: "Codex CLI",
    vendor: "OpenAI",
    providerId: "codex-cli",
    history: { kind: "local", source: "codex", location: "~/.codex/sessions" },
    setup: {
      install: "npm install -g @openai/codex",
      installUrl: "https://github.com/openai/codex",
      signIn: "codex login",
      runnable: ["install", "signIn"],
    },
  },
  {
    id: "gemini-cli",
    name: "Gemini CLI",
    vendor: "Google",
    providerId: "gemini-cli",
    setup: {
      install: "npm install -g @google/gemini-cli",
      installUrl: "https://github.com/google-gemini/gemini-cli",
      signIn: "gemini   (then choose 'Login with Google')",
      runnable: ["install", "signIn"],
    },
  },
  {
    id: "claude-app",
    name: "Claude (desktop & web)",
    vendor: "Anthropic",
    history: {
      kind: "export",
      source: "claude",
      steps: "claude.ai → Settings → Privacy → Export data, then drop the .zip",
    },
    setup: { installUrl: "https://claude.ai/download" },
  },
  {
    id: "chatgpt-app",
    name: "ChatGPT (desktop & web)",
    vendor: "OpenAI",
    history: {
      kind: "export",
      source: "chatgpt",
      steps: "chatgpt.com → Settings → Data controls → Export data, then drop the .zip",
    },
    setup: { installUrl: "https://chatgpt.com/download" },
  },
  {
    id: "ollama",
    name: "Ollama",
    vendor: "Local models",
    providerId: "ollama",
    setup: { installUrl: "https://ollama.com/download", signIn: "ollama pull llama3.2", runnable: ["signIn"] },
  },
  {
    id: "antigravity",
    name: "Antigravity",
    vendor: "Google",
    history: { kind: "local", source: "antigravity", location: "~/.gemini/antigravity" },
    setup: {},
    limitation:
      "Titles and previews only: Antigravity keeps full chats in a private format, and it has no command-line mode, so it can't answer prompts here. For Gemini in Compare, install Gemini CLI.",
  },
  {
    id: "kimi-code",
    name: "Kimi Code",
    vendor: "Moonshot AI",
    setup: {},
    unsupportedReason: "A desktop app with no command-line mode or chat export, so Carryover can't use it yet.",
  },
  {
    id: "cursor",
    name: "Cursor",
    vendor: "Anysphere",
    setup: {},
    unsupportedReason: "An IDE with no supported chat export or headless mode yet.",
  },
];

/** What the host found on this computer for one app. */
export interface DetectedApp {
  id: AppId;
  installed: boolean;
  /** Number of local session files, for apps with local history. */
  sessions?: number;
}

export type AppState =
  | "ready" // installed and usable
  | "sign-in" // installed, provider needs sign-in
  | "unsupported" // installed but no way to use it yet
  | "not-installed";

export interface AppStatus extends AppDef {
  state: AppState;
  installed: boolean;
  sessions?: number;
  provider?: ProviderInfo;
  /** Conversations from this app already in Carryover. */
  imported: number;
}

/**
 * Combine the catalog with what was detected. Export-only apps count as
 * installed when detected, but are always "ready" because an export works
 * without the desktop app.
 */
export function buildAppStatus(
  detected: DetectedApp[],
  providers: ProviderInfo[],
  importedBySource: Partial<Record<Source, number>>,
): AppStatus[] {
  const byId = new Map(detected.map((d) => [d.id, d]));
  return APPS.map((app) => {
    const d = byId.get(app.id);
    const provider = app.providerId
      ? providers.find((p) => p.id === app.providerId || (app.id === "ollama" && p.kind === "ollama"))
      : undefined;
    const providerState = provider?.status.state;
    const installed =
      !!d?.installed || (providerState !== undefined && providerState !== "missing") || (d?.sessions ?? 0) > 0;
    const imported = app.history ? (importedBySource[app.history.source] ?? 0) : 0;

    let state: AppState;
    if (app.unsupportedReason) state = installed ? "unsupported" : "not-installed";
    else if (app.history?.kind === "export") state = "ready";
    else if (!installed) state = "not-installed";
    // A leftover data folder doesn't make a missing CLI usable.
    else if (providerState === "missing" && (d?.sessions ?? 0) === 0) state = "not-installed";
    else if (providerState === "signed-out" || providerState === "error") state = "sign-in";
    else state = "ready";

    return { ...app, state, installed, sessions: d?.sessions, provider, imported };
  });
}

/** Sections for the setup screen. Unsupported apps that aren't installed are hidden. */
export function groupApps(apps: AppStatus[]) {
  return {
    ready: apps.filter((a) => a.state === "ready" && (a.installed || a.history?.kind === "export")),
    signIn: apps.filter((a) => a.state === "sign-in"),
    notInstalled: apps.filter((a) => a.state === "not-installed" && !a.unsupportedReason),
    unsupported: apps.filter((a) => a.state === "unsupported"),
  };
}

/** Apps whose history can be imported right now (local files found, or export). */
export function importableApps(apps: AppStatus[]): AppStatus[] {
  return apps.filter(
    (a) => a.history && (a.history.kind === "export" || (a.history.kind === "local" && (a.sessions ?? 0) > 0)),
  );
}
