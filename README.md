# opencode-compaction-guard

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

```bash
opencode plugin -g opencode-compaction-guard
```

(or add `"plugins": ["opencode-compaction-guard"]` to your opencode config)

## Options

| option | default | meaning |
|---|---|---|
| `maxChars` | `8000` | verbatim retention budget (chars) per session |
| `retentionDays` | `30` | stored records older than this are removed by the GC sweep; `0` disables GC. Pins affect budget eviction only — the TTL is a privacy-first hard bound applied to every record |

Mark a message as pinned by prefixing it with `!!` — pinned statements survive every compaction and bypass the retention budget entirely. Oversized unpinned messages are kept truncated with an explicit `…[truncated N chars]` marker rather than dropped. Retention priority when the budget is tight: 📌 pin > constraint language > survived compactions > recency.

## Requirements

OpenCode with the `session.compaction` and `session.context` hooks (V2 builds newer than
beta-19425). Older hosts ignore the registrations gracefully.

## License

MIT
