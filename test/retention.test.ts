import { describe, expect, test } from "bun:test"
import {
  applyBudget,
  dedupe,
  guardBody,
  hasLanguageMarkers,
  looksLikeHostInjected,
  looksSensitive,
  needsReinjection,
  reminderBlock,
  retentionBlock,
  sanitizeEntries,
  score,
  staleKeys,
  type RetainedEntry,
} from "../src/retention"

const entry = (text: string, overrides: Partial<RetainedEntry> = {}): RetainedEntry => ({
  text,
  addedAt: overrides.addedAt ?? 1000,
  survived: overrides.survived ?? 0,
  pinned: overrides.pinned ?? false,
})

describe("language markers", () => {
  test("detects Chinese constraint markers", () => {
    expect(hasLanguageMarkers("密码规则：16位，必须含特殊符号，禁止用 bcrypt")).toBe(true)
    expect(hasLanguageMarkers("不要动 config 文件")).toBe(true)
  })
  test("detects English constraint markers", () => {
    expect(hasLanguageMarkers("Never use bcrypt for hashing")).toBe(true)
  })
  test("plain chatter is not marked", () => {
    expect(hasLanguageMarkers("lol ok sounds good")).toBe(false)
  })
})

describe("dedupe", () => {
  test("merges same-text entries keeping the newest timestamp and longest text", () => {
    const merged = dedupe([entry("hunter2 rule: 16 chars", { addedAt: 100 })], [
      entry("hunter2 rule: 16 chars", { addedAt: 200 }),
    ])
    expect(merged).toHaveLength(1)
    expect(merged[0]!.addedAt).toBe(200)
  })
  test("merges pins", () => {
    const merged = dedupe([entry("rule A", { pinned: false })], [entry("rule A", { pinned: true })])
    expect(merged[0]!.pinned).toBe(true)
  })
  test("keeps distinct texts separate", () => {
    const merged = dedupe([entry("rule A")], [entry("rule B")])
    expect(merged).toHaveLength(2)
  })
})

describe("looksLikeHostInjected (role:user pollution filter)", () => {
  test("matches this plugin's own synthetic output", () => {
    expect(looksLikeHostInjected("Compaction Guard: nothing preserved yet for this session")).toBe(true)
    expect(looksLikeHostInjected("Compaction Guard — 2 preserved statement(s):\n1. rule")).toBe(true)
    expect(looksLikeHostInjected("[Compaction Guard] Verbatim user statements...")).toBe(true)
  })
  test("matches real-host pollution found in dogfood (2026-12-15)", () => {
    expect(looksLikeHostInjected("Instructions from: /Users/x/orca/AGENTS.md")).toBe(true)
    expect(looksLikeHostInjected("A goal is now active for this session. Work until done.")).toBe(true)
    expect(looksLikeHostInjected("The server restarted while you were working")).toBe(true)
    expect(looksLikeHostInjected("Orca restarted. Resume the original unfinished task")).toBe(true)
    expect(looksLikeHostInjected("Continue where you left off.")).toBe(true)
    expect(looksLikeHostInjected("You are a subagent spawned by another session")).toBe(true)
    expect(looksLikeHostInjected('<shell id="sh_1eda85489001DRjcHMAmpTwIBI" output="..."/>')).toBe(true)
    expect(looksLikeHostInjected('<background-result kind="shell" id="sh_20d"/>')).toBe(true)
    expect(looksLikeHostInjected('<subagent sessionID="ses_x"/>')).toBe(true)
  })

  test("documented limitation: a user message OPENING with an XML tag is skipped", () => {
    expect(looksLikeHostInjected("<div> 怎么写")).toBe(true)
    expect(looksLikeHostInjected("怎么写 <div> 标签")).toBe(false)
  })

  test("matches compaction checkpoint replays", () => {
    expect(looksLikeHostInjected("<conversation-checkpoint>\n<summary>...")).toBe(true)
  })
  test("matches opencode output-limit notices", () => {
    expect(looksLikeHostInjected("Your last response hit the output token limit (stop reason: length).")).toBe(true)
  })
  test("does not match real user statements", () => {
    expect(looksLikeHostInjected("请记住：部署目标必须是 us-east-1。")).toBe(false)
    expect(looksLikeHostInjected("我说的 Compaction Guard 是个插件名")).toBe(false) // mention, not prefix
  })
  test("leading whitespace is tolerated", () => {
    expect(looksLikeHostInjected("  Compaction Guard: x")).toBe(true)
  })
})

