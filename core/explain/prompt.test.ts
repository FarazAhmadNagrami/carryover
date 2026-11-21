// @vitest-environment node
import { describe, expect, it } from "vitest";
import { buildExplainPrompt, normalizeQuote, QUOTE_MAX } from "./prompt";

describe("normalizeQuote", () => {
  it("collapses whitespace from multi-line selections", () => {
    expect(normalizeQuote("  use\n  PRAGMA\tuser_version \n")).toBe("use PRAGMA user_version");
  });
  it("caps very long selections", () => {
    expect(normalizeQuote("x".repeat(5000))).toHaveLength(QUOTE_MAX);
  });
});

describe("buildExplainPrompt", () => {
  it("includes question, answer and quote in separate fenced blocks", () => {
    const p = buildExplainPrompt("Q?", "Full answer.", "answer");
    expect(p).toContain("## Original question\n<<<ANSWER>>>\nQ?\n<<<ANSWER>>>");
    expect(p).toContain("## Selected line to explain\n<<<ANSWER>>>\nanswer\n<<<ANSWER>>>");
  });
});
