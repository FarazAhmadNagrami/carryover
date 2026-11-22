// @vitest-environment node
import { describe, expect, it } from "vitest";
import { endpointId, validateEndpoint } from "./endpoint";

const ok = { name: "LM Studio", baseUrl: "http://127.0.0.1:1234/v1", model: "my-finetune-7b" };

describe("validateEndpoint", () => {
  it("accepts loopback servers", () => {
    expect(validateEndpoint(ok)).toBeNull();
    expect(validateEndpoint({ ...ok, baseUrl: "http://localhost:8080/v1" })).toBeNull();
    expect(validateEndpoint({ ...ok, baseUrl: "http://[::1]:11434/v1" })).toBeNull();
  });

  it.each([
    ["remote host", { baseUrl: "https://api.openai.com/v1" }, /on this computer/],
    ["LAN host", { baseUrl: "http://192.168.1.20:1234/v1" }, /on this computer/],
    ["lookalike host", { baseUrl: "http://localhost.evil.com/v1" }, /on this computer/],
    ["bad scheme", { baseUrl: "file:///etc/passwd" }, /http/],
    ["not a url", { baseUrl: "localhost:1234" }, /full URL|http/],
    ["credentials", { baseUrl: "http://u:p@127.0.0.1:1/v1" }, /credentials/],
    ["empty name", { name: " " }, /name/],
    ["bad model", { model: "x y" }, /model/],
  ])("rejects %s", (_n, patch, msg) => {
    expect(validateEndpoint({ ...ok, ...patch })).toMatch(msg);
  });
});

describe("endpointId", () => {
  it("slugifies the name", () => {
    expect(endpointId("LM Studio")).toBe("endpoint:lm-studio");
    expect(endpointId("  My Fine-Tune #2 ")).toBe("endpoint:my-fine-tune-2");
    expect(endpointId("!!!")).toBe("endpoint:local");
  });
});
