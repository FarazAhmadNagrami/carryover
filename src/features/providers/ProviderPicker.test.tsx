import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { buildProviderList, NOT_SET_UP } from "@core/providers/registry";
import { ProviderPicker } from "./ProviderPicker";

const providers = buildProviderList([
  { id: "claude-cli", kind: "claude-cli", status: { state: "signed-out", hint: "Run `claude auth login`" } },
  { id: "codex-cli", kind: "codex-cli", version: "codex-cli 0.147.0", status: { state: "ready" } },
]);

describe("ProviderPicker", () => {
  it("greys out missing providers with the 'not set up' message", () => {
    render(<ProviderPicker providers={providers} selected={[]} onToggle={() => {}} />);
    const ollama = screen.getByRole("checkbox", { name: /Ollama/ });
    expect(ollama).toBeDisabled();
    expect(screen.getAllByText(NOT_SET_UP)).toHaveLength(2); // Gemini + Ollama
  });

  it("shows why an installed CLI is unavailable", () => {
    render(<ProviderPicker providers={providers} selected={[]} onToggle={() => {}} />);
    expect(screen.getByRole("checkbox", { name: /Claude/ })).toBeDisabled();
    expect(screen.getByText("Run `claude auth login`")).toBeInTheDocument();
  });

  it("labels cloud and local providers", () => {
    render(<ProviderPicker providers={providers} selected={[]} onToggle={() => {}} />);
    expect(screen.getAllByText("Cloud")).toHaveLength(3);
    expect(screen.getAllByText("Local")).toHaveLength(1);
  });

  it("toggles available providers", async () => {
    const onToggle = vi.fn();
    render(<ProviderPicker providers={providers} selected={[]} onToggle={onToggle} />);
    await userEvent.click(screen.getByRole("checkbox", { name: /ChatGPT/ }));
    expect(onToggle).toHaveBeenCalledWith("codex-cli");
  });
});
