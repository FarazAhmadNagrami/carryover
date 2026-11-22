# Carryover

**One memory for all your AIs, kept on your own computer.**

Carryover is a local-first desktop app that:

- brings your **Claude**, **ChatGPT**, **Claude Code**, **Codex** and **Antigravity** history together in one visual memory graph,
- sends **one prompt to several models side by side**,
- uses a **judge model** to compare the answers fairly (anonymized, run twice with the order swapped),
- lets you **select any line of an answer and get it explained**.

It doesn't need paid API keys. Carryover uses the CLIs you already have (`claude`, `codex`, `gemini`), local models through [Ollama](https://ollama.com), and any OpenAI-compatible server on your machine, including your own fine-tuned models. Everything is stored locally in SQLite. The only time data leaves your machine is when you send a prompt to an online app; Carryover names the company it goes to before you send, and on-device models are marked **Local**.

> Status: **Version 1** complete, **Version 2** in progress (topic graph done). See the [roadmap](#roadmap).

## Features (V1)

| | |
|---|---|
| **First-run setup** | A one-time privacy notice, then every AI app on your computer grouped as ready, needs sign-in, not installed, or found but not supported yet, with copy and run buttons for install and sign-in commands (asks first, opens a visible terminal). |
| **Model detection** | Claude (Claude Code CLI), ChatGPT (Codex CLI), Gemini CLI, Ollama models and your own local endpoints. Missing tools are greyed out ("Not set up on your system"). |
| **Side-by-side compare** | Parallel runs, streaming output, per-model stop, timings. |
| **Judge** | Pick any available model as judge, choose what it scores (accuracy, reasoning, code quality, safety… or your own criteria) and add notes. Answers are shown as *Model A / Model B*, judged twice with the order swapped, and a verdict is shown only when both passes agree. |
| **Import** | Choose which apps to import: Claude Code sessions, Codex chats (CLI, IDE and desktop app) and Antigravity summaries are read from disk (incremental); Claude and ChatGPT come from their official data exports (drop the `.zip`). |
| **Date range & auto-sync** | Import only chats active between two dates. Optionally keep imported apps in sync: Carryover watches their chat folders and imports new chats about 20 s after an app goes quiet (costs nothing while idle). |
| **Topic graph** (V2) | Chats grouped by meaning by a model you choose (Ollama locally, or Claude Code / Codex, which receive only titles and the first 200 characters, after you confirm). Saved and labelled per model so you can compare builds, and rebuilt on demand. |
| **Search & timeline** | Full-text search across every imported chat (highlighted matches; the graph filters to results) and a timeline slider to see your history as it was on any day. |
| **One-click forget** | Remove a chat from Carryover everywhere (graph, search, topics) and never re-import it. Source files are left untouched. |
| **Prompt library** | Save prompts and rerun them on any models. Explanations can come from a different model than the one that answered. |
| **Leaderboard** | Your own win/loss record per model, by subject (coding, writing, research…) and criterion, from consistent judge verdicts; Compare suggests the model that usually wins that kind of prompt. |
| **Chat handoff** | Hit a usage limit? A model of your choice writes a handoff summary of any chat; edit it and continue in Compare with another model. |
| **Memory graph** | Auto / session / topic / tool / time / project views, showing only apps you imported. Claude = orange, ChatGPT = green, Claude Code = blue, Codex = violet. Click a node to read the chat. |
| **Explain this line** | Select text in an answer, click **Explain**; the quote and its explanation appear below. |

## Getting started

Prerequisites: Node 24+, pnpm (`corepack enable`), Rust (stable), and on Windows the Visual Studio C++ Build Tools.

```bash
pnpm install
pnpm tauri dev
```

At least one model provider must be signed in:

```bash
claude auth login      # Claude via Claude Code
codex login            # ChatGPT via Codex
gemini                 # Gemini CLI, then 'Login with Google'
ollama pull llama3.2   # fully local
```

## Development

`pnpm dev` opened in a normal browser runs a **preview with sample data** (no desktop host needed), handy for UI work and screenshots.

```bash
pnpm test         # Vitest: core logic + React components
pnpm typecheck
pnpm lint
cd src-tauri && cargo test && cargo clippy --all-targets -- -D warnings
```

The project is split into three layers: a pure TypeScript `core/`, a React UI, and a thin Rust host. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the design and security model, and [docs/adr](docs/adr) for the decisions behind it.

```
core/        pure TS domain logic: providers, judge, importers, graph, explain
src/         React UI (features/*) + lib/api.ts, the only IPC entry point
src-tauri/   Rust host: process runner, detection, SQLite, Claude Code files
docs/        architecture + ADRs
```

## Privacy and terms of service

- Carryover never scrapes or automates claude.ai or chatgpt.com. It uses only official exports, official CLIs and local files.
- CLIs run with tools disabled or a read-only sandbox, inside an empty folder, and don't write session history.
- Nothing is uploaded except the prompts you choose to send to cloud models.

## Roadmap

- **V2: Memory power.** ~~Topic graph~~, ~~search and timeline~~, ~~one-click forget~~, ~~time / project views~~, ~~chat handoff~~ (done), a built-in MCP server so Claude Desktop and ChatGPT can read your memory, chat handoff between models, one-click forget, search and a timeline.
- **V3: Intelligence.** Cross-tool conflict detection, a personal leaderboard from judge verdicts, a weekly memory diff, an on-device privacy filter, a prompt library, encrypted backup.
