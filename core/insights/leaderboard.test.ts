// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { JudgeVerdict } from "../types";
import { buildLeaderboard, classifyPrompt, headlines, suggestFor, type VerdictRecord } from "./leaderboard";

/** A verdict between providers p1 (answer r1) and p2 (answer r2). */
function verdict(
  winner: "r1" | "r2" | "tie" | null,
  opts: { p1?: string; p2?: string; contestants?: boolean; categoryWinner?: "r1" | "r2" | null } = {},
): JudgeVerdict {
  const {
    p1 = "claude-cli",
    p2 = "codex-cli",
    contestants = true,
    categoryWinner = winner === "tie" ? null : winner,
  } = opts;
  return {
    judgeProviderId: "j",
    order: ["r1", "r2"],
    criteria: [],
    overall: { winner, consistent: winner !== null },
    categories: [
      {
        category: "accuracy",
        label: "Accuracy",
        winner: categoryWinner,
        consistent: categoryWinner !== null,
        scores: {},
        reason: "",
      },
    ],
    passes: [] as unknown as JudgeVerdict["passes"],
    ...(contestants ? { contestants: { r1: p1, r2: p2 } } : {}),
  };
}
const rec = (prompt: string, v: JudgeVerdict, i = 1): VerdictRecord => ({
  comparisonId: i,
  prompt,
  verdict: v,
  createdAt: "",
});

describe("classifyPrompt", () => {
  it.each([
    ["Fix this TypeScript error in my React component", "coding"],
    ["```py\nprint(1)\n```", "coding"],
    ["Solve for x: 2x + 3 = 11", "math"],
    ["Compare the pros and cons of nuclear power", "research"],
    ["Write a cover letter for a product role", "writing"],
    ["What should I cook tonight?", "general"],
    ["Write a blog post about Rust", "writing"],
    ["Write a Rust function that parses JSON and add a test", "coding"],
  ])("%s -> %s", (prompt, domain) => {
    expect(classifyPrompt(prompt)).toBe(domain);
  });
});

describe("buildLeaderboard", () => {
  it("counts only consistent verdicts with known contestants", () => {
    const board = buildLeaderboard([
      rec("fix this bug in my api", verdict("r2")),
      rec("refactor this python function", verdict("r2")),
      rec("write an email to my landlord", verdict("r1")),
      rec("explain why the sky is blue", verdict(null)), // judge changed its mind
      rec("old verdict", verdict("r1", { contestants: false })),
      rec("what is love", verdict("tie")),
    ]);
    expect(board).toMatchObject({ decided: 4, undecided: 1, unattributed: 1 });
    const codex = board.standings.find((s) => s.providerId === "codex-cli")!;
    expect(codex).toMatchObject({ wins: 2, losses: 1, ties: 1 });
    expect(codex.byDomain.coding).toEqual({ wins: 2, losses: 0, ties: 0 });
    expect(codex.byCriterion.Accuracy).toEqual({ wins: 2, losses: 1, ties: 0 });
    expect(board.standings[0]?.providerId).toBe("codex-cli"); // best win rate first
  });

  it("works when the answers were judged in either slot order", () => {
    const v = verdict("r1", { p1: "codex-cli", p2: "claude-cli" });
    const board = buildLeaderboard([rec("fix the bug", v)]);
    expect(board.standings.find((s) => s.providerId === "codex-cli")?.wins).toBe(1);
  });
});

describe("suggestFor and headlines", () => {
  const board = buildLeaderboard([
    rec("fix this bug in my api", verdict("r2")),
    rec("refactor this python function", verdict("r2")),
    rec("debug this sql query", verdict("r1")),
    rec("write a blog post", verdict("r1")),
  ]);

  it("suggests the model that wins this kind of prompt", () => {
    expect(suggestFor("why does my rust code panic?", board)).toEqual({
      providerId: "codex-cli",
      domain: "coding",
      wins: 2,
      decided: 3,
    });
  });

  it("stays quiet without enough evidence", () => {
    expect(suggestFor("write a poem", board)).toBeNull(); // only 1 writing win
    expect(suggestFor("what's for dinner", board)).toBeNull();
  });

  it("summarizes who wins what", () => {
    const label = (id: string) => (id === "codex-cli" ? "Codex" : "Claude Code");
    expect(headlines(board, label)).toEqual(["Codex wins coding (2 of 3)", "Claude Code wins writing (1 of 1)"]);
  });
});
