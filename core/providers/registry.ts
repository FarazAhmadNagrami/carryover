import type { DetectedProvider, Locality, ProviderInfo, ProviderKind } from "../types";

interface KindMeta {
  label: string;
  vendor: string;
  locality: Locality;
}

const KIND_META: Record<ProviderKind, KindMeta> = {
  // Labels are the app the user installed; the vendor says whose servers answer.
  "claude-cli": { label: "Claude Code", vendor: "Anthropic", locality: "cloud" },
  "codex-cli": { label: "Codex", vendor: "OpenAI", locality: "cloud" },
  "gemini-cli": { label: "Gemini CLI", vendor: "Google", locality: "cloud" },
  ollama: { label: "Ollama", vendor: "Ollama (on this computer)", locality: "local" },
  "openai-compat": { label: "Local endpoint", vendor: "Your local server", locality: "local" },
};

/** Static catalog: providers the UI always lists, even when missing. */
export const CATALOG: ReadonlyArray<{ id: string; kind: ProviderKind }> = [
  { id: "claude-cli", kind: "claude-cli" },
  { id: "codex-cli", kind: "codex-cli" },
  { id: "gemini-cli", kind: "gemini-cli" },
  { id: "ollama", kind: "ollama" },
];

export const NOT_SET_UP = "Not set up on your system";

/**
 * Merge what the host detected with display metadata. Catalog entries the host
 * did not report are shown as missing, so the UI can grey them out instead of
 * hiding them. Ollama reports one entry per installed model ("ollama:llama3.2");
 * if any model exists, the bare "ollama" placeholder is dropped.
 */
export function buildProviderList(detected: DetectedProvider[]): ProviderInfo[] {
  const byId = new Map(detected.map((d) => [d.id, d]));
  const hasOllamaModels = detected.some((d) => d.kind === "ollama" && d.model);

  const fromCatalog = CATALOG.filter((c) => !(c.kind === "ollama" && hasOllamaModels)).map(
    (c): DetectedProvider => byId.get(c.id) ?? { ...c, status: { state: "missing" } },
  );
  const extras = detected.filter((d) => !CATALOG.some((c) => c.id === d.id));

  return [...fromCatalog, ...extras].map((d) => {
    const meta = KIND_META[d.kind];
    return {
      ...d,
      ...meta,
      label:
        d.kind === "ollama" && d.model
          ? `${d.model} (Ollama)`
          : d.kind === "openai-compat" && d.name
            ? d.name
            : meta.label,
    };
  });
}

export function isAvailable(p: Pick<ProviderInfo, "status">): boolean {
  return p.status.state === "ready";
}

/** The one-line message shown on a greyed-out provider. */
export function unavailableReason(p: Pick<ProviderInfo, "status">): string | null {
  switch (p.status.state) {
    case "ready":
      return null;
    case "missing":
      return NOT_SET_UP;
    case "signed-out":
      return p.status.hint;
    case "error":
      return p.status.message;
  }
}

/** Model names are passed as CLI args, so keep them to a safe character set. */
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:\-/]{0,79}$/;
export function isValidModelName(name: string): boolean {
  return MODEL_RE.test(name);
}
