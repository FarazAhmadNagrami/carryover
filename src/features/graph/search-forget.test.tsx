import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ConversationSummary } from "@core/types";
import { ConversationPanel } from "./GraphPage";
import { SearchBox } from "./SearchBox";

const search = vi.fn(async (q: string) => [
  {
    conversationId: 7,
    source: "codex" as const,
    title: "Rate limiting the API",
    updatedAt: "2026-11-01T00:00:00Z",
    snippet: `use a [${q}] bucket per user`,
  },
]);
const forgetConversation = vi.fn(async () => {});
vi.mock("@/lib/api", () => ({
  api: {
    search: (q: string) => search(q),
    forgetConversation: (...a: unknown[]) => forgetConversation(...(a as [])),
    getMessages: async () => [{ role: "user", content: "hello" }],
  },
}));

beforeEach(() => {
  search.mockClear();
  forgetConversation.mockClear();
});

describe("SearchBox", () => {
  it("debounces, filters the graph to matches and highlights hits", async () => {
    const onResults = vi.fn();
    const onOpen = vi.fn();
    render(<SearchBox onResults={onResults} onOpen={onOpen} />);
    await userEvent.type(screen.getByLabelText("Search chats"), "token");

    await waitFor(() => expect(search).toHaveBeenCalledTimes(1)); // one call after typing stops
    expect(search).toHaveBeenCalledWith("token");
    expect(onResults).toHaveBeenLastCalledWith([7]);
    expect(await screen.findByText("token", { selector: "mark" })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /Rate limiting the API/ }));
    expect(onOpen).toHaveBeenCalledWith(7);
  });

  it("clears the filter when the box is emptied", async () => {
    const onResults = vi.fn();
    render(<SearchBox onResults={onResults} onOpen={() => {}} />);
    await userEvent.type(screen.getByLabelText("Search chats"), "x");
    await waitFor(() => expect(onResults).toHaveBeenLastCalledWith([7]));
    await userEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(onResults).toHaveBeenLastCalledWith(null);
  });
});

describe("Forget", () => {
  const conv: ConversationSummary = {
    id: 3,
    source: "claude-code",
    externalId: "s",
    title: "Secret plans",
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-02T00:00:00Z",
    messageCount: 1,
  };

  it("asks first, explains what happens, then forgets", async () => {
    const onForgotten = vi.fn();
    await act(async () => {
      render(<ConversationPanel conv={conv} onClose={() => {}} onForgotten={onForgotten} />);
    });
    await userEvent.click(screen.getByRole("button", { name: "Forget this chat" }));
    const dialog = screen.getByRole("alertdialog", { name: "Forget this chat?" });
    expect(dialog).toHaveTextContent("is not touched");
    expect(forgetConversation).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Forget" }));
    expect(forgetConversation).toHaveBeenCalledWith(3);
    expect(onForgotten).toHaveBeenCalled();
  });

  it("does nothing on cancel", async () => {
    await act(async () => {
      render(<ConversationPanel conv={conv} onClose={() => {}} onForgotten={() => {}} />);
    });
    await userEvent.click(screen.getByRole("button", { name: "Forget this chat" }));
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(forgetConversation).not.toHaveBeenCalled();
  });
});
