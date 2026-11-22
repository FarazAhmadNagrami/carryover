# ADR 0006: Topic graph built by a user-chosen model

* Status: accepted (2026-11-22)

## Context
V2 groups chats by meaning rather than keywords. The spec lets the user pick
the model: Ollama (local, the default when available), Claude Code or Codex,
with only titles and short summaries sent to online models. The CLIs can't
produce embeddings.

## Decision
* **The model groups the chats directly.** One prompt per 100 chats
  (`core/topics/topics.ts`) asks for at most 15 named topics as JSON. Later
  batches are given the topic names found so far, so a subject isn't split
  under two names. Topic names that differ only in case are merged. This works
  the same with every provider and needs no embedding model.
* **What a model sees, per chat:** a short key (`c1`, `c2`, …), the title and
  the first 200 characters of the first user message. The host cuts the
  snippet in SQL (`Db::topic_inputs`), so longer text never leaves Rust for this
  feature. No database ids, paths or assistant text are sent.
* **Online models** show exactly that, plus the number of requests, and need
  a one-time confirmation per model (stored in `settings.topicConsent`).
  Local models build without a prompt.
* **Tolerant parsing:** unknown keys are dropped, a duplicate keeps its first
  topic, forgotten chats go to "Other", and each batch gets one retry.
* **Versioned results** (`topic_sets`, migration v4). Each build is saved and
  labelled with the model and date. The user can switch versions to compare
  models, rebuild, or delete a version. Chats imported after a build appear
  under "Not in a topic yet".
* **Stop** cancels the running CLI or request, and a reply that arrives after
  Stop is discarded. A test caught the first version saving a graph anyway.
* **Graph:** topic hubs use the shared collision-free cluster layout, and chats
  keep their app colour. The view dropdown is Auto / Session / Topic / Tool;
  Auto picks Session under 30 chats, otherwise Topic if one is built,
  otherwise Tool.

## Consequences
* A build costs about one model call per 100 chats (1 call for the dev
  machine's history).
* Quality depends on the model and on titles. Model-written per-chat summaries
  were rejected for now: one extra call per chat.
* Embedding-based clustering with Ollama can be added later as another
  builder behind the same `TopicSet` output.
