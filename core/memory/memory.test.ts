// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { buildConflictPrompt, factWeight, parseConflicts, renderMemoryPack, reviewByWeek, weekStart } from "./insights";
import {
  buildFactsPrompt,
  extractFacts,
  memoryBatchCount,
  parseFactsReply,
  prepareInputs,
  sameFact,
  type Fact,
  type MemoryInput,
} from "./memory";

const input = (id: number, userText: string, updatedAt = "2026-11-01T00:00:00Z"): MemoryInput => ({
  conversationId: id,
  source: id % 2 ? "codex" : "claude-code",
  title: `chat ${id}`,
  updatedAt,
  userText,
});

const fact = (id: number, text: string, extra: Partial<Fact> = {}): Fact => ({
  id,
  text,
  category: "preference",
  confidence: 0.8,
  status: "approved",
  conversationIds: [id],
  sources: ["codex"],
  learnedAt: "2026-11-01T00:00:00Z",
  providerId: "p",
  ...extra,
});

describe("prepareInputs", () => {
  it("filters personal data out of what will be sent and counts it", () => {
    const r = prepareInputs([input(1, "I'm jane@example.com, my key is sk-ant-0123456789abcdefgh")]);
    expect(r.inputs[0]!.userText).toBe("I'm [email], my key is [secret]");
    expect(r.redactions).toBe(2);
  });
});

describe("buildFactsPrompt", () => {
  it("sends keys, titles and the user's text only, and lists known facts", () => {
    const p = buildFactsPrompt([{ key: "c1", title: "Rust CLI", userText: "I always use Rust" }], ["Uses Windows"]);
    expect(p).toContain("### c1: Rust CLI\nI always use Rust");
    expect(p).toContain("- Uses Windows");
    expect(p).toContain("replies are not included");
  });
});

describe("parseFactsReply", () => {
  it("keeps valid facts tied to real chats and normalizes categories", () => {
    const raw = JSON.stringify({
      facts: [
        { text: "Prefers Rust for CLIs", category: "preference", confidence: 0.9, chats: ["c1"] },
        { text: "Unknown chat", category: "tool", confidence: 0.5, chats: ["c9"] },
        { text: "Likes long walks", category: "hobby", confidence: "0.7", chats: ["c2"] },
      ],
    });
    const out = parseFactsReply("Sure: " + raw, ["c1", "c2"]);
    expect(out.map((f) => [f.text, f.category, f.confidence])).toEqual([
      ["Prefers Rust for CLIs", "preference", 0.9],
      ["Likes long walks", "personal", 0.7],
    ]);
  });

  it("drops facts that would leak a secret even if the model echoed one", () => {
    const raw = JSON.stringify({
      facts: [{ text: "Uses key sk-ant-0123456789abcdefgh", category: "tool", chats: ["c1"] }],
    });
    expect(parseFactsReply(raw, ["c1"])).toEqual([]);
  });
});

describe("sameFact", () => {
  it("matches rewordings, not different facts", () => {
    expect(sameFact("Prefers Rust for command line tools", "prefers rust for command-line tools")).toBe(true);
    expect(sameFact("Prefers Rust for CLIs", "Prefers Python for data work")).toBe(false);
  });
});

