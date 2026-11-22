// @vitest-environment node
import { describe, expect, it } from "vitest";
import { buildProviderList } from "../providers/registry";
import { buildAppStatus, groupApps, importableApps } from "./catalog";

// Mirrors the development machine: Claude Code installed but signed out,
// Codex signed in, Antigravity + Kimi installed, no Gemini or Ollama.
const providers = buildProviderList([
  { id: "claude-cli", kind: "claude-cli", status: { state: "signed-out", hint: "Run `claude auth login`" } },
  { id: "codex-cli", kind: "codex-cli", status: { state: "ready" } },
]);
const detected = [
  { id: "claude-code" as const, installed: true, sessions: 26 },
  { id: "codex" as const, installed: true, sessions: 1 },
  { id: "antigravity" as const, installed: true, sessions: 5 },
  { id: "gemini-cli" as const, installed: false },
  { id: "kimi-code" as const, installed: true },
  { id: "claude-app" as const, installed: true },
];
const apps = buildAppStatus(detected, providers, { "claude-code": 26 });
const byId = (id: string) => apps.find((a) => a.id === id)!;

describe("buildAppStatus", () => {
  it("marks installed-but-signed-out CLIs as needing sign-in", () => {
    expect(byId("claude-code")).toMatchObject({ state: "sign-in", sessions: 26, imported: 26 });
  });

  it("marks signed-in CLIs as ready", () => {
    expect(byId("codex")).toMatchObject({ state: "ready", sessions: 1, imported: 0 });
  });

  it("lists installed apps Carryover can't use as unsupported, with a reason", () => {
    expect(byId("kimi-code").state).toBe("unsupported");
    expect(byId("kimi-code").unsupportedReason).toMatch(/no command-line mode/);
    expect(byId("cursor").state).toBe("not-installed");
  });

  it("offers Antigravity history as summary-only, without claiming it answers prompts", () => {
    expect(byId("antigravity")).toMatchObject({ state: "ready", sessions: 5 });
    expect(byId("antigravity").providerId).toBeUndefined();
    expect(byId("antigravity").limitation).toMatch(/Titles and previews only/);
  });

  it("does not treat Antigravity's ~/.gemini folder as Gemini CLI", () => {
    // host reports gemini-cli not installed (it only checks PATH now)
    expect(byId("gemini-cli").state).toBe("not-installed");
    const stale = buildAppStatus([{ id: "gemini-cli", installed: true }], providers, {});
    expect(stale.find((a) => a.id === "gemini-cli")?.state).toBe("not-installed");
  });

  it("treats export-based apps as always ready", () => {
    expect(byId("chatgpt-app").state).toBe("ready");
  });

  it("marks missing CLIs as not installed", () => {
    expect(byId("gemini-cli").state).toBe("not-installed");
    expect(byId("ollama").state).toBe("not-installed");
  });
});

describe("groupApps", () => {
  it("splits apps into setup-screen sections and hides absent unsupported apps", () => {
    const g = groupApps(apps);
    expect(g.ready.map((a) => a.id)).toEqual(["codex", "claude-app", "chatgpt-app", "antigravity"]);
    expect(g.signIn.map((a) => a.id)).toEqual(["claude-code"]);
    expect(g.notInstalled.map((a) => a.id)).toEqual(["gemini-cli", "ollama"]);
    expect(g.unsupported.map((a) => a.id)).toEqual(["kimi-code"]);
  });
});

describe("importableApps", () => {
  it("offers local sources that have session files, plus export sources", () => {
    expect(importableApps(apps).map((a) => a.id)).toEqual([
      "claude-code",
      "codex",
      "claude-app",
      "chatgpt-app",
      "antigravity",
    ]);
  });

  it("hides local sources with no session files", () => {
    const none = buildAppStatus([{ id: "codex", installed: true, sessions: 0 }], providers, {});
    expect(importableApps(none).map((a) => a.id)).not.toContain("codex");
  });
});