describe("looksSensitive (opt-in sensitive: skip mode)", () => {
  test("matches credential-bearing statements", () => {
    expect(looksSensitive("my wifi password is hunter2, do not save it")).toBe(true)
    expect(looksSensitive("API_KEY=sk-xxx 请保存")).toBe(true)
    expect(looksSensitive("数据库口令：correct-horse-battery")).toBe(true)
    expect(looksSensitive("把 access token 放到 env 里")).toBe(true)
  })
  test("does not match ordinary chatter", () => {
    expect(looksSensitive("部署目标必须是 us-east-1")).toBe(false)
    expect(looksSensitive("API 超时统一设置为 30 秒")).toBe(false)
  })
})

describe("sanitizeEntries (self-healing load)", () => {
  test("drops malformed, empty, and host-injected entries", () => {
    const out = sanitizeEntries([
      { text: "记住是数据库表", addedAt: 1, survived: 0, pinned: false },
      { text: "Instructions from: /x/AGENTS.md", addedAt: 2, survived: 0, pinned: false },
      { text: "", addedAt: 3, survived: 0, pinned: false },
      { addedAt: 4 },
      null,
      { text: '<shell id="sh_1"/>', addedAt: 5, survived: 0, pinned: false },
      { text: "先讨论，不动代码", addedAt: 6, survived: 0, pinned: false },
    ] as unknown as RetainedEntry[])
    expect(out.map(e => e.text)).toEqual(["记住是数据库表", "先讨论，不动代码"])
  })
})

describe("guardBody (/guard listing cap)", () => {
  const mk = (n: number) => Array.from({ length: n }, (_, i) => entry(`stmt ${i + 1}`, { addedAt: 1000 + i }))

  test("small list shows all with header", () => {
    const body = guardBody(mk(3), 5000)
    expect(body).toContain("3 preserved statement(s)")
    expect(body).toContain("stmt 3")
    expect(body).not.toContain("showing latest")
  })

  test("long list shows only the latest max with a note (older stay injected)", () => {
    const body = guardBody(mk(30), 5000, 20)
    expect(body).toContain("30 preserved statement(s)")
    expect(body).toContain("showing latest 20")
    expect(body).toContain("stmt 30 (")
    expect(body).not.toContain("stmt 1 (")
  })

  test("empty record → standard nothing line", () => {
    expect(guardBody([], 5000)).toContain("nothing preserved yet")
  })
})

describe("needsReinjection (skip already-in-system)", () => {
  test("drops entries already verbatim in system", () => {
    const out = needsReinjection([entry("rule A"), entry("rule B")], "system prompt\nrule A\nmore")
    expect(out.map(e => e.text)).toEqual(["rule B"])
  })
  test("keeps everything when nothing matches", () => {
    expect(needsReinjection([entry("rule A")], "unrelated system")).toHaveLength(1)
  })
})

