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

  it("carries a chat over to a target app: continue with its model, or copy", async () => {
    const onContinue = vi.fn();
    const onDone = vi.fn();
    const writeText = vi.fn(async () => {});
    Object.assign(navigator, { clipboard: { writeText } });
    render(
      <HandoffDialog
        conv={conv}
        messages={messages}
        providers={providers}
        target={{ label: "Codex", providerId: "codex-cli" }}
        onClose={() => {}}
        onContinue={onContinue}
        onDone={onDone}
      />,
    );
    expect(screen.getByText("Carry over to Codex")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /Write handoff summary/ }));
    await screen.findByLabelText("Handoff summary");

    await userEvent.click(screen.getByRole("button", { name: "Copy for Codex" }));
    expect(writeText).toHaveBeenCalledWith(expect.stringMatching(/^I'm continuing a conversation/));
    expect(await screen.findByRole("button", { name: "Copied" })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Continue with Codex" }));
    expect(onContinue).toHaveBeenCalledWith(expect.stringContaining("Parser work"), "codex-cli");
    expect(onDone).toHaveBeenCalledTimes(2);
  });

  it("offers only copy for apps it can't run, like ChatGPT", async () => {
    render(
      <HandoffDialog
        conv={conv}
        messages={messages}
        providers={providers}
        target={{ label: "ChatGPT" }}
        onClose={() => {}}
        onContinue={() => {}}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: /Write handoff summary/ }));
    await screen.findByLabelText("Handoff summary");
    expect(screen.getByRole("button", { name: "Copy for ChatGPT" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Continue/ })).not.toBeInTheDocument();
  });

  it("offers Quick or Full for a long chat; Full reads every part, then combines", async () => {
    runPrompt.mockClear();
    const long = Array.from({ length: 40 }, (_, i) => ({
      role: (i % 2 ? "assistant" : "user") as "user" | "assistant",
      content: `point ${i}: ${"word ".repeat(400)}`,
    }));
    render(
      <HandoffDialog conv={conv} messages={long} providers={providers} onClose={() => {}} onContinue={() => {}} />,
    );
    expect(screen.getByText(/This chat is long/)).toBeInTheDocument();
    const full = screen.getByRole("radio", { name: /Full \(best\)/ });
    expect(screen.getByRole("radio", { name: /Quick/ })).toBeChecked();
    expect(screen.getByText(/Points from the middle can be missed/)).toBeInTheDocument();

    await userEvent.click(full);
    expect(screen.getByText(/The whole chat .* will be sent to OpenAI, in \d+ parts/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /Write handoff summary/ }));
    await screen.findByLabelText("Handoff summary");

    const prompts = runPrompt.mock.calls.map((c) => c[1]);
    const parts = prompts.filter((p) => /You are reading part \d+ of \d+/.test(p));
    expect(parts.length).toBeGreaterThan(1);
    expect(prompts).toHaveLength(parts.length + 1);
    expect(prompts.at(-1)).toMatch(/notes on consecutive parts/);
    expect(prompts.join("\n")).toContain("point 20:"); // the middle is read too
    expect(screen.getByText(/Full summary: read all \d+ parts/)).toBeInTheDocument();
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
