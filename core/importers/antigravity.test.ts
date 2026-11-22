// @vitest-environment node
import { describe, expect, it } from "vitest";
import { antigravityTime, parseAntigravitySummary } from "./antigravity";
import { parseCodexSession } from "./codex";

const line = (o: object) => JSON.stringify(o);

describe("parseAntigravitySummary", () => {
  it("imports title, preview, workspace and date, and says it is a summary", () => {
    const c = parseAntigravitySummary(
      line({
        conversationId: "a-1",
        title: "Build a 3D factory",
        preview: "make an isometric factory illustration",
        lastModified: "2026-02-28 12:34:56.1234567+05:30",
        workspaceUris: '["file:///c%3A/dev/factory"]',
        stepCount: 104,
      }),
    )!;
    expect(c).toMatchObject({
      source: "antigravity",
      externalId: "a-1",
      title: "Build a 3D factory",
      project: "c:/dev/factory",
      createdAt: "2026-02-28T07:04:56.123Z",
    });
    expect(c.messages[0]).toEqual({ role: "user", content: "make an isometric factory illustration" });
    expect(c.messages[1]?.content).toMatch(/Summary only.*104 steps/);
  });

  it("falls back to the preview as title and tolerates an empty workspace", () => {
    const c = parseAntigravitySummary(
      line({ conversationId: "a-2", title: "", preview: "fix css", workspaceUris: "" }),
    )!;
    expect(c.title).toBe("fix css");
    expect(c.project).toBeUndefined();
  });

  it("skips empty or malformed rows", () => {
    expect(parseAntigravitySummary(line({ conversationId: "a-3", title: "", preview: "" }))).toBeNull();
    expect(parseAntigravitySummary("not json")).toBeNull();
  });
});

describe("antigravityTime", () => {
  it.each([
    ["2026-02-28 12:34:56.1234567+05:30", "2026-02-28T07:04:56.123Z"],
    ["2026-02-28 12:34:56+00:00", "2026-02-28T12:34:56.000Z"],
    ["2026-02-28 12:34:56.5+05", "2026-02-28T07:34:56.500Z"],
    ["2026-02-28T12:34:56Z", "2026-02-28T12:34:56.000Z"],
  ])("%s", (raw, iso) => {
    expect(antigravityTime(raw)).toBe(iso);
  });
});

describe("Codex app threads", () => {
  it("uses the title the Codex app stored", () => {
    const jsonl = [
      line({ type: "session_meta", payload: { id: "t1", timestamp: "2026-01-01T00:00:00.000Z" } }),
      line({ type: "thread_title", payload: { title: "Fix login" } }),
      line({
        type: "response_item",
        timestamp: "2026-01-01T00:00:01.000Z",
        payload: { type: "message", role: "user", content: [{ type: "input_text", text: "the login page 500s" }] },
      }),
    ].join("\n");
    expect(parseCodexSession(jsonl, "x")?.title).toBe("Fix login");
  });
});
