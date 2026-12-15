# Security Policy

## Supported versions

| version | supported |
| --- | --- |
| latest `0.2.x` | ✅ |
| older | ❌ — upgrade before reporting |

## Reporting a vulnerability

Use GitHub's **private vulnerability reporting** (Security tab → "Report a vulnerability") on this
repository. Do **not** open a public issue for anything security-related.

You will get a response within a few days, and credit in the changelog if you want it.

## Scope notes

This plugin processes conversation text and stores it through the host's own storage:

- Preserved statements are plain-text JSON inside OpenCode's `kv` storage, bounded by
  `retentionDays` (GC) and `maxChars` (budget). See README "Security model".
- The plugin makes **no network calls** and runs **no model requests** of its own — capture,
  storage, reinjection and `/guard` are all local operations.
- Anything you type into a session is already persisted by OpenCode itself; this plugin adds a
  bounded, per-session copy. The plugin's own removal path is `/guard-clear` plus the GC sweep.

Out of scope: vulnerabilities in OpenCode itself (report upstream), and the host's storage
encryption-at-rest posture.
