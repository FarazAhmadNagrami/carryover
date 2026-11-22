import { strToU8 } from "fflate";
import { describe, expect, it, vi } from "vitest";
import type { Conversation } from "@core/types";
import { importExportFiles, importLocalSessions } from "./importService";

const session = (prompt: string) =>
  JSON.stringify({
    type: "user",
    sessionId: prompt,
    message: { role: "user", content: prompt },
    timestamp: "2026-01-01T00:00:00Z",
  });

/** File modification times in the fake: 1 Nov 2026 (+ index ms). */
const MTIME = Date.parse("2026-11-01T00:00:00Z");

function fakeApi(files: Record<string, string | Error>) {
  const saved: Conversation[] = [];
  return {
    saved,
    api: {
      listSessions: vi.fn(async () => Object.keys(files).map((path, i) => ({ path, mtimeMs: MTIME + i, size: 1 }))),
      readSession: vi.fn(async (_source: string, path: string) => {
        const v = files[path];
        if (v instanceof Error) throw v;
        return v ?? "";
      }),
      markSessionsImported: vi.fn(async () => {}),
      saveConversations: vi.fn(async (convs: Conversation[]) => {
        saved.push(...convs);
        return { inserted: convs.length, updated: 0, unchanged: 0 };
      }),
    },
  };
}

describe("importLocalSessions", () => {
  it("parses, saves and marks files, counting empty and failed ones", async () => {
    const { api, saved } = fakeApi({
      "C:/p/a.jsonl": session("first"),
      "C:/p/b.jsonl": '{"type":"queue-operation"}',
      "C:/p/c.jsonl": new Error("locked"),
    });
    const progress = vi.fn();
    const res = await importLocalSessions(api, "claude-code", { onProgress: progress });

    expect(saved.map((c) => c.title)).toEqual(["first"]);
    expect(res).toMatchObject({ scanned: 3, empty: 1, outOfRange: 0, stats: { inserted: 1 } });
    expect(res.failed).toEqual([{ path: "C:/p/c.jsonl", error: "Error: locked" }]);
    // failed files are not marked, so they are retried next time
    expect(api.markSessionsImported).toHaveBeenCalledWith([
      ["C:/p/a.jsonl", MTIME],
      ["C:/p/b.jsonl", MTIME + 1],
    ]);
    expect(progress).toHaveBeenLastCalledWith(3, 3);
  });

  it("passes force through to the host", async () => {
    const { api } = fakeApi({});
    await importLocalSessions(api, "codex", { force: true });
    expect(api.listSessions).toHaveBeenCalledWith("codex", true);
  });

  it("uses the Codex parser for Codex sessions", async () => {
    const codex = [
      JSON.stringify({ type: "session_meta", payload: { id: "cx1", timestamp: "2026-11-17T00:00:00Z" } }),
      JSON.stringify({
        type: "response_item",
        timestamp: "2026-11-17T00:00:01Z",
        payload: { type: "message", role: "user", content: [{ type: "input_text", text: "fix the bug" }] },
      }),
    ].join("\n");
    const { api, saved } = fakeApi({ "C:/x/rollout-1.jsonl": codex });
    await importLocalSessions(api, "codex");
    expect(saved[0]).toMatchObject({ source: "codex", externalId: "cx1", title: "fix the bug" });
  });

  it("imports only chats active in the date range, and leaves the rest for later", async () => {
    const at = (prompt: string, ts: string) =>
      JSON.stringify({ type: "user", sessionId: prompt, message: { role: "user", content: prompt }, timestamp: ts });
    const { api, saved } = fakeApi({
      "old.jsonl": at("old", "2026-01-01T00:00:00Z"),
      "new.jsonl": at("new", "2026-10-10T00:00:00Z"),
    });
    const res = await importLocalSessions(api, "claude-code", { range: { since: "2026-10-01T00:00:00.000Z" } });
    expect(saved.map((c) => c.title)).toEqual(["new"]);
    expect(res.outOfRange).toBe(1);
    // the out-of-range file is not marked, so widening the range imports it later
    expect(api.markSessionsImported).toHaveBeenCalledWith([["new.jsonl", MTIME + 1]]);
  });

  it("skips files not modified since the start date without reading them", async () => {
    const { api } = fakeApi({ "a.jsonl": session("a") }); // modified 1 Nov 2026
    const res = await importLocalSessions(api, "codex", { range: { since: "2026-12-01T00:00:00.000Z" } });
    expect(api.readSession).not.toHaveBeenCalled();
    expect(res).toMatchObject({ scanned: 0, outOfRange: 1 });
  });

  it("saves large imports in batches", async () => {
    const files = Object.fromEntries(Array.from({ length: 95 }, (_, i) => [`s${i}.jsonl`, session(`p${i}`)]));
    const { api, saved } = fakeApi(files);
    await importLocalSessions(api, "claude-code");
    expect(saved).toHaveLength(95);
    expect(api.saveConversations.mock.calls.length).toBeGreaterThan(1);
  });
});

describe("importExportFiles", () => {
  it("imports a dropped ChatGPT export", async () => {
    const { api, saved } = fakeApi({});
    const data = [
      {
        id: "g1",
        title: "Hi",
        current_node: "n1",
        mapping: { n1: { message: { author: { role: "user" }, content: { content_type: "text", parts: ["hello"] } } } },
      },
    ];
    const res = await importExportFiles(api, [{ name: "conversations.json", bytes: strToU8(JSON.stringify(data)) }]);
    expect(saved[0]).toMatchObject({ source: "chatgpt", title: "Hi" });
    expect(res.stats.inserted).toBe(1);
  });
});