describe("extractFacts", () => {
  const model = vi.fn(async (_id: string, prompt: string) => {
    const keys = [...prompt.matchAll(/^### (c\d+):/gm)].map((m) => m[1]!);
    return JSON.stringify({
      facts: [
        { text: "Prefers Rust for command line tools", category: "preference", confidence: 0.7, chats: [keys[0]] },
        { text: "Works on a project called Carryover", category: "project", confidence: 0.9, chats: keys },
      ],
    });
  });

  it("batches, merges duplicates across batches, and skips known facts", async () => {
    const inputs = Array.from({ length: 15 }, (_, i) =>
      input(i + 1, `msg ${i}`, `2026-11-${String(i + 1).padStart(2, "0")}T00:00:00Z`),
    );
    const progress = vi.fn();
    const facts = await extractFacts({
      providerId: "codex-cli",
      inputs,
      known: [{ text: "Works on a project called Carryover" }],
      run: model,
      onProgress: progress,
    });
    expect(model).toHaveBeenCalledTimes(memoryBatchCount(15));
    expect(facts.map((f) => f.text)).toEqual(["Prefers Rust for command line tools"]);
    expect(facts[0]!.conversationIds).toEqual([1, 11]); // first chat of each batch, merged
    expect(facts[0]!.learnedAt).toBe("2026-11-11T00:00:00Z");
    expect(facts[0]!.sources).toEqual(["codex"]);
    expect(progress).toHaveBeenLastCalledWith(2, 2);
  });
});

describe("conflicts and weight", () => {
  const now = Date.parse("2027-05-01T00:00:00Z");
  const old = fact(1, "Prefers tabs for indentation", { learnedAt: "2026-05-01T00:00:00Z" });
  const recent = fact(2, "Prefers spaces for indentation", { learnedAt: "2027-04-01T00:00:00Z" });

  it("halves weight every 180 days", () => {
    expect(factWeight({ confidence: 1, learnedAt: "2027-05-01T00:00:00Z" }, now)).toBeCloseTo(1);
    expect(factWeight({ confidence: 1, learnedAt: new Date(now - 180 * 86_400_000).toISOString() }, now)).toBeCloseTo(
      0.5,
    );
  });

  it("parses model conflicts and suggests the newer fact", () => {
    const raw = JSON.stringify({
      conflicts: [
        { a: "f1", b: "f2", reason: "tabs vs spaces" },
        { a: "f2", b: "f1" },
        { a: "f1", b: "f9" },
      ],
    });
    const out = parseConflicts(raw, [old, recent], now);
    expect(out).toHaveLength(1);
    expect(out[0]!.suggested.id).toBe(2);
    expect(buildConflictPrompt([old, recent])).toContain("f1: Prefers tabs");
  });

  it("returns nothing for unusable replies", () => {
    expect(parseConflicts("no conflicts found", [old, recent])).toEqual([]);
  });
});

describe("weekly review", () => {
  it("groups pending facts by week, newest first", () => {
    expect(weekStart("2026-11-22T10:00:00Z")).toBe("2026-11-16"); // Sunday -> Monday before
    const groups = reviewByWeek([
      fact(1, "a", { status: "pending", learnedAt: "2026-11-03T00:00:00Z" }),
      fact(2, "b", { status: "pending", learnedAt: "2026-11-20T00:00:00Z", confidence: 0.9 }),
      fact(3, "c", { status: "pending", learnedAt: "2026-11-21T00:00:00Z", confidence: 0.5 }),
      fact(4, "d", { status: "approved" }),
    ]);
    expect(groups.map((g) => [g.week, g.facts.map((f) => f.id)])).toEqual([
      ["2026-11-16", [2, 3]],
      ["2026-11-02", [1]],
    ]);
  });
});

describe("renderMemoryPack", () => {
  it("includes approved facts only, grouped, with their source apps", () => {
    const md = renderMemoryPack(
      [
        fact(1, "Prefers Rust", { sources: ["codex", "claude-code"] }),
        fact(2, "Builds Carryover", { category: "project" }),
        fact(3, "Rejected thing", { status: "rejected" }),
        fact(4, "Mail me at x@y.io", { category: "personal" }),
      ],
      { now: Date.parse("2026-11-02T00:00:00Z") },
    );
    expect(md).toContain("### Preferences\n- Prefers Rust _(from Codex, Claude Code)_");
    expect(md).toContain("### Projects\n- Builds Carryover");
    expect(md).not.toContain("Rejected thing");
    expect(md).toContain("Mail me at [email]");
  });
});
