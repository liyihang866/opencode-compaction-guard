# Changelog

## 0.2.0 — 2026-12-07

- **fix(critical)**: extract user text from the real host compaction message shape (`{id, role, content:[{type:"text",text}]}`). Capture previously matched a guessed `{type:"user",text}` shape and silently stored nothing — /guard always reported "nothing preserved" on the real `/compact` path.
- **feat**: cross-session GC — records older than `retentionDays` (default 30, `0` disables) and empty records are removed by a paginated `storage.scan` sweep at plugin load and on each compaction. Sweep status is surfaced in `/guard` output (`_gc` meta record); GC failures are visible, never silent. Pins affect budget eviction only — the TTL is a privacy-first hard bound.
- **fix**: filter host-injected `role:"user"` content out of capture (opencode output-limit notices, compaction checkpoint replays, this plugin's own synthetics). The compaction hook receives them with `metadata: null`; known prefixes are matched instead — documented limitation.
- **feat**: `/guard` output instructs the model to relay the listing verbatim (for ACP clients that cannot see synthetic messages directly).
- Verified end-to-end on opencode v2.4.5 via ACP probes: manual `/compact` path and auto-compaction path (context-limit override, 3 consecutive auto compactions), capture hygiene, survived counters, reminder-verbatim summaries, GC sweep status. 33 tests.

## 0.1.0 — 2026-12-06

- Initial: compaction hook capture, per-request context reinjection, `/guard` audit command, deterministic retention strategy (pin > language markers > emphasis > recency), 12 tests.
