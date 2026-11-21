import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildProviderList } from "@core/providers/registry";
import type { JudgePass } from "@core/types";
import type { Run } from "../compare/compareState";
import { JudgePanel } from "./JudgePanel";

const runPrompt = vi.fn<(id: string, prompt: string) => Promise<string>>();
const saveVerdict = vi.fn(async () => 1);
vi.mock("@/lib/api", () => ({
  api: {
    runPrompt: (id: string, prompt: string) => runPrompt(id, prompt),
    saveVerdict: () => saveVerdict(),
  },
}));

const providers = buildProviderList([
  { id: "claude-cli", kind: "claude-cli", status: { state: "ready" } },
  { id: "codex-cli", kind: "codex-cli", status: { state: "ready" } },
  { id: "ollama:qwen3", kind: "ollama", model: "qwen3", status: { state: "ready" } },
]);

const run = (runId: string, providerId: string, text: string): Run => ({
  runId,
  providerId,
  text,
  status: "done",
  startedAt: 0,
});
const runs = [run("r1", "claude-cli", "GOOD answer"), run("r2", "codex-cli", "WEAK answer")];

function pass(a: number, b: number, winner: JudgePass["winner"]): string {
  const c = { a, b, reason: "Model A is more precise" };
  return JSON.stringify({ categories: { accuracy: c, reasoning: c, completeness: c, clarity: c }, winner, summary: "" });
}

/** A fair judge: always prefers whichever slot holds the GOOD answer. */
const fairJudge = async (_id: string, prompt: string) =>
  prompt.indexOf("GOOD") < prompt.indexOf("WEAK") ? pass(9, 4, "A") : pass(4, 9, "B");

beforeEach(() => {
  runPrompt.mockReset();
  saveVerdict.mockClear();
});

describe("JudgePanel", () => {
  it("defaults to a judge that did not write either answer", () => {
    render(<JudgePanel question="Q" runs={runs} providers={providers} />);
    expect(screen.getByLabelText("Judge model")).toHaveValue("ollama:qwen3");
    expect(screen.queryByText(/judging its own answer/)).not.toBeInTheDocument();
  });

  it("shows a consistent winner anonymized, and reveals the model on request", async () => {
    runPrompt.mockImplementation(fairJudge);
    render(<JudgePanel question="Q" runs={runs} providers={providers} comparisonId={5} />);
    await userEvent.click(screen.getByRole("button", { name: /Compare answers/ }));

    expect(await screen.findByText(/Model A wins/)).toBeInTheDocument();
    expect(screen.getByText(/same result with order swapped/)).toBeInTheDocument();
    expect(screen.queryByText(/Claude\)/)).not.toBeInTheDocument();
    expect(runPrompt).toHaveBeenCalledTimes(2);
    expect(saveVerdict).toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: /Reveal models/ }));
    expect(screen.getByText(/Model A \(Claude\) wins/)).toBeInTheDocument();
  });

  it("refuses to declare a winner when the judge is position-biased", async () => {
    runPrompt.mockResolvedValue(pass(9, 4, "A")); // always prefers slot A
    render(<JudgePanel question="Q" runs={runs} providers={providers} />);
    await userEvent.click(screen.getByRole("button", { name: /Compare answers/ }));
    expect(await screen.findByText(/No verdict/)).toBeInTheDocument();
    expect(screen.getAllByText("Inconsistent")).toHaveLength(4);
  });

  it("warns about self-judging and cloud upload", async () => {
    render(<JudgePanel question="Q" runs={runs} providers={providers} />);
    await userEvent.selectOptions(screen.getByLabelText("Judge model"), "claude-cli");
    expect(screen.getByText(/Claude is judging its own answer/)).toBeInTheDocument();
    expect(screen.getByText(/Both answers will be sent to Anthropic/)).toBeInTheDocument();
  });

  it("shows judge errors", async () => {
    runPrompt.mockRejectedValue("Not logged in");
    render(<JudgePanel question="Q" runs={runs} providers={providers} />);
    await userEvent.click(screen.getByRole("button", { name: /Compare answers/ }));
    expect(await screen.findByText("Judge failed: Not logged in")).toBeInTheDocument();
  });

  it("renders nothing with fewer than two answers", () => {
    const { container } = render(<JudgePanel question="Q" runs={[runs[0]!]} providers={providers} />);
    expect(container).toBeEmptyDOMElement();
  });
});
