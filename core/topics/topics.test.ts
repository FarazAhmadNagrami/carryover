// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import {
  batchCount,
  buildTopics,
  buildTopicsPrompt,
  OTHER_TOPIC,
  parseTopicsReply,
  snippetOf,
  TopicParseError,
  type TopicInput,
} from "./topics";

const input = (id: number, title: string, snippet = ""): TopicInput => ({
  conversationId: id,
  source: "codex",
  title,
  snippet,
});

describe("buildTopicsPrompt", () => {
  it("sends only short keys, titles and snippets", () => {
    const p = buildTopicsPrompt([
      { key: "c1", title: "Fix login", snippet: "the login page returns 500 " + "x".repeat(500) },
    ]);
    expect(p).toContain("c1 | Fix login | the login page returns 500");
    expect(p).not.toContain("x".repeat(250)); // snippet is capped
    expect(p).toContain(`"${OTHER_TOPIC}"`);
  });

  it("asks later batches to reuse existing topic names", () => {
    const p = buildTopicsPrompt([{ key: "c1", title: "t", snippet: "" }], ["Rust backend", "Travel"]);
    expect(p).toContain("Reuse their exact names");
    expect(p).toContain("- Rust backend");
  });
});

describe("snippetOf", () => {
  it("collapses whitespace and caps length", () => {
    expect(snippetOf("  a \n\n b ")).toBe("a b");
    expect(snippetOf("y".repeat(300))).toHaveLength(200);
  });
});

describe("parseTopicsReply", () => {
  const keys = ["c1", "c2", "c3", "c4"];

  it("maps keys to topics", () => {
    const raw = JSON.stringify({
      topics: [
        { name: "Rust backend", description: "Server work", chats: ["c1", "c2"] },
        { name: "Travel", description: "Trips", chats: ["c3", "c4"] },
      ],
    });
    const r = parseTopicsReply("Here you go: " + raw, keys);
    expect(r.assignment.get("c2")).toBe("Rust backend");
    expect(r.topics.map((t) => t.name)).toEqual(["Rust backend", "Travel"]);
  });

  it("drops unknown keys, keeps the first topic for duplicates, sends forgotten keys to Other", () => {
    const raw = JSON.stringify({
      topics: [
        { name: "A", chats: ["c1", "c9"] },
        { name: "B", chats: ["c1", "c2"] },
      ],
    });
    const r = parseTopicsReply(raw, keys);
    expect(r.assignment.get("c1")).toBe("A");
    expect(r.assignment.get("c2")).toBe("B");
    expect(r.assignment.get("c3")).toBe(OTHER_TOPIC);
    expect(r.assignment.has("c9")).toBe(false);
  });

  it("merges topics whose names differ only in case and normalizes 'other'", () => {
    const raw = JSON.stringify({
      topics: [
        { name: "Travel", chats: ["c1"] },
        { name: "travel ", chats: ["c2"] },
        { name: "other", chats: ["c3", "c4"] },
      ],
    });
    const r = parseTopicsReply(raw, keys);
    expect(r.topics.map((t) => t.name)).toEqual(["Travel", OTHER_TOPIC]);
    expect(r.assignment.get("c2")).toBe("travel");
  });

  it.each([
    ["prose only", "I grouped them nicely."],
    ["empty topics", '{"topics":[]}'],
    ["bad json", '{"topics":['],
  ])("rejects %s", (_n, raw) => {
    expect(() => parseTopicsReply(raw, keys)).toThrow(TopicParseError);
  });
});

describe("buildTopics", () => {
  /** A fake model that groups by a word in the title. */
  const fakeModel = vi.fn(async (_id: string, prompt: string) => {
    const lines = prompt.split("\n").filter((l) => /^c\d+ \| /.test(l));
    const groups: Record<string, string[]> = {};
    for (const l of lines) {
      const [key, title] = l.split(" | ");
      const name = title!.includes("rust") ? "Rust" : title!.includes("trip") ? "Travel" : "Other";
      (groups[name] ??= []).push(key!);
    }
    return JSON.stringify({
      topics: Object.entries(groups).map(([name, chats]) => ({ name, description: name, chats })),
    });
  });

  it("groups conversations and puts Other last", async () => {
    const set = await buildTopics({
      providerId: "ollama:llama3.2",
      inputs: [input(1, "rust api"), input(2, "trip to lisbon"), input(3, "rust cli"), input(4, "misc")],
      run: fakeModel,
    });
    expect(set.topics.map((t) => [t.name, t.conversationIds])).toEqual([
      ["Rust", [1, 3]],
      ["Travel", [2]],
      ["Other", [4]],
    ]);
  });

  it("batches large histories and merges topics across batches", async () => {
    fakeModel.mockClear();
    const inputs = Array.from({ length: 250 }, (_, i) => input(i + 1, i % 2 ? "rust thing" : "trip thing"));
    const progress = vi.fn();
    const set = await buildTopics({ providerId: "codex-cli", inputs, run: fakeModel, onProgress: progress });
    expect(fakeModel).toHaveBeenCalledTimes(batchCount(250));
    expect(fakeModel.mock.calls[1]![1]).toContain("- Rust"); // second batch told about existing topics
    expect(set.topics.map((t) => t.name)).toEqual(["Rust", "Travel"]);
    expect(set.topics.reduce((n, t) => n + t.conversationIds.length, 0)).toBe(250);
    expect(progress).toHaveBeenLastCalledWith(3, 3);
  });

  it("retries a batch once on an unparseable reply", async () => {
    const replies = ["sorry, here are topics: none", JSON.stringify({ topics: [{ name: "X", chats: ["c1"] }] })];
    const run = vi.fn(async () => replies.shift()!);
    const set = await buildTopics({ providerId: "p", inputs: [input(1, "a")], run });
    expect(run).toHaveBeenCalledTimes(2);
    expect(set.topics[0]?.name).toBe("X");
  });

  it("can be cancelled between batches", async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    await expect(
      buildTopics({ providerId: "p", inputs: [input(1, "a")], run: fakeModel, signal: ctrl.signal }),
    ).rejects.toThrow(/Cancelled/);
  });
});
