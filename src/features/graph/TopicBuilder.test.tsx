import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildProviderList, NOT_SET_UP } from "@core/providers/registry";
import { TopicBuilder } from "./TopicBuilder";

const state = { consent: null as string[] | null };
const runPrompt = vi.fn(async (_id: string, prompt: string) => {
  const keys = [...prompt.matchAll(/^(c\d+) \| /gm)].map((m) => m[1]!);
  return JSON.stringify({ topics: [{ name: "Everything", description: "all", chats: keys }] });
});
const saveTopicSet = vi.fn(async () => 7);
const cancelRun = vi.fn(async () => true);
const setSetting = vi.fn(async (_k: string, v: unknown) => {
  state.consent = v as string[];
});

vi.mock("@/lib/api", () => ({
  api: {
    getSetting: async () => state.consent,
    setSetting: (k: string, v: unknown) => setSetting(k, v),
    listTopicInputs: async () => [
      { conversationId: 1, source: "codex", title: "Fix login", snippet: "the login page 500s" },
      { conversationId: 2, source: "claude-code", title: "Trip plan", snippet: "3 days in Lisbon" },
    ],
    runPrompt: (id: string, p: string) => runPrompt(id, p),
    cancelRun: (...a: unknown[]) => cancelRun(...(a as [])),
    saveTopicSet: (...a: unknown[]) => saveTopicSet(...(a as [])),
  },
}));

const withLocal = buildProviderList([
  { id: "codex-cli", kind: "codex-cli", status: { state: "ready" } },
  { id: "ollama:llama3.2", kind: "ollama", model: "llama3.2", status: { state: "ready" } },
]);
const onlineOnly = buildProviderList([{ id: "codex-cli", kind: "codex-cli", status: { state: "ready" } }]);

beforeEach(() => {
  state.consent = null;
  runPrompt.mockClear();
  saveTopicSet.mockClear();
  setSetting.mockClear();
});

describe("TopicBuilder", () => {
  it("prefers a local model and builds without any warning", async () => {
    const onBuilt = vi.fn();
    render(<TopicBuilder providers={withLocal} conversationCount={2} onBuilt={onBuilt} />);
    expect(screen.getByRole("radio", { name: /llama3.2/ })).toBeChecked();
    expect(screen.queryByText(/will be sent to/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /Build topic graph/ }));
    await waitFor(() => expect(onBuilt).toHaveBeenCalledWith(7));
    expect(saveTopicSet).toHaveBeenCalledWith("ollama:llama3.2", "llama3.2 (Ollama)", 2, {
      topics: [{ name: "Everything", description: "all", conversationIds: [1, 2] }],
    });
  });

  it("greys out models that aren't set up", () => {
    render(<TopicBuilder providers={withLocal} conversationCount={2} onBuilt={() => {}} />);
    expect(screen.getByRole("radio", { name: /Claude Code/ })).toBeDisabled();
    expect(screen.getAllByText(NOT_SET_UP).length).toBeGreaterThan(0);
  });

  it("explains what an online model receives and needs confirmation once", async () => {
    const onBuilt = vi.fn();
    const { unmount } = render(<TopicBuilder providers={onlineOnly} conversationCount={2} onBuilt={onBuilt} />);
    expect(screen.getByText(/first 200 characters/)).toBeInTheDocument();
    expect(screen.getByText(/Full chats are never sent/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /Build topic graph/ }));
    expect(runPrompt).not.toHaveBeenCalled();
    expect(screen.getByText(/Please confirm/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole("checkbox", { name: /I understand/ }));
    await userEvent.click(screen.getByRole("button", { name: /Build topic graph/ }));
    await waitFor(() => expect(onBuilt).toHaveBeenCalled());
    expect(setSetting).toHaveBeenCalledWith("topicConsent", ["codex-cli"]);
    // what was actually sent: keys, titles, snippets only
    const sent = runPrompt.mock.calls[0]![1];
    expect(sent).toContain("c1 | Fix login | the login page 500s");
    unmount();

    // second time: no checkbox, still shows what is sent
    render(<TopicBuilder providers={onlineOnly} conversationCount={2} onBuilt={() => {}} />);
    await waitFor(() => expect(screen.queryByRole("checkbox", { name: /I understand/ })).not.toBeInTheDocument());
    expect(screen.getByText(/first 200 characters/)).toBeInTheDocument();
  });

  it("can be stopped", async () => {
    let release: () => void = () => {};
    runPrompt.mockImplementationOnce(() => new Promise<string>((r) => (release = () => r("{}"))));
    const onBuilt = vi.fn();
    render(<TopicBuilder providers={withLocal} conversationCount={2} onBuilt={onBuilt} />);
    await userEvent.click(screen.getByRole("button", { name: /Build topic graph/ }));
    await userEvent.click(await screen.findByRole("button", { name: "Stop" }));
    expect(cancelRun).toHaveBeenCalled(); // the running model call is killed
    release();
    await waitFor(() => expect(screen.getByRole("button", { name: /Build topic graph/ })).toBeEnabled());
    expect(onBuilt).not.toHaveBeenCalled();
    expect(saveTopicSet).not.toHaveBeenCalled();
  });
});
