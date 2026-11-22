import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { buildProviderList } from "@core/providers/registry";
import type { ConversationSummary } from "@core/types";
import { HandoffDialog } from "./HandoffDialog";

const runPrompt = vi.fn(async (_id: string, _prompt: string) => "Goal: ship the parser\nNext step: add tests");
vi.mock("@/lib/api", () => ({ api: { runPrompt: (id: string, p: string) => runPrompt(id, p) } }));

const conv: ConversationSummary = {
  id: 1,
  source: "claude-code",
  externalId: "s",
  title: "Parser work",
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-02T00:00:00Z",
  messageCount: 2,
};
const messages = [
  { role: "user" as const, content: "help me build a parser" },
  { role: "assistant" as const, content: "sure, here's a plan" },
];
const providers = buildProviderList([{ id: "codex-cli", kind: "codex-cli", status: { state: "ready" } }]);

describe("HandoffDialog", () => {
  it("warns before sending to an online model, then hands off an editable summary", async () => {
    const onContinue = vi.fn();
    render(
      <HandoffDialog
        conv={conv}
        messages={messages}
        providers={providers}
        onClose={() => {}}
        onContinue={onContinue}
      />,
    );
    expect(screen.getByText(/will be sent to OpenAI/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /Write handoff summary/ }));
    expect(runPrompt).toHaveBeenCalledWith("codex-cli", expect.stringContaining("User: help me build a parser"));

    const box = await screen.findByLabelText("Handoff summary");
    await userEvent.type(box, "\nUse Rust.");
    await userEvent.click(screen.getByRole("button", { name: "Continue in Compare" }));
    const prompt = onContinue.mock.calls[0]![0] as string;
    expect(prompt).toMatch(/^I'm continuing a conversation I started in Claude Code \("Parser work"\)/);
    expect(prompt).toContain("Next step: add tests\nUse Rust.");
  });

  it("asks for setup when no model is available", () => {
    render(
      <HandoffDialog
        conv={conv}
        messages={messages}
        providers={buildProviderList([])}
        onClose={() => {}}
        onContinue={() => {}}
      />,
    );
    expect(screen.getByText(/Set up a model/)).toBeInTheDocument();
  });
});
