# opencode-compaction-guard

[![CI](https://github.com/YOUR_GITHUB_HANDLE/opencode-compaction-guard/actions/workflows/ci.yml/badge.svg)](https://github.com/YOUR_GITHUB_HANDLE/opencode-compaction-guard/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

Deterministic preservation of user messages across OpenCode compaction — verbatim capture at the
compaction boundary, per-request reinjection, and an audit command.

## The problem

When an OpenCode session grows past the model's context window, compaction replaces the conversation
with an AI-written summary. The summary paraphrases: your exact constraints, requirements, and
unfinished work get distorted or dropped — and the loss is irreversible ("one-way door", see
anomalyco/opencode #54294, #49463, #67347, #59110).

## What this plugin does

- **Capture** (`session.hook("compaction")`): every user message is stored verbatim before the
  summarizer runs; a reminder is pushed into the summarizer's system so it preserves the most
  important statements word-for-word.
- **Reinject** (`session.hook("context")`): the preserved statements are added to every model
  request's system, so the assistant keeps seeing your exact words no matter how much was compacted.
- **Audit** (`/guard`): a command that shows what has been preserved, as a chat message.
- **Zero model calls, zero external services** — storage goes through the host's own storage.

## Install

Add to your opencode config (`opencode.json`) — for a GitHub-hosted repo:

```json
"plugins": [
  "opencode-compaction-guard@git+https://github.com/YOUR_GITHUB_HANDLE/opencode-compaction-guard.git"
]
```

or for a local checkout:

```json
"plugins": ["/path/to/opencode-compaction-guard"]
```

Options use the object form:

```json
"plugins": [
  { "package": "opencode-compaction-guard", "options": { "retentionDays": 14 } }
]
```

## Options

| option | default | meaning |
|---|---|---|
| `maxChars` | `8000` | verbatim retention budget (chars) per session |
| `retentionDays` | `30` | stored records older than this are removed by the GC sweep; `0` disables GC. Pins affect budget eviction only — the TTL is a privacy-first hard bound applied to every record |
| `sensitive` | `verbatim` | `skip` drops messages that look like they carry credentials (passwords, keys, tokens) from capture entirely; the default preserves them verbatim, which is the product promise |
| `summarizerReminder` | `true` | push a verbatim-preservation reminder into the summarizer's system; `false` disables it (reinjection still runs) |
| `announce` | `true` | emit a short synthetic after each compaction ("captured N statement(s), total M") so the capture moment is visible; `false` disables. Note: the model may respond to the announcement, adding one short turn per compaction |

## Commands

- `/guard` — show what has been preserved for this session (latest 20 entries; older ones stay injected)
- `/guard-clear` — clear this session's preserved record (deletion right; GC remains the automatic bound)

Config form:

```json
"plugins": [
  { "package": "opencode-compaction-guard", "options": { "retentionDays": 14 } }
]
```

Mark a message as pinned by prefixing it with `!!` — pinned statements survive every compaction and bypass the retention budget entirely. Oversized unpinned messages are kept truncated with an explicit `…[truncated N chars]` marker rather than dropped. Retention priority when the budget is tight: 📌 pin > constraint language > survived compactions > recency.

## Security model

Be aware of what "preserve verbatim" means operationally:

- **Storage**: captured statements are plain-text JSON in OpenCode's own storage (`kv`), bounded by `retentionDays` (GC) and `maxChars` (budget). OpenCode already stores your full session on disk — this plugin adds a bounded, per-session copy.
- **Model context**: preserved statements are injected into **every** model request. If you told the model a credential, the model keeps seeing it — that is the point (you asked it to remember and use it), but it widens the surface.
- **/guard relay**: the audit output instructs the model to relay the list verbatim into the chat.
- **Opt-out**: `sensitive: "skip"` stops credential-looking messages from being captured at all; `!!` pins and `retentionDays` give you manual bounds.

## Limitations

- Host-injected `role:"user"` content (OpenCode notices, compaction checkpoint replays, this plugin's own synthetics) is filtered by known prefixes — the compaction hook provides no structural discriminator (`metadata` is `null` on real hosts). A user typing one of those exact prefixes would be skipped too; new host notice wordings may slip through until patched.
- Whether the model *volunteers* a preserved statement is ultimately model judgment. Reinjection and the reminder both push your exact words into context, but a summary that says "this was explicitly not recorded" can still win on a given request (observed once on a router-class model; the improved reinjection wording reversed it in later runs).
- The "repeated emphasis" retention tier is not observable after dedupe merges identical texts; the effective priority is pin > constraint language > survived compactions > recency.

## Requirements

OpenCode with the `session.compaction` and `session.context` hooks (V2 builds newer than
beta-19425). Older hosts ignore the registrations gracefully.

## License

MIT
