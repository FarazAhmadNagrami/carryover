// @vitest-environment node
import { describe, expect, it } from "vitest";
import { buildProviderList, isAvailable, isValidModelName, NOT_SET_UP, unavailableReason } from "./registry";

describe("buildProviderList", () => {
  it("lists every catalog provider as missing when nothing is detected", () => {
    const list = buildProviderList([]);
    expect(list.map((p) => p.id)).toEqual(["claude-cli", "codex-cli", "gemini-cli", "ollama"]);
    expect(list.every((p) => !isAvailable(p))).toBe(true);
    expect(unavailableReason(list[0]!)).toBe(NOT_SET_UP);
  });

  it("labels locality so the UI can warn about cloud providers", () => {
    const list = buildProviderList([]);
    expect(list.find((p) => p.id === "claude-cli")?.locality).toBe("cloud");
    expect(list.find((p) => p.id === "ollama")?.locality).toBe("local");
  });

  it("replaces the ollama placeholder with one entry per installed model", () => {
    const list = buildProviderList([
      { id: "ollama:llama3.2", kind: "ollama", model: "llama3.2", status: { state: "ready" } },
      { id: "ollama:qwen3", kind: "ollama", model: "qwen3", status: { state: "ready" } },
    ]);
    expect(list.map((p) => p.id)).toEqual(["claude-cli", "codex-cli", "gemini-cli", "ollama:llama3.2", "ollama:qwen3"]);
    expect(list[3]?.label).toBe("llama3.2 (Ollama)");
  });

  it("shows user-configured local endpoints by name, as local", () => {
    const list = buildProviderList([
      {
        id: "endpoint:lmstudio",
        kind: "openai-compat",
        name: "LM Studio",
        model: "my-finetune",
        status: { state: "ready" },
      },
    ]);
    const ep = list.find((p) => p.id === "endpoint:lmstudio");
    expect(ep).toMatchObject({ label: "LM Studio", locality: "local" });
  });

  it("surfaces sign-in hints for installed but signed-out CLIs", () => {
    const [claude] = buildProviderList([
      { id: "claude-cli", kind: "claude-cli", status: { state: "signed-out", hint: "Run `claude auth login`" } },
    ]);
    expect(isAvailable(claude!)).toBe(false);
    expect(unavailableReason(claude!)).toBe("Run `claude auth login`");
  });
});

describe("isValidModelName", () => {
  it.each(["sonnet", "gpt-5.5", "llama3.2:8b", "hf.co/org/model"])("accepts %s", (m) => {
    expect(isValidModelName(m)).toBe(true);
  });
  it.each(["", "a b", "x&calc", "-rf", "x;y", "$(whoami)", "a".repeat(81)])("rejects %j", (m) => {
    expect(isValidModelName(m)).toBe(false);
  });
});
