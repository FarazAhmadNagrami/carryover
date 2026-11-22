# ADR 0007: Memory layer, MCP server, transfer, privacy filter and backup

* Status: accepted (2026-11-22)

## Context
V2 and V3 features (syncing memory into other tools, conflict detection, the
weekly "what the AI learned" review, the privacy filter, the transfer
benchmark) all need the same thing: short, durable facts about the user that
can be reviewed and shared, instead of raw chats.

## Decisions

### Facts, extracted by a model the user picks
* Per chat the model sees the title and **only the user's own messages**
  (never the assistants' replies), cut to 1,500 characters in SQL, then run
  through the local privacy filter. Chats are referred to by short keys. Online
  models show exactly this plus the request count, and ask once per model
  (`settings.memoryConsent`).
* Ten chats per request. The prompt lists already-known facts to avoid
  repeats, and rewordings are merged (token Jaccard >= 0.75) with their sources.
* Facts start **pending**. Nothing is shared until the user approves it in the
  weekly review (pending facts grouped by the Monday of the week they were
  learned). Facts can be edited, rejected or deleted.
* Forgetting a chat also deletes facts that only that chat supported.
* Chats already read at their current version are skipped
  (`memory_processed`), so updating memory costs only the new chats.

### Conflicts and time decay
* weight = confidence × 0.5^(age / 180 days). A model is given only the short
  fact texts and asked for contradicting pairs. The UI suggests keeping the
  heavier one; keeping one rejects the other.

### Privacy filter (local, rule-based)
* Removes emails, phone numbers, API keys and tokens (Anthropic, OpenAI,
  GitHub, AWS, Google, GitLab, Slack, JWT, PEM blocks, `password=` style
  assignments), Luhn-valid card numbers, public IPs and user names in paths.
  It runs on everything before it goes to a model, and again on facts a model
  returns and on anything transferred. A fact that still carries a secret
  placeholder is dropped. Deterministic, so it can't be skipped or
  hallucinated.

### Sharing
* **Memory files:** a section between `<!-- carryover:begin … -->` and
  `<!-- carryover:end -->` in `~/.claude/CLAUDE.md` (Claude Code) and
  `~/.codex/AGENTS.md` (Codex). Only that section is ever changed. A backup
  of the previous file is written before every change, the section can be
  removed, and the host refuses text containing the markers. A preview is
  shown before writing.
* **Clipboard** for Claude and ChatGPT on the web and desktop. They have no
  permitted write API.
* **Drag a topic onto an app** in the topic view: sends the approved facts
  from that topic's chats through the same path.
* **MCP server** (`carryover-mcp`, stdio, JSON-RPC 2.0, implemented directly):
  tools `get_memories`, `search_memories`, `list_recent_chats`. It opens the
  database read-only and exposes **approved facts and chat titles only, never
  message text**, because MCP results are forwarded to the client's model
  provider. Claude Code, Codex and Claude Desktop are supported. ChatGPT's apps
  can't use local MCP servers, so they get the clipboard instead.

### Encrypted backup
* A `VACUUM INTO` snapshot, encrypted with XChaCha20-Poly1305 using a key from
  Argon2id(password, random salt), with a fresh salt and nonce per backup.
  Written to Downloads. Restore sends the file as raw IPC bytes, checks it is
  a Carryover database, keeps the current database as
  `carryover.db.before-restore`, swaps the file and migrates.

### Memory transfer benchmark (stretch)
* The same "list what you know about me" prompt goes to a model twice, without
  and with the memory pack. Answers are scored locally: a fact counts if one
  answer line contains at least 60% of its key words. No judge model is
  involved.

## Consequences
* One facts table backs review, conflicts, MCP, transfer and the benchmark.
* Approval is the single gate for anything leaving Carryover's own database.
* Migration v6 adds `facts`, `fact_sources` and `memory_processed`.
