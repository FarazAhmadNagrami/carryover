import { importFiles, type ImportResult, type InputFile } from "@core/importers/importFiles";
import { parseClaudeCodeSession } from "@core/importers/claudeCode";
import { parseAntigravitySummary } from "@core/importers/antigravity";
import { parseCodexSession } from "@core/importers/codex";
import { activeInRange, fileMaySpanRange, type DateRange } from "@core/importers/range";
import type { Conversation } from "@core/types";
import type { Api, SessionSource, UpsertStats } from "@/lib/api";

type ImportApi = Pick<Api, "listSessions" | "readSession" | "markSessionsImported" | "saveConversations">;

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
  /** Conversations outside the chosen date range (not marked imported, so a wider range picks them up later). */
  outOfRange: number;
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
  {
    force = false,
    range = {},
    onProgress,
  }: { force?: boolean; range?: DateRange; onProgress?: (done: number, total: number) => void } = {},
): Promise<SessionImportResult> {
  const parse = PARSERS[source];
  // Antigravity's "mtime" is a change marker, not a time, so it can't be used to skip.
  const mtimeIsTime = source !== "antigravity";
  const all = await api.listSessions(source, force);
  const files = mtimeIsTime ? all.filter((f) => fileMaySpanRange(f.mtimeMs, range)) : all;
  const result: SessionImportResult = {
    scanned: files.length,
    empty: 0,
    outOfRange: all.length - files.length,
    failed: [],
    stats: emptyStats(),
  };

  for (let i = 0; i < files.length; i += BATCH) {
    const batch = files.slice(i, i + BATCH);
    const convs: Conversation[] = [];
    const ok: [string, number][] = [];
    for (const f of batch) {
      try {
        const text = await api.readSession(source, f.path);
        const id = f.path.replace(/^.*[\\/]/, "").replace(/\.jsonl$/i, "");
        const conv = parse(text, id);
        if (!conv) result.empty++;
        else if (!activeInRange(conv, range)) {
          result.outOfRange++;
          continue; // not marked: a wider range should still import it
        } else convs.push(conv);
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
  outOfRange: number;
}

/** Import dropped export files (.zip or conversations.json, or .jsonl sessions). */
export async function importExportFiles(
  api: ImportApi,
  files: InputFile[],
  range: DateRange = {},
): Promise<ExportImportResult> {
  const parsed = importFiles(files);
  const conversations = parsed.conversations.filter((c) => activeInRange(c, range));
  return {
    ...parsed,
    conversations,
    outOfRange: parsed.conversations.length - conversations.length,
    stats: await saveInBatches(api, conversations),
  };
}
