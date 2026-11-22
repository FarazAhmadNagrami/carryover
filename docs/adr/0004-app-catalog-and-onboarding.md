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
