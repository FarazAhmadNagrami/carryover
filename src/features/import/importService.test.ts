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

function fakeApi(files: Record<string, string | Error>) {
  const saved: Conversation[] = [];
  return {
    saved,
    api: {
      listSessions: vi.fn(async () => Object.keys(files).map((path, i) => ({ path, mtimeMs: 100 + i, size: 1 }))),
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
    expect(res).toMatchObject({ scanned: 3, empty: 1, stats: { inserted: 1 } });
    expect(res.failed).toEqual([{ path: "C:/p/c.jsonl", error: "Error: locked" }]);
    // failed files are not marked, so they are retried next time
    expect(api.markSessionsImported).toHaveBeenCalledWith([
      ["C:/p/a.jsonl", 100],
      ["C:/p/b.jsonl", 101],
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
