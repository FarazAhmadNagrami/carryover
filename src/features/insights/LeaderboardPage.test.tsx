import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { buildProviderList } from "@core/providers/registry";
import { LeaderboardPage } from "./LeaderboardPage";

const listVerdicts = vi.fn();
vi.mock("@/lib/api", () => ({ api: { listVerdicts: () => listVerdicts() } }));

const providers = buildProviderList([
  { id: "claude-cli", kind: "claude-cli", status: { state: "ready" } },
  { id: "codex-cli", kind: "codex-cli", status: { state: "ready" } },
]);

const v = (prompt: string, winner: "r1" | "r2") => ({
  comparisonId: 1,
  prompt,
  createdAt: "",
  verdict: {
    judgeProviderId: "j",
    order: ["r1", "r2"],
    criteria: [],
    overall: { winner, consistent: true },
    categories: [{ category: "accuracy", label: "Accuracy", winner, consistent: true, scores: {}, reason: "" }],
    passes: [],
    contestants: { r1: "claude-cli", r2: "codex-cli" },
  },
});

describe("LeaderboardPage", () => {
  it("explains how to get results when nothing is judged yet", async () => {
    listVerdicts.mockResolvedValue([]);
    render(<LeaderboardPage providers={providers} />);
    expect(await screen.findByText(/No judged comparisons yet/)).toBeInTheDocument();
  });

  it("shows highlights and standings by app name", async () => {
    listVerdicts.mockResolvedValue([v("fix this bug in my api", "r2"), v("debug this python test", "r2")]);
    render(<LeaderboardPage providers={providers} />);
    expect(await screen.findByText("Codex wins coding (2 of 2)")).toBeInTheDocument();
    const table = screen.getByRole("table", { name: "Standings" });
    expect(table).toHaveTextContent("Codex100%20");
    expect(table).toHaveTextContent("Claude Code0%02");
  });
});
