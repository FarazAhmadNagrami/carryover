import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildProviderList } from "@core/providers/registry";
import { ConsentScreen, CONSENT_VERSION, hasValidConsent } from "./ConsentScreen";
import { SetupPage } from "./SetupPage";

const importLocalSessions = vi.fn(async () => ({
  scanned: 26,
  empty: 0,
  failed: [],
  stats: { inserted: 26, updated: 0, unchanged: 0 },
}));
vi.mock("../import/importService", () => ({
  importLocalSessions: (...args: unknown[]) => importLocalSessions(...(args as [])),
  importExportFiles: vi.fn(),
}));

const saveEndpoints = vi.fn(async () => {});
const setSetting = vi.fn(async () => {});
const runSetupStep = vi.fn(async () => "claude auth login");
vi.mock("@/lib/api", () => ({
  api: {
    // Mirrors the dev machine: Claude Code (signed out) with 26 sessions, Codex with 1,
    // Antigravity and Kimi Code installed.
    detectApps: async () => [
      { id: "claude-code", installed: true, sessions: 26 },
      { id: "codex", installed: true, sessions: 1 },
      { id: "antigravity", installed: true },
      { id: "kimi-code", installed: true },
      { id: "claude-app", installed: true },
    ],
    listConversations: async () => [],
    listEndpoints: async () => [],
    saveEndpoints: (...a: unknown[]) => saveEndpoints(...(a as [])),
    setSetting: (...a: unknown[]) => setSetting(...(a as [])),
    runSetupStep: (...a: unknown[]) => runSetupStep(...(a as [])),
  },
}));

const providers = buildProviderList([
  {
    id: "claude-cli",
    kind: "claude-cli",
    status: { state: "signed-out", hint: "Run `claude auth login`" },
  },
  {
    id: "codex-cli",
    kind: "codex-cli",
    version: "codex-cli 0.147.0",
    status: { state: "ready" },
  },
]);

function renderSetup() {
  const onImported = vi.fn();
  render(
    <SetupPage
      providers={providers}
      refreshProviders={async () => {}}
      dataVersion={0}
      onImported={onImported}
      autoSync={false}
      onAutoSyncChange={async () => {}}
    />,
  );
  return { onImported };
}

beforeEach(() => {
  importLocalSessions.mockClear();
  saveEndpoints.mockClear();
});

