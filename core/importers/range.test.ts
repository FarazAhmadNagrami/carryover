// @vitest-environment node
import { describe, expect, it } from "vitest";
import { activeInRange, fileMaySpanRange, validateRange } from "./range";

const conv = (createdAt: string, updatedAt: string) => ({ createdAt, updatedAt });
const range = { since: "2026-10-01T00:00:00.000Z", until: "2026-10-31T23:59:59.999Z" };

describe("activeInRange", () => {
  it.each([
    ["inside", conv("2026-10-05T00:00:00Z", "2026-10-06T00:00:00Z"), true],
    ["started before, continued into range", conv("2026-09-20T00:00:00Z", "2026-10-02T00:00:00Z"), true],
    ["spans the whole range", conv("2026-09-01T00:00:00Z", "2026-11-15T00:00:00Z"), true],
    ["ended before", conv("2026-09-01T00:00:00Z", "2026-09-30T23:00:00Z"), false],
    ["started after", conv("2026-11-01T00:00:00Z", "2026-11-02T00:00:00Z"), false],
  ])("%s", (_n, c, expected) => {
    expect(activeInRange(c, range)).toBe(expected);
  });

  it("treats a missing end as open", () => {
    expect(activeInRange(conv("2027-01-01T00:00:00Z", "2027-01-02T00:00:00Z"), { since: range.since })).toBe(true);
    expect(activeInRange(conv("2020-01-01T00:00:00Z", "2020-01-02T00:00:00Z"), {})).toBe(true);
  });
});

describe("fileMaySpanRange", () => {
  it("skips files untouched since the start date", () => {
    expect(fileMaySpanRange(Date.parse("2026-09-01T00:00:00Z"), range)).toBe(false);
    expect(fileMaySpanRange(Date.parse("2026-10-02T00:00:00Z"), range)).toBe(true);
    expect(fileMaySpanRange(0, range)).toBe(true); // unknown mtime: must read
    expect(fileMaySpanRange(1, {})).toBe(true);
  });
});

describe("validateRange", () => {
  it("rejects reversed or invalid dates", () => {
    expect(validateRange(range)).toBeNull();
    expect(validateRange({ since: range.until, until: range.since })).toMatch(/before/);
    expect(validateRange({ since: "nope" })).toMatch(/not valid/);
  });
});
