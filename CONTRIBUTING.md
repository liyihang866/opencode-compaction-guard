# Contributing

Thanks for considering a contribution. This is a small, focused plugin — the fastest way to get a
PR merged is to keep it that way.

## Dev setup

```bash
bun install        # bun 1.4.4+
bun test           # unit tests (no network, no host needed)
bun run typecheck  # tsc --noEmit, strict
bun run build      # dist/
bun run audit      # rescue-rate audit against a local opencode.db (read-only)
```

## Architecture in one paragraph

`src/retention.ts` holds **pure functions only** (scoring, budget, dedupe, filters, block
renderers) — everything testable without a host. `src/index.ts` is the **host wiring** (plugin
setup, `session.hook("compaction"|"context")`, `/guard` + `/guard-clear` commands, storage, GC
sweep). `test/` mirrors that split. `scripts/e2e-probe.ts` drives a real `opencode acp` over
JSON-RPC for end-to-end verification; `scripts/audit-gone.ts` reads a real `opencode.db` read-only.

## Ground rules

1. **Never guess host shapes.** Verify message/storage shapes against `@opencode/plugin` types AND
   a real host (several past bugs — including the original capture bug — came from a guessed
   `{type:"user",text}` shape). If you add host-facing code, add a type citation in the PR.
2. **Every behavior change ships with tests** and a CHANGELOG entry. If you fix something, the test
   that would have caught it comes in the same PR.
3. **Conventional Commits** (`fix:`, `feat:`, `chore:`, `docs:`), one logical change per commit.
4. **Keep the honesty bar.** README "Limitations" and "Security model" must stay true after your
   change. If your PR adds a limitation, document it there.
5. **No secrets in the repo.** No real credentials, tokens, or personal data in tests, fixtures, or
   screenshots.

## Versioning

`0.x` until further notice: breaking changes may bump the minor version and will be called out in
the CHANGELOG header. A `1.0` will come after a period of public dogfooding with a stable host
contract.

## Submitting

1. Fork / branch from `main`.
2. `bun test && bun run typecheck && bun run build` all green.
3. CI runs the same three gates on your PR.
