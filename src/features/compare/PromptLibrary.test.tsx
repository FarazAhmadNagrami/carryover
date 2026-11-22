import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { PromptLibrary } from "./PromptLibrary";

let store = [{ id: 1, name: "Code review", text: "Review this diff", createdAt: "" }];
const savePrompt = vi.fn(async (name: string, text: string) => {
  store = [{ id: 2, name, text, createdAt: "" }, ...store];
  return 2;
});
const deletePrompt = vi.fn(async (id: number) => {
  store = store.filter((p) => p.id !== id);
});
vi.mock("@/lib/api", () => ({
  api: {
    listPrompts: async () => store,
    savePrompt: (n: string, t: string) => savePrompt(n, t),
    deletePrompt: (id: number) => deletePrompt(id),
  },
}));

describe("PromptLibrary", () => {
  it("loads a saved prompt into the prompt box", async () => {
    const onUse = vi.fn();
    render(<PromptLibrary prompt="" onUse={onUse} />);
    await userEvent.click(await screen.findByRole("button", { name: /Library · 1/ }));
    await userEvent.click(screen.getByRole("button", { name: /^Code review/ }));
    expect(onUse).toHaveBeenCalledWith("Review this diff");
  });

  it("saves the current prompt under a name, and deletes", async () => {
    render(<PromptLibrary prompt="Explain monads simply" onUse={() => {}} />);
    await userEvent.click(screen.getByRole("button", { name: /Save prompt/ }));
    await userEvent.type(screen.getByLabelText("Prompt name"), "Monads{Enter}");
    expect(savePrompt).toHaveBeenCalledWith("Monads", "Explain monads simply");
    await waitFor(() => expect(screen.getByRole("button", { name: /Library · 2/ })).toBeInTheDocument());

    await userEvent.click(screen.getByRole("button", { name: /Library/ }));
    await userEvent.click(screen.getByRole("button", { name: "Delete Monads" }));
    expect(deletePrompt).toHaveBeenCalledWith(2);
  });

  it("can't save an empty prompt", () => {
    render(<PromptLibrary prompt="  " onUse={() => {}} />);
    expect(screen.getByRole("button", { name: /Save prompt/ })).toBeDisabled();
  });
});
