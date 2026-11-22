// @vitest-environment node
import { describe, expect, it } from "vitest";
import { snippetParts, startedBy, timelineBounds } from "./timeline";

const c = (createdAt: string, updatedAt = createdAt) => ({ createdAt, updatedAt });

describe("timelineBounds", () => {
  it("spans from the first start to the last update, by day", () => {
    expect(timelineBounds([c("2026-03-05T15:00:00Z", "2026-03-20T10:00:00Z"), c("2026-02-01T08:00:00Z")])).toEqual([
      Date.parse("2026-02-01T00:00:00Z"),
      Date.parse("2026-03-20T00:00:00Z"),
    ]);
  });
  it("is null without usable dates", () => {
    expect(timelineBounds([])).toBeNull();
    expect(timelineBounds([c("1970-01-01T00:00:00.000Z")])).toBeNull();
  });
});

describe("startedBy", () => {
  it("includes chats that started on or before the cutoff day", () => {
    const list = [c("2026-03-01T23:59:00Z"), c("2026-03-02T00:00:01Z")];
    expect(startedBy(list, Date.parse("2026-03-01T00:00:00Z"))).toEqual([list[0]]);
  });
});

describe("snippetParts", () => {
  it("marks the matched words", () => {
    expect(snippetParts("use a [token] bucket per [user]")).toEqual([
      { text: "use a ", hit: false },
      { text: "token", hit: true },
      { text: " bucket per ", hit: false },
      { text: "user", hit: true },
    ]);
    expect(snippetParts("")).toEqual([]);
  });
});
