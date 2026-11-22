# Carryover architecture

Carryover is a local-first desktop app. It imports a user's Claude, Claude Code
and ChatGPT history into one memory graph, sends one prompt to several models
side by side, and lets a judge model compare the answers.

## Layers

```
┌──────────────────────── UI: React + TypeScript (src/) ────────────────────────┐
│ features/compare · judge · explain · import · graph · providers               │
│ lib/api.ts  ← the only module that calls the host                              │
└───────────────────────────────┬────────────────────────────────────────────────┘
                                │ Tauri IPC (typed commands + streaming Channel)
┌───────────────────────────────▼────────────────────────────────────────────────┐
│ core/ (pure TypeScript, no I/O)                                                │
│ apps/  providers/  judge/  importers/  graph/  explain/  types.ts               │
└────────────────────────────────────────────────────────────────────────────────┘
┌──────────────────────── Host: Rust (src-tauri/src/) ──────────────────────────┐
│ commands.rs  – the IPC surface, input validation                              │
│ providers.rs – detection + fixed CLI invocations (claude, codex, gemini)       │
│ apps.rs      – which AI apps are installed (files/PATH only, never launched)   │
│ openai_compat.rs – user-added local servers (loopback only, SSE streaming)     │
│ runner.rs    – spawn, stream stdout, timeout, cancel                          │
│ ollama.rs    – local generation over HTTP (127.0.0.1)                          │
│ sessions.rs  – local agent session folders (path-checked, slimmed)             │
│ stores.rs    – read-only SQLite stores: Codex app threads, Antigravity summaries│
│ setup.rs     – allow-listed install/sign-in commands, opened in a terminal     │
│ db.rs        – SQLite + migrations                                             │
└────────────────────────────────────────────────────────────────────────────────┘
          %APPDATA%\dev.carryover.app\carryover.db (one local file)
```

**Rule of thumb:** Rust does I/O, TypeScript does logic. `core/` never imports
Tauri, React or Node, so all domain behaviour is unit-tested in milliseconds,
and a future MCP server (V2) can reuse it.

## Key flows

### Compare
1. `useProviders` calls `detect_providers`. The host checks `claude` / `codex` on
   `PATH`, asks each CLI whether it is signed in, and lists Ollama models.
   `core/providers/registry.ts` merges that with the static catalog, so missing
   tools are greyed out ("Not set up on your system") instead of hidden.
2. `useCompare` calls `run_prompt` once per selected provider in parallel.
   Output streams back through a Tauri `Channel`; the reducer in
   `compareState.ts` ignores late events from cancelled or superseded runs.
3. The finished comparison is saved (`save_comparison`) so verdicts and
   explanations can reference response ids.

### Judge
`core/judge/runJudge.ts`:
1. Build an anonymized prompt (Model A / Model B). Each text block is fenced with
   a delimiter that is guaranteed not to occur in the answers (`pickFence`),
   so an answer cannot "close" its block and instruct the judge.
2. Run it twice in parallel, the second time with A and B swapped.
3. Parse strict JSON with zod; retry once with a "JSON only" reminder.
4. `combinePasses` maps slots back to response ids. A winner (overall and per
   category) is declared only when both orderings agree; otherwise the result is
   "inconsistent". Scores are averaged across both passes.

### First run and setup
A versioned consent screen is shown once (stored in `settings`). The setup
screen combines `detect_apps` (what's installed), `detect_providers` (what can
answer prompts) and conversation counts, via `core/apps/catalog.ts`, into four
groups: ready, needs sign-in, not installed, and found but unsupported. See ADR 0004.

### Import
* **Claude Code:** the host lists `~/.claude/projects/*/*.jsonl` with mtimes and
  only returns files that changed since the last import. TypeScript parses them
  (`importers/claudeCode.ts`), keeping user prompts and assistant text and
  dropping tool calls, thinking, sidechains and harness messages.
* **Exports:** files are dropped onto the webview (HTML5 drag-and-drop, so no
  native file-system permission is needed). `.zip` files are opened in memory
  with fflate; only `conversations*.json` entries are read.
* Upserts are keyed on `(source, external_id)`; unchanged conversations are skipped.

### Explain this line
Selecting text in a finished answer shows an **Explain** button. The quote, the
full answer and the original question go to the model that wrote the answer; the
explanation is shown under the quote and saved.

## Security model
* The UI can only refer to providers by id (`claude-cli`, `codex-cli`,
  `ollama:<model>`). Programs and arguments are fixed in `providers.rs`; prompts
  go through stdin. No shell is involved, and model names are validated against
  `[A-Za-z0-9._:/-]`.
* `claude -p` runs with `--tools ""`, `--strict-mcp-config` and
  `--no-session-persistence`. `codex exec` runs with `--sandbox read-only`,
  `--ephemeral` and `--ignore-user-config`. Both run in an empty sandbox
  directory, so a prompt can never make an agent read or edit the user's files,
  and Carryover's own calls never show up as new Claude Code sessions.
* `read_claude_code_session` canonicalizes paths and refuses anything outside
  the sessions folder.
* The Tauri capability grants only `core:default`; there is no shell, fs or
  http plugin. The CSP allows only same-origin resources and IPC.

## Data model (SQLite, migration v2)
`conversations` (unique `source, external_id`; sources claude, chatgpt, claude-code, codex) → `messages`;
`settings` (whitelisted keys: consent, endpoints);
`import_files` (path → mtime);
`comparisons` → `responses` → `explanations`; `comparisons` → `verdicts`.
Migrations are append-only and tracked with `PRAGMA user_version`. A database
created by a newer app version is refused rather than silently downgraded.

## Testing
| Layer | Tool | What |
|---|---|---|
| core | Vitest (node) | parsers on synthetic fixtures, judge maths, graph layout |
| UI | Vitest + Testing Library (jsdom) | greyed-out providers, explain flow, judge verdicts, import service |
| host | `cargo test` | runner (streaming, timeout, cancel, errors), DB migrations/upserts, path checks, fake Ollama server |
