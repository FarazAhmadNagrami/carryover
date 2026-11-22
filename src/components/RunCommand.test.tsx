import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RunAction } from "@/lib/api";
import { RunCommand } from "./RunCommand";

const actionPlan = vi.fn(async (_a: RunAction) => ({ command: "codex", dir: "C:\\dev\\proj" }));
const runAction = vi.fn(async (_a: RunAction) => ({ command: "codex", dir: "C:\\dev\\proj" }));
vi.mock("@/lib/api", () => ({
  api: {
    actionPlan: (a: RunAction) => actionPlan(a),
    runAction: (a: RunAction) => runAction(a),
  },
}));
afterEach(cleanup);

describe("RunCommand", () => {
  it("shows the host's command and runs it only after approval", async () => {
    const onRan = vi.fn();
    const action: RunAction = { kind: "openApp", app: "codex", conversationId: 3 };
    render(<RunCommand action={action} notes={["Paste the message after it opens."]} onRan={onRan} />);
    expect(await screen.findByText("codex")).toBeInTheDocument();
    expect(screen.getByText(/In folder: C:\\dev\\proj/)).toBeInTheDocument();
    expect(actionPlan).toHaveBeenCalledWith(action);

    await userEvent.click(screen.getByRole("button", { name: "Run: codex" }));
    const dialog = screen.getByRole("dialog", { name: "Run this command?" });
    expect(dialog).toHaveTextContent("Paste the message after it opens.");
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(runAction).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Run: codex" }));
    await userEvent.click(screen.getByRole("button", { name: "Run" }));
    expect(runAction).toHaveBeenCalledWith(action);
    expect(await screen.findByText("Opened in a new terminal window.")).toBeInTheDocument();
    expect(onRan).toHaveBeenCalled();
  });

  it("shows why when the host refuses", async () => {
    actionPlan.mockRejectedValueOnce(new Error("the carryover-mcp program wasn't found next to the app"));
    render(<RunCommand action={{ kind: "mcpAdd", client: "codex" }} />);
    expect(await screen.findByText(/wasn't found/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Run:/ })).not.toBeInTheDocument();
  });
});
