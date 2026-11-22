// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { parseChatGptExport } from "./chatgptExport";
import { parseClaudeCodeSession } from "./claudeCode";
import { parseClaudeExport } from "./claudeExport";
import { parseCodexSession } from "./codex";
import { detectFormat, importFiles } from "./importFiles";
import { mergeConsecutive, titleFrom } from "./util";

const fixture = (name: string) =>
  readFileSync(fileURLToPath(new URL(`./__fixtures__/${name}`, import.meta.url)), "utf8");

describe("parseClaudeCodeSession", () => {
  const conv = parseClaudeCodeSession(fixture("claude-code-session.jsonl"), "fallback")!;

  it("reads session metadata", () => {
    expect(conv).toMatchObject({
      source: "claude-code",
      externalId: "sess-123",
      title: "SQLite migrations in Rust",
      project: "C:\\dev\\demo",
      model: "claude-opus-5-5",
      createdAt: "2026-03-01T10:00:01.000Z",
      updatedAt: "2026-03-01T10:05:10.000Z",
    });
  });

  it("keeps only the human-readable chat", () => {
    expect(conv.messages.map((m) => [m.role, m.content])).toEqual([
      ["user", "How do I add a SQLite migration in Rust?"],
      ["assistant", "Let me check your Cargo.toml.\n\nUse PRAGMA user_version to track the schema version."],
      ["user", "And how do I test it?"],
      ["assistant", "Open an in-memory connection and run the migrations."],
    ]);
    const all = conv.messages.map((m) => m.content).join(" ");
    expect(all).not.toMatch(/secret reasoning|sub-agent|tool output|\[package\]|command-name/);
  });

  it("prefers a custom title over the AI title", () => {
    const text =
      fixture("claude-code-session.jsonl") +
      '\n{"type":"custom-title","customTitle":"My title","sessionId":"sess-123"}';
    expect(parseClaudeCodeSession(text, "x")?.title).toBe("My title");
  });

  it("returns null for sessions without a real prompt", () => {
    expect(parseClaudeCodeSession('{"type":"queue-operation"}\n', "x")).toBeNull();
    expect(parseClaudeCodeSession("", "x")).toBeNull();
  });

  it("falls back to the file id and first prompt", () => {
    const line = JSON.stringify({
      type: "user",
      message: { role: "user", content: "Hello\nthere" },
      timestamp: "2026-01-01T00:00:00Z",
    });
    expect(parseClaudeCodeSession(line, "file-id")).toMatchObject({ externalId: "file-id", title: "Hello" });
  });
});

describe("parseCodexSession", () => {
  const conv = parseCodexSession(fixture("codex-session.jsonl"), "fallback")!;

  it("reads session metadata from session_meta and turn_context", () => {
    expect(conv).toMatchObject({
      source: "codex",
      externalId: "cx-42",
      title: "Add rate limiting to the login route",
      project: "C:\\dev\\api",
      model: "gpt-5.5-codex",
      createdAt: "2026-11-17T07:47:11.000Z",
      updatedAt: "2026-11-17T07:50:00.000Z",
    });
  });

  it("keeps user and assistant text only", () => {
    expect(conv.messages.map((m) => [m.role, m.content])).toEqual([
      ["user", "Add rate limiting to the login route"],
      ["assistant", "I added a token bucket limiter.\n\nTests pass."],
    ]);
    expect(JSON.stringify(conv)).not.toMatch(/environment_context|developer rules|apply_patch|very long system prompt/);
  });

  it("returns null when there is no real prompt", () => {
    expect(parseCodexSession('{"type":"session_meta","payload":{"id":"x"}}', "x")).toBeNull();
  });
});

describe("parseClaudeExport", () => {
  const convs = parseClaudeExport(JSON.parse(fixture("claude-export.json")));

  it("skips empty conversations", () => {
    expect(convs.map((c) => c.externalId)).toEqual(["c-1", "c-2"]);
  });

  it("joins text blocks and ignores tool blocks", () => {
    expect(convs[0]?.messages[1]?.content).toBe("Day 1: Alfama.\nDay 2: Belém.");
  });

  it("uses the legacy text field and derives a missing title", () => {
    expect(convs[1]?.title).toBe("Old-style export message");
    expect(convs[1]?.messages).toHaveLength(2);
  });

  it("rejects non-array input", () => {
    expect(() => parseClaudeExport({})).toThrow(/expected an array/);
  });
});

describe("parseChatGptExport", () => {
  const [conv] = parseChatGptExport(JSON.parse(fixture("chatgpt-export.json")));

  it("follows the current branch and drops system/tool/abandoned messages", () => {
    expect(conv?.messages.map((m) => [m.role, m.content])).toEqual([
      ["user", "Match an email address"],
      ["assistant", "Try \\S+@\\S+"],
      ["user", "Stricter please"],
      ["assistant", "Use a proper parser."],
    ]);
  });

  it("converts unix timestamps and keeps the model", () => {
    expect(conv).toMatchObject({
      externalId: "g-1",
      title: "Regex help",
      model: "gpt-5",
      createdAt: "2026-01-01T00:00:00.500Z",
    });
  });

  it("survives a cycle in a corrupted mapping", () => {
    const data = [
      {
        id: "loop",
        title: "t",
        current_node: "a",
        mapping: {
          a: { message: { author: { role: "user" }, content: { content_type: "text", parts: ["hi"] } }, parent: "b" },
          b: { message: null, parent: "a" },
        },
      },
    ];
    expect(parseChatGptExport(data)[0]?.messages).toHaveLength(1);
  });
});

describe("importFiles", () => {
  const bytes = (s: string) => strToU8(s);

  it("detects formats by shape", () => {
    expect(detectFormat("conversations.json", JSON.parse(fixture("claude-export.json")))).toBe("claude-export");
    expect(detectFormat("conversations.json", JSON.parse(fixture("chatgpt-export.json")))).toBe("chatgpt-export");
    expect(detectFormat("x.jsonl", null)).toBe("claude-code");
    expect(detectFormat("users.json", [{ email: "x" }])).toBe("unknown");
  });

  it("reads conversations from inside an export zip and ignores other files", () => {
    const zip = zipSync({
      "conversations.json": bytes(fixture("chatgpt-export.json")),
      "user.json": bytes('{"email":"private"}'),
    });
    const res = importFiles([{ name: "export.zip", bytes: zip }]);
    expect(res.conversations).toHaveLength(1);
    expect(res.files).toEqual([{ name: "export.zip/conversations.json", format: "chatgpt-export", count: 1 }]);
  });

  it("reports bad files without aborting the rest", () => {
    const res = importFiles([
      { name: "broken.json", bytes: bytes("{not json") },
      { name: "conversations.json", bytes: bytes(fixture("claude-export.json")) },
      { name: "s.jsonl", bytes: bytes(fixture("claude-code-session.jsonl")) },
    ]);
    expect(res.conversations.map((c) => c.source)).toEqual(["claude", "claude", "claude-code"]);
    expect(res.files[0]?.error).toBeTruthy();
  });
});

describe("util", () => {
  it("truncates long titles", () => {
    expect(titleFrom("x".repeat(200))).toHaveLength(80);
    expect(titleFrom("   ")).toBe("Untitled chat");
  });

  it("merges consecutive same-role messages and drops empty ones", () => {
    expect(
      mergeConsecutive([
        { role: "user", content: "a" },
        { role: "user", content: " " },
        { role: "user", content: "b" },
        { role: "assistant", content: "c" },
      ]),
    ).toEqual([
      { role: "user", content: "a\n\nb" },
      { role: "assistant", content: "c" },
    ]);
  });
});
