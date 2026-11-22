import { importFiles, type ImportResult, type InputFile } from "@core/importers/importFiles";
import { parseClaudeCodeSession } from "@core/importers/claudeCode";
import { parseAntigravitySummary } from "@core/importers/antigravity";
import { parseCodexSession } from "@core/importers/codex";
import type { Conversation } from "@core/types";
import type { Api, SessionSource, UpsertStats } from "@/lib/api";

type ImportApi = Pick<
  Api,
  "listSessions" | "readSession" | "markSessionsImported" | "saveConversations"
>;

const BATCH = 40;

const emptyStats = (): UpsertStats => ({ inserted: 0, updated: 0, unchanged: 0 });
const addStats = (a: UpsertStats, b: UpsertStats): UpsertStats => ({
  inserted: a.inserted + b.inserted,
  updated: a.updated + b.updated,
  unchanged: a.unchanged + b.unchanged,
});

async function saveInBatches(api: ImportApi, convs: Conversation[]): Promise<UpsertStats> {
  let stats = emptyStats();
  for (let i = 0; i < convs.length; i += BATCH) {
    stats = addStats(stats, await api.saveConversations(convs.slice(i, i + BATCH)));
  }
  return stats;
}

const PARSERS: Record<SessionSource, (jsonl: string, fallbackId: string) => Conversation | null> = {
  "claude-code": parseClaudeCodeSession,
  codex: parseCodexSession,
  antigravity: (line) => parseAntigravitySummary(line),
};

export interface SessionImportResult {
  scanned: number;
  /** Files with no real prompt (e.g. aborted sessions). */
  empty: number;
  failed: { path: string; error: string }[];
  stats: UpsertStats;
}

/**
 * Import a local agent tool's sessions (Claude Code or Codex) straight from
 * disk. Only files that changed since the last import are read, unless `force`.
 */
export async function importLocalSessions(
  api: ImportApi,
  source: SessionSource,
  { force = false, onProgress }: { force?: boolean; onProgress?: (done: number, total: number) => void } = {},
): Promise<SessionImportResult> {
  const parse = PARSERS[source];
  const files = await api.listSessions(source, force);
  const result: SessionImportResult = { scanned: files.length, empty: 0, failed: [], stats: emptyStats() };

  for (let i = 0; i < files.length; i += BATCH) {
    const batch = files.slice(i, i + BATCH);
    const convs: Conversation[] = [];
    const ok: [string, number][] = [];
    for (const f of batch) {
      try {
        const text = await api.readSession(source, f.path);
        const id = f.path.replace(/^.*[\\/]/, "").replace(/\.jsonl$/i, "");
        const conv = parse(text, id);
        if (conv) convs.push(conv);
        else result.empty++;
        ok.push([f.path, f.mtimeMs]);
      } catch (err) {
        result.failed.push({ path: f.path, error: String(err) });
      }
    }
    result.stats = addStats(result.stats, await saveInBatches(api, convs));
    // Only remember files once their conversations are safely stored.
    await api.markSessionsImported(ok);
    onProgress?.(Math.min(i + BATCH, files.length), files.length);
  }
  return result;
}

export interface ExportImportResult extends ImportResult {
  stats: UpsertStats;
}

/** Import dropped export files (.zip or conversations.json, or .jsonl sessions). */
export async function importExportFiles(api: ImportApi, files: InputFile[]): Promise<ExportImportResult> {
  const parsed = importFiles(files);
  return { ...parsed, stats: await saveInBatches(api, parsed.conversations) };
}
