# Changelog

## 0.2.6 — 2026-12-15

- **fix**: sensitive-hint regex contained a stray session-placeholder token in place of the word for password; English password mentions were missed by sensitive-skip mode. Tests de-placeholdered; repo audited for remaining session tokens.
- **chore**: public-release kit — SECURITY.md (private disclosure policy + scope), CONTRIBUTING.md (ground rules incl. "never guess host shapes"), bug/feature issue templates, PR template, CODEOWNERS, .editorconfig, package repository/bugs/homepage/files metadata. GitHub handle (see git remote after creation) `YOUR_GITHUB_HANDLE` to be replaced at repo creation.

## 0.2.5 — 2026-12-15

- **feat**: `/guard-clear` — clear this session's preserved record (deletion right; previously only the 30-day GC could remove data).
- **feat**: `announce` option (default on) — a short synthetic after each compaction ("captured N, total M") makes the invisible moment visible; `false` disables. Real-host note: the model may respond to the announcement with one short turn.
- **feat**: `/guard` listing capped at the latest 20 entries (older ones noted in the header but still injected).
- **feat**: reinjection skips statements already verbatim in system text (e.g. copied into AGENTS.md) — saves per-request tokens.
- **chore**: `scripts/e2e-probe.ts` — the ACP end-to-end probe is now part of the repo (no more /tmp evaporation). Prompt wording follows the no-persistence-inducement rule (playbook G.5); a first draft violated it and wrote rules into the user's global AGENTS.md — reverted and re-worded to "本会话内使用".

## 0.2.4 — 2026-12-15

- **feat**: self-healing load — entries are sanitized on read (malformed + host-injected dropped), so records written before the filter existed heal automatically on next use.
- **feat**: `bun run audit` — quantifies how many preserved statements are already gone from the model's post-compaction context ("would be lost without the plugin"). First run on 6 days of real data: 452 captured, 327 gone (284 real + 43 noise) ≈ 72% rescue rate.
- **chore**: /guard relay instruction reworded as a bracketed system note (models were reading the instruction aloud).

## 0.2.3 — 2026-12-15

Dogfood-driven fix (first real-data audit after 6 days of global use, 18 sessions captured):

- **fix**: host-injected filter expanded from a 4-entry closed set to the real-world open set — new patterns found in the user's actual sessions: `Instructions from:` (AGENTS.md instruction reminders), goal-mode notices ("A goal is now active…", "The server restarted…"), Orca resume notices ("Orca restarted…", "Continue where you left off.", "You are a subagent…"), and the whole family of structured harness tags (`<shell id=…>`, `<subagent…>`, `<background-result…>`) handled by one generic rule: a message **opening with `<`** is host-injected. 6+ polluted entries per some sessions before; documented limitation: a user message opening with an XML tag is skipped.

## 0.2.2 — 2026-12-08

Release-readiness pass:

- **feat**: `sensitive` option — `"skip"` drops credential-looking messages from capture entirely; `"verbatim"` (default) keeps the product promise unchanged.
- **feat**: `summarizerReminder` option — `false` disables the summarizer reminder (reinjection still runs). Used to prove the reinjection channel standalone: with the reminder off, the model still recalled a planted canary verbatim after compaction (channel-isolation experiment, P1-7 closed).
- **feat**: verified the plugin-options config form (`{"package": ..., "options": {...}}`) end-to-end on the real host — options arrive intact (dumped via diagnostic plugin, not guessed).
- **docs**: README security model + honest limitations (prefix-filter closed set, model-judgment nuance, effective retention priority).
- Auto-compaction path re-verified on this build: 2 auto compactions, capture clean, canary recalled.

## 0.2.1 — 2026-12-07

Independent adversarial review (fresh-context red-team agent) fixes:

- **fix(P1)**: /guard's own audit report (em-dash form) was capturable as a "user statement" — the filter now covers `Compaction Guard —` reports too, closing an unbounded report-growth loop. A test had codified the wrong behavior; corrected.
- **fix(P1)**: GC TOCTOU — records are re-read before deletion, so a record refreshed by a concurrent process is no longer evicted from a stale scan snapshot.
- **fix(P1)**: reminder injects the TOP-K entries by score, not the oldest 8 (applyBudget returns entries in addedAt order — `slice(0,K)` took the oldest).
- **fix**: pinned statements bypass the budget entirely (README promise now holds for oversized pins); oversized unpinned entries are truncated with an explicit `…[truncated N chars]` marker instead of vanishing silently.
- **fix**: GC never deletes records of unrecognized shape (previously treated as empty litter).
- **fix**: block-dedup guards use prefix matching instead of substring — a foreign "[Compaction Guard]" mention elsewhere in system text no longer silently disables reminder/reinjection.
- **fix**: capture/reinjection callbacks are contained (a corrupt stored record can no longer throw on every model request); errors surface in /guard via a `_status` meta record; `load()` sanitizes malformed entries.
- **fix**: legacy message-shape branches trim text — no zero-length entries.
- **chore**: GC pagination guard (max 50 pages + no-progress bail); hook registrations disposed on cleanup; /guard checks disposed; setup-time GC sweep is fire-and-forget (an awaited sweep once blocked the first model request for minutes via a stale shared-server lock).
- **chore**: removed the unreachable "repeated emphasis" score bonus (dedupe merges identical texts before scoring) — documented priority is now pin > markers > survived > recency.

## 0.2.0 — 2026-12-07

- **fix(critical)**: extract user text from the real host compaction message shape (`{id, role, content:[{type:"text",text}]}`). Capture previously matched a guessed `{type:"user",text}` shape and silently stored nothing — /guard always reported "nothing preserved" on the real `/compact` path.
- **feat**: cross-session GC — records older than `retentionDays` (default 30, `0` disables) and empty records are removed by a paginated `storage.scan` sweep at plugin load and on each compaction. Sweep status is surfaced in `/guard` output (`_gc` meta record); GC failures are visible, never silent. Pins affect budget eviction only — the TTL is a privacy-first hard bound.
- **fix**: filter host-injected `role:"user"` content out of capture (opencode output-limit notices, compaction checkpoint replays, this plugin's own synthetics). The compaction hook receives them with `metadata: null`; known prefixes are matched instead — documented limitation.
- **feat**: `/guard` output instructs the model to relay the listing verbatim (for ACP clients that cannot see synthetic messages directly).
- Verified end-to-end on opencode v2.4.5 via ACP probes: manual `/compact` path and auto-compaction path (context-limit override, 3 consecutive auto compactions), capture hygiene, survived counters, reminder-verbatim summaries, GC sweep status. 33 tests.

## 0.1.0 — 2026-12-06

- Initial: compaction hook capture, per-request context reinjection, `/guard` audit command, deterministic retention strategy (pin > language markers > emphasis > recency), 12 tests.