describe("SetupPage", () => {
  it("groups apps by what the user can do with them", async () => {
    renderSetup();
    const signIn = await screen.findByRole("region", {
      name: "Installed, needs sign-in",
    });
    expect(within(signIn).getByText("Claude Code")).toBeInTheDocument();
    expect(within(signIn).getByText("claude auth login")).toBeInTheDocument();

    const ready = screen.getByRole("region", { name: "Ready to use" });
    expect(within(ready).getByText("Codex CLI")).toBeInTheDocument();

    const missing = screen.getByRole("region", { name: "Not installed" });
    expect(within(missing).getByText("Gemini CLI")).toBeInTheDocument();
    expect(within(missing).getByText("npm install -g @google/gemini-cli")).toBeInTheDocument();
  });

  it("lists installed apps it can't use, with the reason", async () => {
    renderSetup();
    const unsupported = await screen.findByRole("region", {
      name: /not supported yet/,
    });
    expect(within(unsupported).getByText("Kimi Code")).toBeInTheDocument();
    expect(within(unsupported).queryByText("Antigravity")).not.toBeInTheDocument();
    // Antigravity is usable for history (summary only) and says so
    const ready = screen.getByRole("region", { name: "Ready to use" });
    expect(within(ready).getByText("Antigravity")).toBeInTheDocument();
    expect(within(ready).getByText(/Titles and previews only/)).toBeInTheDocument();
    expect(within(unsupported).queryByText("Cursor")).not.toBeInTheDocument(); // not installed -> hidden
  });

  it("imports the apps the user picks", async () => {
    const { onImported } = renderSetup();
    const picker = await screen.findByRole("region", {
      name: "Import history",
    });
    // both local sources are preselected; untick Codex
    await userEvent.click(within(picker).getByRole("checkbox", { name: /Codex CLI/ }));
    await userEvent.click(within(picker).getByRole("button", { name: "Import selected" }));

    expect(importLocalSessions).toHaveBeenCalledTimes(1);
    expect(importLocalSessions).toHaveBeenCalledWith(expect.anything(), "claude-code", { range: {} });
    expect(await within(picker).findByText(/Claude Code: 26 new/)).toBeInTheDocument();
    expect(onImported).toHaveBeenCalled();
  });

  it("passes the chosen date range to the import", async () => {
    renderSetup();
    const picker = await screen.findByRole("region", { name: "Import history" });
    await userEvent.type(within(picker).getByLabelText("From date"), "2026-10-01");
    await userEvent.click(within(picker).getByRole("button", { name: "Import selected" }));
    expect(importLocalSessions).toHaveBeenCalledWith(expect.anything(), "claude-code", {
      range: { since: new Date("2026-10-01T00:00:00").toISOString(), until: undefined },
    });
  });

  it("toggles auto-sync", async () => {
    const onAutoSyncChange = vi.fn(async () => {});
    render(
      <SetupPage
        providers={providers}
        refreshProviders={async () => {}}
        dataVersion={0}
        onImported={() => {}}
        autoSync={false}
        onAutoSyncChange={onAutoSyncChange}
      />,
    );
    await userEvent.click(await screen.findByRole("checkbox", { name: /Keep imported apps in sync/ }));
    expect(onAutoSyncChange).toHaveBeenCalledWith(true);
  });

  it("asks before running a setup command, and runs nothing on cancel", async () => {
    runSetupStep.mockClear();
    renderSetup();
    const signIn = await screen.findByRole("region", { name: "Installed, needs sign-in" });
    await userEvent.click(within(signIn).getByRole("button", { name: "Run: claude auth login" }));

    const dialog = screen.getByRole("dialog", { name: "Run this command?" });
    expect(within(dialog).getByText("claude auth login")).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(runSetupStep).not.toHaveBeenCalled();

    await userEvent.click(within(signIn).getByRole("button", { name: "Run: claude auth login" }));
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: /Run/ }));
    // only ids cross to the host; the host picks the command from its allow-list
    expect(runSetupStep).toHaveBeenCalledWith("claude-code", "signIn");
    expect(await within(signIn).findByText(/new terminal window/)).toBeInTheDocument();
  });

  it("has no run button for apps without a runnable step", async () => {
    renderSetup();
    const missing = await screen.findByRole("region", { name: "Not installed" });
    // Ollama's installer is a download, so only its model pull is runnable
    expect(within(missing).queryByRole("button", { name: /Run: .*ollama.com/ })).not.toBeInTheDocument();
    expect(within(missing).getByRole("button", { name: "Run: ollama pull llama3.2" })).toBeInTheDocument();
  });

  it("only accepts local endpoints", async () => {
    renderSetup();
    const card = await screen.findByRole("region", { name: "Local models" });
    const name = within(card).getByLabelText("Endpoint name");
    const url = within(card).getByLabelText("Endpoint URL");
    const model = within(card).getByLabelText("Endpoint model");

    await userEvent.type(name, "Remote");
    await userEvent.clear(url);
    await userEvent.type(url, "https://api.example.com/v1");
    await userEvent.type(model, "m");
    await userEvent.click(within(card).getByRole("button", { name: /Add/ }));
    expect(screen.getByText(/Only servers on this computer/)).toBeInTheDocument();
    expect(saveEndpoints).not.toHaveBeenCalled();

    await userEvent.clear(url);
    await userEvent.type(url, "http://127.0.0.1:1234/v1");
    await userEvent.click(within(card).getByRole("button", { name: /Add/ }));
    expect(saveEndpoints).toHaveBeenCalledWith([
      {
        id: "endpoint:remote",
        name: "Remote",
        baseUrl: "http://127.0.0.1:1234/v1",
        model: "m",
      },
    ]);
  });
});

describe("ConsentScreen", () => {
  it("requires the checkbox and stores the accepted version", async () => {
    const onAccepted = vi.fn();
    render(<ConsentScreen onAccepted={onAccepted} />);
    const button = screen.getByRole("button", { name: "Continue to setup" });
    expect(button).toBeDisabled();
    await userEvent.click(screen.getByRole("checkbox"));
    await userEvent.click(button);
    expect(setSetting).toHaveBeenCalledWith("consent", expect.objectContaining({ version: CONSENT_VERSION }));
    expect(onAccepted).toHaveBeenCalled();
  });

  it("asks again when the notice version changes", () => {
    expect(hasValidConsent(null)).toBe(false);
    expect(hasValidConsent({ version: CONSENT_VERSION - 1, acceptedAt: "" })).toBe(false);
    expect(hasValidConsent({ version: CONSENT_VERSION, acceptedAt: "" })).toBe(true);
  });
});
