# ADR 0001: Tauri with a thin Rust host and a pure TypeScript core

* Status: accepted (2026-11-22)

## Context
Carryover must run locally, spawn the user's CLIs (`claude`, `codex`), read local
files, store data in SQLite and stay small. The two realistic shells were
**Tauri 2** and **Electron**.

## Decision
Use Tauri 2. Keep the Rust side to I/O only: process running, detection, file
access and SQLite. Put all domain logic (judge, importers, graph) in a
framework-free TypeScript `core/` package.

## Consequences
* About a 10 MB installer and low memory use, compared with roughly 150 MB for Electron.
* Contributors need Rust plus the MSVC build tools on Windows.
* Logic is written once, in one language, and unit-tested without a webview.
* The V2 MCP server can reuse `core/` and read the same SQLite file.
* The IPC surface is small and auditable (`commands.rs`), and no generic shell
  or file-system plugin is exposed to the webview.
