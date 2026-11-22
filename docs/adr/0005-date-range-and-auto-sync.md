# ADR 0005: Date-range imports and opt-in auto-sync

* Status: accepted (2026-11-22)

## Context
Users want to import only a period of their history, and want new chats to
show up without pressing Import. The question was whether watching and
re-reading would be expensive.

## Measured cost (dev machine, release build)
| Source | Items | Check for changes | Re-read everything | Slowest single item |
|---|---|---|---|---|
| Claude Code | 26 sessions (432 MB, largest 115 MB) | 13 ms | 3.0 s | 0.78 s |
| Codex | 44 threads (SQLite) | 101 ms | 2.5 s | 0.32 s |
| Antigravity | 5 summaries | 28 ms | 0.03 s | 0.01 s |

Imports are already incremental (unchanged files and threads are skipped), so a
sync re-reads only what changed: typically one item, at most about 1 s.

## Decision
* **Date range** ("only chats active from … to …"). A chat counts if it was
  active inside the range: it started before the end and was last updated
  after the start. Files whose modification time is before the start are skipped
  without reading them. Antigravity is the exception, because its "mtime" is a
  change marker rather than a time. Out-of-range chats are **not** marked as
  imported, so widening the range later brings them in. Exports are filtered
  the same way.
* **Auto-sync**, off by default and persisted in `settings.autoSync`.
  * OS file notifications (`notify` crate), no polling. Only chat stores are
    watched: `~/.claude/projects`, `~/.codex/sessions`,
    `~/.codex/{state_*,thread_history_*}.sqlite*` and Antigravity's summary DB.
    Codex's constantly changing `logs_*.sqlite` is ignored.
  * Per-source debounce: one event 20 s after the app goes quiet, so a chat
    that is still streaming doesn't trigger a sync per token.
  * The UI then runs the normal incremental import, only for apps the user has
    already imported from at least once.
* Claude and ChatGPT web chats can't be auto-synced: they live on the vendors'
  servers and the only permitted access is the manual export.

## Consequences
* Idle cost is zero. Each sync costs milliseconds to check, plus reading the
  changed item.
* Carryover's own model runs don't trigger syncs: `claude -p` runs with
  `--no-session-persistence` and `codex exec` with `--ephemeral`.
* Covered by unit tests (classification, debounce) and a real file-system test
  (a burst of writes gives exactly one event; noise is ignored).