describe("staleKeys (cross-session GC)", () => {
  const day = 86_400_000
  const now = 1_000_000_000_000

  test("evicts records older than the retention window", () => {
    const keys = staleKeys(
      [{ key: "compaction-guard/ses_old", record: { entries: [entry("rule")], updatedAt: now - 31 * day } }],
      now,
      30,
    )
    expect(keys).toEqual(["compaction-guard/ses_old"])
  })

  test("keeps records inside the window", () => {
    const keys = staleKeys(
      [{ key: "compaction-guard/ses_new", record: { entries: [entry("rule")], updatedAt: now - 29 * day } }],
      now,
      30,
    )
    expect(keys).toEqual([])
  })

  test("boundary: a record exactly at the cutoff is kept", () => {
    const keys = staleKeys(
      [{ key: "compaction-guard/ses_edge", record: { entries: [entry("rule")], updatedAt: now - 30 * day } }],
      now,
      30,
    )
    expect(keys).toEqual([])
  })

  test("evicts empty records regardless of age", () => {
    expect(staleKeys([{ key: "a", record: { entries: [], updatedAt: now } }], now, 30)).toEqual(["a"])
  })

  test("keeps records of unknown shape (never delete data we cannot judge)", () => {
    expect(staleKeys([{ key: "b", record: { updatedAt: now } }], now, 30)).toEqual([])
    expect(staleKeys([{ key: "c", record: "corrupt" as unknown as { entries: [] } }], now, 30)).toEqual([])
  })

  test("keeps records whose updatedAt is missing or invalid", () => {
    expect(staleKeys([{ key: "a", record: { entries: [entry("rule")] } }], now, 30)).toEqual([])
  })

  test("pins do not exempt a record from the TTL (privacy-first hard bound)", () => {
    const keys = staleKeys(
      [
        {
          key: "compaction-guard/ses_pinned",
          record: { entries: [{ ...entry("pinned rule"), pinned: true }], updatedAt: now - 90 * day },
        },
      ],
      now,
      30,
    )
    expect(keys).toEqual(["compaction-guard/ses_pinned"])
  })

  test("retentionDays <= 0 disables GC entirely", () => {
    const items = [{ key: "a", record: { entries: [entry("rule")], updatedAt: 1 } }]
    expect(staleKeys(items, now, 0)).toEqual([])
    expect(staleKeys(items, now, -1)).toEqual([])
  })
})

describe("budget", () => {
  test("pinned entries outrank plain chatter when the budget is tight", () => {
    const entries = [
      entry("chat chatter one without any markers", { addedAt: 100 }),
      entry("chat chatter two without any markers", { addedAt: 200 }),
      entry("must keep: the deployment constraint", { addedAt: 300, pinned: true }),
    ]
    const kept = applyBudget(entries, 100)
    expect(kept.map(e => e.text)).toContain("must keep: the deployment constraint")
    expect(kept.length).toBe(2)
  })

  test("pinned entries bypass the budget entirely (oversized included)", () => {
    const big = "x".repeat(500)
    const kept = applyBudget([entry(big, { addedAt: 1, pinned: true })], 100)
    expect(kept).toHaveLength(1)
    expect(kept[0]!.text).toBe(big)
  })

  test("oversized unpinned entries are truncated with an explicit marker, not dropped", () => {
    const big = "y".repeat(500)
    const kept = applyBudget([entry(big, { addedAt: 1 })], 100)
    expect(kept).toHaveLength(1)
    expect(kept[0]!.text.startsWith("yyy")).toBe(true)
    expect(kept[0]!.text).toContain("[truncated")
  })
  test("entries that survived compactions outrank fresh chatter", () => {
    const entries = [
      entry("fresh chatter without markers", { addedAt: 500 }),
      entry("older constraint with markers: must not use bcrypt", { addedAt: 100, survived: 3 }),
    ]
    const kept = applyBudget(entries, 90)
    expect(kept.map(e => e.text)).toContain("older constraint with markers: must not use bcrypt")
  })
})

describe("blocks", () => {
  test("reminder block instructs verbatim preservation", () => {
    const block = reminderBlock([entry("禁止用 bcrypt", { pinned: true })])
    expect(block).toContain("[Compaction Guard]")
    expect(block).toContain("MUST be preserved")
    expect(block).toContain("禁止用 bcrypt")
  })
  test("retention block lists entries with pin markers", () => {
    const block = retentionBlock([entry("禁止用 bcrypt", { pinned: true }), entry("normal note")])
    expect(block).toContain("[Compaction Guard]")
    expect(block).toContain("📌 禁止用 bcrypt")
    expect(block).toContain("normal note")
  })
  test("budget truncates the block", () => {
    const long = "x".repeat(500)
    const block = retentionBlock([entry(long), entry(long, { addedAt: 2 }), entry(long, { addedAt: 3 })], 300)
    expect(block.length).toBeLessThan(1200)
  })
})

describe("score", () => {
  test("pinned + markers beats plain", () => {
    const all = [entry("plain"), entry("must keep", { pinned: true })]
    expect(score(all[1]!, all)).toBeGreaterThan(score(all[0]!, all))
  })
})
