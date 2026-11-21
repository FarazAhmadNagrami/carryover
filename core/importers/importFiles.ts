import { strFromU8, unzipSync } from "fflate";
import type { Conversation } from "../types";
import { parseChatGptExport } from "./chatgptExport";
import { parseClaudeCodeSession } from "./claudeCode";
import { parseClaudeExport } from "./claudeExport";
import { isRecord } from "./util";

export interface InputFile {
  name: string;
  bytes: Uint8Array;
}

export type DetectedFormat = "claude-export" | "chatgpt-export" | "claude-code" | "unknown";

export interface ImportResult {
  conversations: Conversation[];
  /** One entry per file we read, for the import summary in the UI. */
  files: { name: string; format: DetectedFormat; count: number; error?: string }[];
}

/** Identify a JSON export by the shape of its first conversation. */
export function detectFormat(name: string, data: unknown): DetectedFormat {
  if (name.toLowerCase().endsWith(".jsonl")) return "claude-code";
  if (!Array.isArray(data) || data.length === 0) return "unknown";
  const first = data[0];
  if (!isRecord(first)) return "unknown";
  if (Array.isArray(first.chat_messages)) return "claude-export";
  if (isRecord(first.mapping)) return "chatgpt-export";
  return "unknown";
}

/** Only conversation files matter; exports also contain users.json etc. */
const isConversationFile = (path: string) => /(^|\/)conversations(-\d+)?\.json$/i.test(path) || path.endsWith(".jsonl");

/**
 * Import whatever the user dropped: an export .zip, a conversations.json,
 * or Claude Code .jsonl session files. Errors are reported per file so one
 * bad file does not abort the whole import.
 */
export function importFiles(inputs: InputFile[]): ImportResult {
  const result: ImportResult = { conversations: [], files: [] };

  const expanded: InputFile[] = inputs.flatMap((f) => {
    if (!f.name.toLowerCase().endsWith(".zip")) return [f];
    try {
      const entries = unzipSync(f.bytes, { filter: (e) => isConversationFile(e.name) });
      return Object.entries(entries).map(([name, bytes]) => ({ name: `${f.name}/${name}`, bytes }));
    } catch (err) {
      result.files.push({ name: f.name, format: "unknown", count: 0, error: `Could not open zip: ${String(err)}` });
      return [];
    }
  });

  for (const f of expanded) {
    try {
      const text = strFromU8(f.bytes);
      let convs: Conversation[];
      let format: DetectedFormat;
      if (f.name.toLowerCase().endsWith(".jsonl")) {
        format = "claude-code";
        const c = parseClaudeCodeSession(text, f.name.replace(/^.*[\\/]/, "").replace(/\.jsonl$/i, ""));
        convs = c ? [c] : [];
      } else {
        const data: unknown = JSON.parse(text);
        format = detectFormat(f.name, data);
        convs =
          format === "claude-export"
            ? parseClaudeExport(data)
            : format === "chatgpt-export"
              ? parseChatGptExport(data)
              : [];
        if (format === "unknown") throw new Error("Not a Claude or ChatGPT conversations export");
      }
      result.conversations.push(...convs);
      result.files.push({ name: f.name, format, count: convs.length });
    } catch (err) {
      result.files.push({ name: f.name, format: "unknown", count: 0, error: (err as Error).message });
    }
  }
  return result;
}
