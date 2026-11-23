// @vitest-environment node
import { describe, expect, it } from "vitest";
import { FULL_MESSAGE_CHARS, MEMORY_CHARS, MESSAGE_SEP, memoryPlan, prepareInputs, splitText, type MemoryInput } from "./memory";

const input = (id: number, userText: string): MemoryInput => ({
  conversationId: id,
  source: "claude",
  title: `Chat ${id}`,
  updatedAt: "2026-11-01T00:00:00Z",
  userText,
});

describe("splitText", () => {
  it("keeps short text whole and splits long text at line breaks, losing nothing", () => {
    expect(splitText("hello")).toEqual(["hello"]);
    const lines = Array.from({ length: 100 }, (_, i) => `line ${i} ${"word ".repeat(10)}`);
    const parts = splitText(lines.join("\n"));
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) expect(p.length).toBeLessThanOrEqual(MEMORY_CHARS);
    const back = parts.join("\n");
    for (let i = 0; i < 100; i++) expect(back).toContain(`line ${i} `);
  });
});

describe("read modes", () => {
  // The host separates messages with MESSAGE_SEP in a full read.
  const long = Array.from({ length: 60 }, (_, i) => `point ${i}: ${"detail ".repeat(12)}`).join(MESSAGE_SEP);
  const inputs = [input(1, "short chat"), input(2, `${long}${MESSAGE_SEP}my email is a@b.io`)];

  it("quick reads the start of each chat; full reads all of it in labelled parts", () => {
    const quick = prepareInputs(inputs, "quick").inputs;
    expect(quick).toHaveLength(2);
    expect(quick[1]!.userText.length).toBeLessThanOrEqual(MEMORY_CHARS);
    expect(quick[1]!.userText).not.toContain("point 59:");

    const full = prepareInputs(inputs, "full");
    expect(full.inputs.length).toBeGreaterThan(2);
    expect(full.inputs.filter((i) => i.conversationId === 2).at(-1)!.title).toMatch(/Chat 2 \(part \d+ of \d+\)/);
    const all = full.inputs.map((i) => i.userText).join("\n");
    expect(all).toContain("point 59:");
    expect(all).toContain("[email]");
    expect(all).not.toContain("a@b.io");
    expect(full.redactions).toBe(1);
  });

  it("shortens a long pasted message in a full read, keeping both ends", () => {
    const paste = `START ${"x".repeat(20_000)} END`;
    const out = prepareInputs([input(3, ["first message", paste, "last message"].join(MESSAGE_SEP))], "full").inputs;
    const all = out.map((i) => i.userText).join("\n");
    expect(all).toContain("first message");
    expect(all).toContain("START");
    expect(all).toContain("END");
    expect(all).toContain("last message");
    expect(all).toMatch(/characters of pasted text omitted/);
    expect(all.length).toBeLessThan(FULL_MESSAGE_CHARS + 200);
  });

  it("plans requests and coverage for both modes", () => {
    const plan = memoryPlan(inputs);
    expect(plan.chats).toBe(2);
    expect(plan.quick.requests).toBe(1);
    expect(plan.full.requests).toBeGreaterThanOrEqual(1);
    expect(plan.full.chars).toBeGreaterThan(plan.quick.chars);
    expect(plan.quickCoverage).toBeLessThan(50);
    expect(memoryPlan([input(1, "short")]).quickCoverage).toBe(100);
  });
});
