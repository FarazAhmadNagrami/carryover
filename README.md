# Carryover

**One memory for all your AIs, kept on your own computer.**

Carryover is a local-first desktop app that:

- brings your **Claude**, **ChatGPT**, **Claude Code**, **Codex** and **Antigravity** history together in one visual memory graph,
- sends **one prompt to several models side by side**,
- uses a **judge model** to compare the answers fairly (anonymized, run twice with the order swapped),
- lets you **select any line of an answer and get it explained**.

It doesn't need paid API keys. Carryover uses the CLIs you already have (`claude`, `codex`, `gemini`), local models through [Ollama](https://ollama.com), and any OpenAI-compatible server on your machine, including your own fine-tuned models. Everything is stored locally in SQLite. The only time data leaves your machine is when you send a prompt to an online app; Carryover names the company it goes to before you send, and on-device models are marked **Local**.

> Status: **Version 1** (core). See the [roadmap](#roadmap).

## Features (V1)

| | |
|---|---|
| **First-run setup** | A one-time privacy notice, then every AI app on your computer grouped as ready, needs sign-in, not installed, or found but not supported yet, with copy and run buttons for install and sign-in commands (asks first, opens a visible terminal). |
| **Model detection** | Claude (Claude Code CLI), ChatGPT (Codex CLI), Gemini CLI, Ollama models and your own local endpoints. Missing tools are greyed out ("Not set up on your system"). |
| **Side-by-side compare** | Parallel runs, streaming output, per-model stop, timings. |
| **Judge** | Pick any available model as judge, choose what it scores (accuracy, reasoning, code quality, safety… or your own criteria) and add notes. Answers are shown as *Model A / Model B*, judged twice with the order swapped, and a verdict is shown only when both passes agree. |
| **Import** | Choose which apps to import: Claude Code sessions, Codex chats (CLI, IDE and desktop app) and Antigravity summaries are read from disk (incremental); Claude and ChatGPT come from their official data exports (drop the `.zip`). |
| **Date range & auto-sync** | Import only chats active between two dates. Optionally keep imported apps in sync: Carryover watches their chat folders and imports new chats about 20 s after an app goes quiet (costs nothing while idle). |
| **Memory graph** | Session view (with project trails) and tool view, showing only apps you imported. Claude = orange, ChatGPT = green, Claude Code = blue, Codex = violet. Click a node to read the chat. |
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

- **V2: Memory power.** Topic / time / project graph views, local embeddings, a built-in MCP server so Claude Desktop and ChatGPT can read your memory, chat handoff between models, one-click forget, search and a timeline.
- **V3: Intelligence.** Cross-tool conflict detection, a personal leaderboard from judge verdicts, a weekly memory diff, an on-device privacy filter, a prompt library, encrypted backup.
