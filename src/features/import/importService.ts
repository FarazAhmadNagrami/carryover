import { importFiles, type ImportResult, type InputFile } from "@core/importers/importFiles";
import { parseClaudeCodeSession } from "@core/importers/claudeCode";
import type { Conversation } from "@core/types";
import type { Api, UpsertStats } from "@/lib/api";

type ImportApi = Pick<
  Api,
  "listClaudeCodeSessions" | "readClaudeCodeSession" | "markClaudeCodeImported" | "saveConversations"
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

export interface ClaudeCodeImportResult {
  scanned: number;
  /** Files with no real prompt (e.g. aborted sessions). */
  empty: number;
  failed: { path: string; error: string }[];
  stats: UpsertStats;
}

/**
 * Import Claude Code sessions straight from ~/.claude/projects. Only files
 * that changed since the last import are read, unless `force` is set.
 */
export async function importClaudeCodeSessions(
  api: ImportApi,
  { force = false, onProgress }: { force?: boolean; onProgress?: (done: number, total: number) => void } = {},
): Promise<ClaudeCodeImportResult> {
  const files = await api.listClaudeCodeSessions(force);
  const result: ClaudeCodeImportResult = { scanned: files.length, empty: 0, failed: [], stats: emptyStats() };

  for (let i = 0; i < files.length; i += BATCH) {
    const batch = files.slice(i, i + BATCH);
    const convs: Conversation[] = [];
    const ok: [string, number][] = [];
    for (const f of batch) {
      try {
        const text = await api.readClaudeCodeSession(f.path);
        const id = f.path.replace(/^.*[\\/]/, "").replace(/\.jsonl$/i, "");
        const conv = parseClaudeCodeSession(text, id);
        if (conv) convs.push(conv);
        else result.empty++;
        ok.push([f.path, f.mtimeMs]);
      } catch (err) {
        result.failed.push({ path: f.path, error: String(err) });
      }
    }
    result.stats = addStats(result.stats, await saveInBatches(api, convs));
    // Only remember files once their conversations are safely stored.
    await api.markClaudeCodeImported(ok);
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
