import type { Conversation } from "../types";
import { isRecord, str, titleFrom, toIso, UNKNOWN_DATE } from "./util";

/**
 * Parse one Antigravity conversation summary (one JSON line from the host).
 *
 * Antigravity stores full transcripts in an undocumented binary format, so we
 * import only what its summary table offers: title, a short preview of the
 * first request, the workspace folder and the last-modified time.
 */
export function parseAntigravitySummary(line: string): Conversation | null {
  let rec: unknown;
  try {
    rec = JSON.parse(line.trim());
  } catch {
    return null;
  }
  if (!isRecord(rec)) return null;
  const id = str(rec.conversationId);
  const title = str(rec.title)?.trim();
  const preview = str(rec.preview)?.trim();
  if (!id || (!title && !preview)) return null;

  const when = antigravityTime(str(rec.lastModified)) ?? UNKNOWN_DATE;
  const steps = typeof rec.stepCount === "number" ? rec.stepCount : undefined;
  return {
    source: "antigravity",
    externalId: id,
    title: titleFrom(title || preview),
    project: firstWorkspace(str(rec.workspaceUris)),
    model: "Antigravity",
    createdAt: when,
    updatedAt: when,
    messages: [
      { role: "user", content: preview || title! },
      {
        role: "assistant",
        content: `Summary only: Antigravity keeps the full conversation${steps ? ` (${steps} steps)` : ""} in a private format Carryover can't read.`,
      },
    ],
  };
}

/** "2026-02-28 12:34:56.1234567+05:30" -> ISO. Fractions beyond ms are dropped. */
export function antigravityTime(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const m = raw.trim().match(/^(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d:\d\d)(?:\.(\d+))?\s*(Z|[+-]\d\d(?::?\d\d)?)?$/);
  if (!m) return toIso(raw);
  const [, date, time, frac = "", zone = "Z"] = m;
  const ms = (frac + "000").slice(0, 3);
  const tz =
    zone === "Z"
      ? "Z"
      : zone.length === 3
        ? `${zone}:00`
        : zone.includes(":")
          ? zone
          : `${zone.slice(0, 3)}:${zone.slice(3)}`;
  return toIso(`${date}T${time}.${ms}${tz}`);
}

/** '["file:///c%3A/dev/factory"]' -> "c:/dev/factory" */
function firstWorkspace(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    const list: unknown = JSON.parse(raw);
    const first = Array.isArray(list) ? list.find((x): x is string => typeof x === "string") : undefined;
    if (!first) return undefined;
    const path = decodeURIComponent(first.replace(/^file:\/\/\/?/, ""));
    return path || undefined;
  } catch {
    return undefined;
  }
}
