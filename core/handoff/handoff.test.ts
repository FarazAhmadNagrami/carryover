// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Message } from "../types";
import { buildContinuationPrompt, buildHandoffSummaryPrompt, transcriptForHandoff } from "./handoff";

const msg = (role: Message["role"], content: string): Message => ({ role, content });

describe("transcriptForHandoff", () => {
  it("keeps short chats whole", () => {
    const r = transcriptForHandoff([msg("user", "hi"), msg("assistant", "hello")]);
    expect(r).toEqual({ text: "User: hi\n\nAssistant: hello", trimmed: false });
  });

  it("keeps the goal and the latest messages of long chats", () => {
    const messages = [
      msg("user", "GOAL: build a parser"),
      ...Array.from({ length: 200 }, (_, i) => msg(i % 2 ? "user" : "assistant", `middle ${i} ${"x".repeat(200)}`)),
      msg("assistant", "LATEST: tests pass"),
    ];
    const r = transcriptForHandoff(messages, 3000);
    expect(r.trimmed).toBe(true);
    expect(r.text.length).toBeLessThanOrEqual(3000);
    expect(r.text.startsWith("User: GOAL: build a parser")).toBe(true);
    expect(r.text).toContain("earlier messages omitted");
    expect(r.text.endsWith("Assistant: LATEST: tests pass")).toBe(true);
    expect(r.text).not.toContain("middle 0 ");
  });

  it("keeps the end of a single huge message", () => {
    const r = transcriptForHandoff([msg("user", "goal"), msg("assistant", "a".repeat(9000) + "END")], 2000);
    expect(r.text.endsWith("END")).toBe(true);
    expect(r.text.length).toBeLessThanOrEqual(2000);
  });
});

describe("prompts", () => {
  it("asks for a structured summary with the transcript fenced", () => {
    const p = buildHandoffSummaryPrompt("Parser", [msg("user", "build it")]);
    expect(p).toContain("Goal:");
    expect(p).toContain("Next step:");
    expect(p).toContain("<<<ANSWER>>>\nUser: build it\n<<<ANSWER>>>");
  });

  it("opens the continuation with context", () => {
    const p = buildContinuationPrompt("Codex", "Parser", "Goal: x\n");
    expect(p).toMatch(/^I'm continuing a conversation I started in Codex \("Parser"\)/);
    expect(p).toContain("Goal: x\n\nPlease pick up from here.");
  });
});
