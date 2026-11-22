# ADR 0004: App catalog, first-run setup and user-added local models

* Status: accepted (2026-11-22)

## Context
Users have many AI apps installed: Claude Code, Codex (CLI and desktop),
Gemini CLI, the Claude and ChatGPT desktop apps, IDE agents like Antigravity and
Kimi Code, and their own local or fine-tuned models. V1 knew about three
providers and one local history source. It said nothing about the rest, so users
couldn't tell why an app was missing, and V1 gave no guided setup.

## Decision
* **One catalog** (`core/apps/catalog.ts`) lists every known app and what
  Carryover can do with it: answer prompts (provider), import history (local
  files or official export), plus install and sign-in commands.
* **Host detection** (`apps.rs`) only checks for files and PATH entries
  (install folders, Microsoft Store packages, Start Menu shortcuts,
  `/Applications`). It never launches an app.
* **The setup screen** groups apps into *ready*, *needs sign-in*,
  *not installed* and *found but not supported yet*. Installed apps we can't use
  are still shown, with the reason, so their absence elsewhere is explained.
* **Import is opt-in per app.** Local sources with sessions are preselected
  only if nothing has been imported from them yet. The graph shows only sources
  that have data.
* **First run asks for a one-time, versioned consent**: data is local, cloud
  models see what you send, access is official-only, agents are locked down.
  Bumping `CONSENT_VERSION` asks users again.
* **New providers:**
  * Gemini CLI: the prompt goes on stdin with no auto-approve flags, so in
    non-interactive mode it can't write files or run commands, and it runs in
    the empty sandbox folder.
  * OpenAI-compatible local endpoints (LM Studio, llama.cpp, vLLM, fine-tuned
    models). URLs must be loopback, checked in the UI *and* the host, so a
    "Local" badge is always true.
* **New source:** Codex CLI sessions (`~/.codex/sessions/**/rollout-*.jsonl`),
  slimmed before IPC like Claude Code sessions.

## Not supported, on purpose
Antigravity, Kimi Code and Cursor have no headless mode and no chat export.
Driving their windows would be fragile and against our "no UI automation" rule.
They appear as "found, not supported yet" until they offer a CLI or an export.

## Consequences
* Adding an app is one catalog entry plus, if needed, one detection probe.
* Migration v2 rebuilds `conversations` to allow the `codex` source, with
  foreign keys off during the rebuild and a `foreign_key_check` before commit.
  On the dev machine it upgraded a real 26-conversation database without loss.
* The Gemini CLI flags could not be checked end to end on the dev machine
  because it isn't installed there. Errors show up per run in the UI.

## Update (2026-11-22): app stores, Antigravity, Run buttons, layout

* **Codex app threads.** The Codex desktop app and IDE extension keep chats in
  SQLite (`state_N.sqlite` holds the threads, `thread_history_N.sqlite` holds the
  items), not in rollout files. On the dev machine that was 402 threads, of
  which only 44 were the user's own; the other 358 were sub-agent and automatic
  "guardian" review threads, which are skipped. The host opens the databases
  read-only, converts each thread to rollout JSONL (user and agent messages
  only), and the existing TypeScript parser handles it. All 44 real threads
  imported with titles, dates and folders, and nothing leaked.
* **Antigravity** is now an importable source, **summary only**. Its full
  transcripts use an undocumented binary format, so reading them would mean
  reverse-engineering. Its `conversation_summaries.db` gives title, preview,
  workspace and date, and the imported chat says plainly that it's a summary.
  Antigravity still can't answer prompts: it has no CLI. Gemini CLI is the
  supported way to use Gemini in Compare.
* **Fixed:** Gemini CLI was detected from `~/.gemini`, which Antigravity also
  creates. Now it's detected only by the `gemini` command on PATH.
* **Migration v3** drops the CHECK on `conversations.source`, so new apps don't
  need a table rebuild. Rust validates sources against one list.
* **Run buttons** for install and sign-in commands. The UI sends only
  `(app, step)`, and `setup.rs` maps that to a fixed command (7 entries, no shell
  metacharacters). The command opens in a visible terminal window, after a
  confirmation dialog that shows exactly what will run.
* **Graph layout:** ring radii and capacities are derived from the card size,
  keeping every pair of card centres at least the overlap diagonal apart. A
  test checks the real bounding boxes for 1 to 300 cards.
