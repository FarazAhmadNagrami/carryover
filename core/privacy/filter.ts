/**
 * Local privacy filter: removes personal data and secrets from text before it
 * is sent to an online model or written into another app's memory.
 *
 * Rule-based and deterministic (no model needed), so it always runs. It errs
 * on the side of redacting: a false positive costs a word, a miss leaks data.
 */
export type RedactionKind = "email" | "phone" | "secret" | "card" | "ip" | "path-user";

interface Rule {
  kind: RedactionKind;
  re: RegExp;
  /** Extra check on a match (e.g. Luhn for card numbers). */
  accept?: (match: string) => boolean;
}

const RULES: Rule[] = [
  // Secrets first so a token containing digits isn't half-matched as a phone number.
  {
    kind: "secret",
    re: /\b(?:sk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|glpat-[A-Za-z0-9_-]{20,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})(?![A-Za-z0-9_-])/g,
  },
  { kind: "secret", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g },
  {
    kind: "secret",
    re: /\b(?:password|passwd|pwd|secret|token|api[_-]?key)\s*[:=]\s*["']?[^\s"']{6,}["']?/gi,
  },
  { kind: "email", re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g },
  { kind: "card", re: /\b\d(?:[ -]?\d){12,18}\b/g, accept: (m) => luhn(m.replace(/\D/g, "")) },
  {
    kind: "ip",
    re: /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g,
    accept: (m) => !isLocalIp(m),
  },
  // International or local numbers with 10+ digits, allowing spaces, dashes, dots and brackets.
  {
    kind: "phone",
    re: /(?<![\w.])(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)[\s.-]?)?\d{2,5}(?:[\s.-]?\d{2,5}){2,4}(?![\w.])/g,
    accept: (m) => {
      const digits = m.replace(/\D/g, "");
      return digits.length >= 10 && digits.length <= 15 && !/^(19|20)\d{2}[01]\d[0-3]\d/.test(digits);
    },
  },
  // C:\Users\<name>\... and /home/<name>/... reveal the account name.
  { kind: "path-user", re: /((?<![\w])[A-Za-z]:\\Users\\|(?<![\w/])\/(?:home|Users)\/)[^\\/\s"']+/g },
];

const LABEL: Record<RedactionKind, string> = {
  email: "[email]",
  phone: "[phone]",
  secret: "[secret]",
  card: "[card]",
  ip: "[ip]",
  "path-user": "",
};

function luhn(digits: string): boolean {
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

function isLocalIp(ip: string): boolean {
  return /^(127\.|10\.|192\.168\.|0\.0\.0\.0)/.test(ip) || /^172\.(1[6-9]|2\d|3[01])\./.test(ip);
}

export interface FilterResult {
  text: string;
  counts: Partial<Record<RedactionKind, number>>;
}

export function redact(text: string): FilterResult {
  const counts: FilterResult["counts"] = {};
  let out = text;
  for (const rule of RULES) {
    out = out.replace(rule.re, (match: string, prefix?: string) => {
      if (rule.accept && !rule.accept(match)) return match;
      counts[rule.kind] = (counts[rule.kind] ?? 0) + 1;
      // keep the "C:\Users\" part, drop the name
      if (rule.kind === "path-user" && typeof prefix === "string") return `${prefix}[user]`;
      return LABEL[rule.kind];
    });
  }
  return { text: out, counts };
}

export const totalRedactions = (r: FilterResult) => Object.values(r.counts).reduce((a, b) => a + (b ?? 0), 0);
