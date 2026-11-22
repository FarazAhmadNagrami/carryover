// @vitest-environment node
import { describe, expect, it } from "vitest";
import { redact, totalRedactions } from "./filter";

describe("redact", () => {
  it.each([
    ["email", "mail me at jane.doe+work@example.co.uk please", "mail me at [email] please"],
    ["anthropic key", "key sk-ant-api03-AbCdEf0123456789xyzXYZ_- here", "key [secret] here"],
    ["openai key", "OPENAI=sk-proj-abcdefghijklmnop1234", "OPENAI=[secret]"],
    ["github token", "token ghp_0123456789abcdefghijABCDEFGHIJ", "token [secret]"],
    ["aws key", "AKIAIOSFODNN7EXAMPLE is mine", "[secret] is mine"],
    [
      "jwt",
      "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
      "Bearer [secret]",
    ],
    ["password assignment", 'db password = "hunter2xyz" ok', "db [secret] ok"],
    ["card (valid Luhn)", "card 4111 1111 1111 1111 exp", "card [card] exp"],
    ["phone intl", "call +91 98765 43210 now", "call [phone] now"],
    ["phone US", "office (415) 555-0132 ext", "office [phone] ext"],
    ["public ip", "server at 52.14.200.7", "server at [ip]"],
    ["windows user path", String.raw`see C:\Users\fahma\proj\x.ts`, String.raw`see C:\Users\[user]\proj\x.ts`],
    ["unix user path", "in /home/alice/code", "in /home/[user]/code"],
  ])("removes %s", (_name, input, expected) => {
    expect(redact(input).text).toBe(expected);
  });

  it.each([
    ["version numbers", "upgrade to 1.2.3 and node 24.19.0"],
    ["local ip", "dev server on 127.0.0.1:1420 and 192.168.1.20"],
    ["dates and short numbers", "on 2026-11-22 we had 3 bugs and 12345 rows"],
    ["invalid card", "order 1234 5678 9012 3456"],
    ["ordinary code", "const total = items.reduce((a, b) => a + b, 0);"],
  ])("keeps %s", (_name, input) => {
    expect(redact(input)).toEqual({ text: input, counts: {} });
  });

  it("counts what it removed", () => {
    const r = redact("a@b.io and c@d.io, key sk-ant-0123456789abcdefgh");
    expect(r.counts).toEqual({ secret: 1, email: 2 });
    expect(totalRedactions(r)).toBe(3);
  });

  it("removes whole private key blocks", () => {
    const pem = "-----BEGIN RSA PRIVATE KEY-----\nMIIEow\nabc\n-----END RSA PRIVATE KEY-----";
    expect(redact(`here:\n${pem}\nend`).text).toBe("here:\n[secret]\nend");
  });
});
