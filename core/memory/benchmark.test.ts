// @vitest-environment node
import { describe, expect, it } from "vitest";
import { buildRecallPrompt, pct, recalled, scoreRecall } from "./benchmark";
import type { Fact } from "./memory";

const fact = (id: number, text: string, status: Fact["status"] = "approved"): Fact => ({
  id,
  text,
  category: "preference",
  confidence: 0.8,
  status,
  conversationIds: [],
  sources: [],
  learnedAt: "2026-11-01T00:00:00Z",
  providerId: "p",
});

describe("buildRecallPrompt", () => {
  it("asks the same question with or without the memory pack", () => {
    expect(buildRecallPrompt()).toMatch(/^List everything you know about me/);
    expect(buildRecallPrompt("## Memory\n- Prefers Rust")).toMatch(
      /^## Memory\n- Prefers Rust\n\n---\n\nList everything/,
    );
  });
});

describe("recalled", () => {
  it("matches a fact restated in other words on one line", () => {
    expect(recalled("Prefers Rust for command line tools", "- You like Rust for your command line tools")).toBe(true);
    expect(recalled("Is building an app called Carryover", "You're building Carryover, a local app")).toBe(true);
  });
  it("doesn't match unrelated or scattered words", () => {
    expect(recalled("Prefers Rust for command line tools", "I don't know anything about you yet.")).toBe(false);
    expect(recalled("Prefers Rust for command line tools", "Rust is nice\nYou use tools\nThe command is ls")).toBe(
      false,
    );
  });
});

describe("scoreRecall", () => {
  it("scores approved facts only", () => {
    const facts = [
      fact(1, "Prefers Rust for CLIs"),
      fact(2, "Builds Carryover"),
      fact(3, "Pending guess here", "pending"),
    ];
    const s = scoreRecall("- prefers Rust for CLIs\n- unrelated", facts);
    expect(s).toEqual({ matched: 1, total: 2, recalledIds: [1] });
    expect(pct(s)).toBe(50);
    expect(pct({ matched: 0, total: 0, recalledIds: [] })).toBe(0);
  });
});
