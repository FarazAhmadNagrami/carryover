# Carryover

**One memory for all your AIs, kept on your own computer.**

Carryover is a local-first desktop app that:

- brings your **Claude**, **ChatGPT**, **Claude Code**, **Codex** and **Antigravity** history together in one visual memory graph,
- sends **one prompt to several models side by side**,
- uses a **judge model** to compare the answers fairly (anonymized, run twice with the order swapped),
- lets you **select any line of an answer and get it explained**.

It doesn't need paid API keys. Carryover uses the CLIs you already have (`claude`, `codex`, `gemini`), local models through [Ollama](https://ollama.com), and any OpenAI-compatible server on your machine, including your own fine-tuned models. Everything is stored locally in SQLite. The only time data leaves your machine is when you send a prompt to an online app; Carryover names the company it goes to before you send, and on-device models are marked **Local**.

> Status: **Versions 1–3 complete**, including the memory-transfer benchmark. See the [roadmap](#roadmap).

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
| **Memory** (V2/V3) | A model you choose extracts short facts about you from **your own messages only** (privacy-filtered, max 1,500 chars per chat). Review what it learned each week, approve or reject, resolve conflicts between apps (older facts fade), and see how much better a model knows you with your memory (transfer test). |
| **Share memory** | Approved memories go into Claude Code's `CLAUDE.md` / Codex's `AGENTS.md` (a marked section, with preview, backup and undo), to the clipboard for Claude and ChatGPT, by dragging a topic onto an app, or live through the built-in **MCP server** (approved facts and chat titles only). |
| **Privacy filter** | Removes emails, phone numbers, keys and tokens, card numbers, public IPs and user names locally before anything is sent or shared. |
| **Encrypted backup** | Everything in one password-locked file (Argon2id + XChaCha20-Poly1305), and restore with a safety copy. |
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

All planned features are built: V1 (compare, judge, import, graph, explain), V2 (topic/time/project graphs, MCP server, drag-to-transfer, chat handoff, forget, search and timeline) and V3 (conflict detection with time decay, leaderboard, weekly memory review, privacy filter, prompt library, encrypted backup, explain with another model), plus the memory-transfer benchmark. Ideas next: embedding-based topics with Ollama, signed release builds, and packaging `carryover-mcp` as a Tauri sidecar.
