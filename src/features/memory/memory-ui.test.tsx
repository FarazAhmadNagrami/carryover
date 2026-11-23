import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Fact } from "@core/memory/memory";
import { buildProviderList } from "@core/providers/registry";
import { MemoryPage } from "./MemoryPage";
import { TransferDialog } from "./TransferDialog";

const fact = (id: number, text: string, status: Fact["status"], extra: Partial<Fact> = {}): Fact => ({
  id,
  text,
  category: "preference",
  confidence: 0.8,
  status,
  conversationIds: [id],
  sources: ["codex"],
  learnedAt: "2026-11-20T00:00:00Z",
  providerId: "codex-cli",
  ...extra,
});

let facts: Fact[] = [];
let consent: string[] | null = null;
let userText = "mail me at a@b.io, I use Rust";
const calls = {
  runPrompt: vi.fn(async (_id: string, prompt: string): Promise<string> => {
    if (prompt.includes("Find pairs that contradict"))
      return JSON.stringify({ conflicts: [{ a: "f1", b: "f2", reason: "tabs vs spaces" }] });
    const keys = [...prompt.matchAll(/^### (c\d+):/gm)].map((m) => m[1]!);
    return JSON.stringify({
      facts: [{ text: "Prefers Rust", category: "preference", confidence: 0.9, chats: [keys[0]] }],
    });
  }),
  saveFacts: vi.fn(async () => [9]),
  setFactStatus: vi.fn(async (id: number, status: Fact["status"]) => {
    facts = facts.map((f) => (f.id === id ? { ...f, status } : f));
  }),
  writeMemoryFile: vi.fn(async () => "C:/home/.codex/AGENTS.md"),
  setSetting: vi.fn(async (_k: string, v: unknown) => {
    consent = v as string[];
  }),
  markMemoryProcessed: vi.fn(async () => {}),
};

vi.mock("@/lib/api", () => ({
  api: {
    listFacts: async () => facts,
    getSetting: async () => consent,
    setSetting: (k: string, v: unknown) => calls.setSetting(k, v),
    memoryInputs: async () => [
      {
        conversationId: 1,
        source: "codex",
        title: "Rust CLI",
        updatedAt: "2026-11-20T00:00:00Z",
        userText,
      },
    ],
    runPrompt: (id: string, p: string) => calls.runPrompt(id, p),
    cancelRun: async () => true,
    saveFacts: (...a: unknown[]) => calls.saveFacts(...(a as [])),
    markMemoryProcessed: (...a: unknown[]) => calls.markMemoryProcessed(...(a as [])),
    setFactStatus: (id: number, s: Fact["status"]) => calls.setFactStatus(id, s),
    updateFactText: async () => {},
    deleteFact: async () => {},
    memoryFileStatus: async (t: string) => ({
      path: t === "codex" ? "~/.codex/AGENTS.md" : "~/.claude/CLAUDE.md",
      exists: false,
      section: null,
    }),
    writeMemoryFile: (...a: unknown[]) => calls.writeMemoryFile(...(a as [])),
    removeMemorySection: async () => {},
    mcpInfo: async () => ({ serverPath: "C:/app/carryover-mcp.exe", dbPath: "x" }),
    actionPlan: async (a: { client?: string }) => ({
      command: `${a.client === "codex" ? "codex" : "claude"} mcp add carryover -- "C:/app/carryover-mcp.exe"`,
    }),
    runAction: async () => ({}),
  },
}));

const providers = buildProviderList([{ id: "codex-cli", kind: "codex-cli", status: { state: "ready" } }]);

beforeEach(() => {
  facts = [];
  consent = null;
  userText = "mail me at a@b.io, I use Rust";
  Object.values(calls).forEach((m) => m.mockClear());
});

describe("Memory tab", () => {
  it("shows what an online model will read, needs consent, then saves facts for review", async () => {
    render(<MemoryPage providers={providers} />);
    const card = await screen
      .findByRole("generic", { name: "Update memory" })
      .catch(() => screen.getByLabelText("Update memory"));
    await within(card).findByText(/1 new or changed chats/);
    expect(within(card).getByText(/your own messages/)).toBeInTheDocument();
    expect(within(card).getByText("1")).toBeInTheDocument(); // one email removed by the filter

    await userEvent.click(within(card).getByRole("button", { name: /Update memory/ }));
    expect(calls.runPrompt).not.toHaveBeenCalled();
    await userEvent.click(within(card).getByRole("checkbox", { name: /I understand/ }));
    await userEvent.click(within(card).getByRole("button", { name: /Update memory/ }));

    await waitFor(() => expect(calls.saveFacts).toHaveBeenCalled());
    const sent = calls.runPrompt.mock.calls[0]![1];
    expect(sent).toContain("[email]");
    expect(sent).not.toContain("a@b.io");
    expect(calls.setSetting).toHaveBeenCalledWith("memoryConsent", ["codex-cli"]);
    expect(calls.markMemoryProcessed).toHaveBeenCalledWith([1]);
  });

  it("offers Quick or Full for long chats, and Full reads everything in more requests", async () => {
    consent = ["codex-cli"];
    userText = Array.from({ length: 80 }, (_, i) => `note ${i}: ${"detail ".repeat(15)}`).join("\u001e"); // host separates messages
    render(<MemoryPage providers={providers} />);
    const card = screen.getByLabelText("Update memory");
    const quick = await within(card).findByRole("radio", { name: /Quick/ });
    expect(quick).toBeChecked();
    expect(within(card).getByText(/Facts from later in long chats can be missed/)).toBeInTheDocument();
    await userEvent.click(within(card).getByRole("radio", { name: /Full \(best\)/ }));
    await userEvent.click(within(card).getByRole("button", { name: /Update memory/ }));
    await waitFor(() => expect(calls.markMemoryProcessed).toHaveBeenCalledWith([1]));
    const sent = calls.runPrompt.mock.calls.map((c) => c[1]).join("\n");
    expect(sent).toContain("note 79:");
    expect(sent).toMatch(/Rust CLI \(part \d+ of \d+\)/);
  });

  it("lets the user keep or reject what was learned", async () => {
    facts = [fact(1, "Prefers Rust", "pending"), fact(2, "Uses Vim", "pending")];
    render(<MemoryPage providers={providers} />);
    await userEvent.click(await screen.findByRole("button", { name: "Keep: Prefers Rust" }));
    await userEvent.click(screen.getByRole("button", { name: "Reject: Uses Vim" }));
    expect(calls.setFactStatus).toHaveBeenCalledWith(1, "approved");
    expect(calls.setFactStatus).toHaveBeenCalledWith(2, "rejected");
  });

  it("resolves a conflict by rejecting the other fact", async () => {
    facts = [
      fact(1, "Prefers tabs", "approved", { learnedAt: "2026-01-01T00:00:00Z" }),
      fact(2, "Prefers spaces", "approved", { learnedAt: "2026-11-01T00:00:00Z" }),
    ];
    render(<MemoryPage providers={providers} />);
    const card = screen.getByLabelText("Conflicts");
    await waitFor(() => expect(within(card).getByRole("button", { name: /Check for conflicts/ })).toBeEnabled());
    await userEvent.click(within(card).getByRole("button", { name: /Check for conflicts/ }));
    expect(await within(card).findByText("tabs vs spaces")).toBeInTheDocument();
    expect(within(card).getByText(/newer \/ more confident/)).toBeInTheDocument();
    await userEvent.click(within(card).getAllByRole("button", { name: "Keep this" })[1]!); // keep spaces
    expect(calls.setFactStatus).toHaveBeenCalledWith(1, "rejected");
  });

  it("writes approved memories to a memory file only after a preview", async () => {
    facts = [fact(1, "Prefers Rust", "approved")];
    render(<MemoryPage providers={providers} />);
    const share = await screen.findByLabelText("Share memory");
    const codexRow = (await within(share).findByText("~/.codex/AGENTS.md")).closest("li")!;
    await userEvent.click(within(codexRow).getByRole("button", { name: /Add/ }));
    expect(within(codexRow).getByText(/Prefers Rust/)).toBeInTheDocument();
    await userEvent.click(within(codexRow).getByRole("button", { name: "Write to AGENTS.md" }));
    expect(calls.writeMemoryFile).toHaveBeenCalledWith("codex", expect.stringContaining("- Prefers Rust"));
    expect(within(share).getByText(/claude mcp add carryover -- "C:\/app\/carryover-mcp.exe"/)).toBeInTheDocument();
  });
});

describe("TransferDialog", () => {
  it("explains when a topic has nothing approved yet", async () => {
    facts = [fact(1, "Prefers Rust", "pending")];
    render(<TransferDialog topic="Rust" conversationIds={[1]} target="codex" onClose={() => {}} />);
    expect(await screen.findByText(/1 are waiting for review/)).toBeInTheDocument();
  });

  it("sends only the approved memories from the topic's chats", async () => {
    facts = [fact(1, "Prefers Rust", "approved"), fact(2, "Other topic fact", "approved")];
    render(<TransferDialog topic="Rust" conversationIds={[1]} target="codex" onClose={() => {}} />);
    await userEvent.click(await screen.findByRole("button", { name: "Write to Codex" }));
    const written = calls.writeMemoryFile.mock.calls[0] as unknown as [string, string];
    expect(written[1]).toContain("Prefers Rust");
    expect(written[1]).not.toContain("Other topic fact");
  });
});
