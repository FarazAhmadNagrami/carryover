# ADR 0002: Use installed CLIs as model providers, locked down

* Status: accepted (2026-11-22)

## Context
The project must not require paid API keys, and must respect each product's
terms: no scraping or browser automation of claude.ai or chatgpt.com. Users on
Claude and ChatGPT plans can use the official `claude` (Claude Code) and
`codex` (Codex) CLIs non-interactively.

## Decision
* Claude: `claude -p --tools "" --strict-mcp-config --no-session-persistence --output-format text`
* ChatGPT: `codex exec --ignore-user-config --sandbox read-only --skip-git-repo-check --ephemeral --color never -C <sandbox> -`
* Ollama: HTTP on `127.0.0.1:11434` for local models.
* The prompt always goes through stdin. CLIs run in an empty app-owned directory.

## Why these flags
* These are agents, so they must not get tools or write access. A model answering
  a comparison prompt should not be able to read the user's projects.
* No session persistence: otherwise every comparison would appear as a new
  Claude Code session in the user's own history, and in Carryover's import.
* `--ignore-user-config` for Codex: a user's `config.toml` can set MCP servers,
  hooks, or a default model their plan does not support. We found exactly this
  on the development machine (`model_not_found`). Auth still comes from
  `CODEX_HOME`, so sign-in keeps working.

## Consequences
* Detection reports three states per CLI (ready, missing, signed out) using
  `claude auth status` and `codex login status`.
* Model selection per CLI (`--model` / `-m`) is supported by the host but not
  exposed in the V1 UI; each CLI uses its default model.
* Streaming granularity depends on the CLI: Claude's text mode prints the reply
  at the end, while Ollama streams tokens.
