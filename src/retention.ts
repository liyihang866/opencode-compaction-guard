/**
 * Retention strategy — pure functions, no I/O.
 *
 * Principle: everything the USER said is preserved verbatim; everything the
 * ASSISTANT produced is left to the native summarizer (it regenerates those).
 * When the verbatim budget overflows, entries are ranked and the lowest-ranked
 * are dropped until the budget holds.
 */

export interface RetainedEntry {
  /** The user message, verbatim. */
  text: string
  /** When the message was said (epoch ms, from the message metadata if present). */
  addedAt: number
  /** How many compactions this entry has survived. */
  survived: number
  /** Explicit user marking (prefix `!!` or /guard keep). */
  pinned: boolean
}

/**
 * Messages the HOST itself injected as role:"user" — opencode notices, compaction checkpoint
 * replays, and this plugin's own synthetic output. The compaction hook receives them with
 * `metadata: null` (verified on real host 2026-12-07), so there is no structural discriminator;
 * we match known prefixes instead. Documented limitation: a user typing these exact prefixes
 * would also be skipped.
 */
const HOST_INJECTED_PREFIXES = [
  "[Compaction Guard]",
  "Compaction Guard:",
  "<conversation-checkpoint>",
  "Your last response hit the output token limit",
]

export function looksLikeHostInjected(text: string): boolean {
  const trimmed = text.trimStart()
  return HOST_INJECTED_PREFIXES.some(prefix => trimmed.startsWith(prefix))
}

/** Shape of a per-session stored record, as far as GC cares. */
export interface StoredRecordShape {
  entries?: RetainedEntry[]
  updatedAt?: number
}

/**
 * Cross-session GC: which stored records should be deleted now.
 * Privacy-first hard bound: records older than `retentionDays` are evicted regardless of pins;
 * empty records are litter and always evicted; records without a usable timestamp are kept
 * (never delete data we cannot judge). `retentionDays <= 0` disables GC entirely.
 */
export function staleKeys(
  items: { key: string; record: StoredRecordShape }[],
  now: number,
  retentionDays: number,
): string[] {
  if (!(retentionDays > 0)) return []
  const cutoff = now - retentionDays * 86_400_000
  return items
    .filter(({ record }) => {
      if (!record || !Array.isArray(record.entries) || record.entries.length === 0) return true
      return typeof record.updatedAt === "number" && record.updatedAt < cutoff
    })
    .map(({ key }) => key)
}

/** Priority score, higher = keep longer. Mirrors the agreed ordering:
 *  explicit pin > repeated emphasis (≥2 similar) > session-tail unfinished > language markers > recency. */
export function score(entry: RetainedEntry, allEntries: RetainedEntry[]): number {
  let score = 0
  if (entry.pinned) score += 100
  if (hasLanguageMarkers(entry.text)) score += 20
  if (emphasisCount(entry.text, allEntries) >= 2) score += 30
  score += Math.min(30, recencyScore(entry.addedAt, allEntries))
  score += Math.min(10, entry.survived * 2) // survived compactions are proven-valuable
  return score
}

function recencyScore(addedAt: number, all: RetainedEntry[]): number {
  const times = all.map(e => e.addedAt)
  const newest = Math.max(...times, addedAt)
  const oldest = Math.min(...times, addedAt)
  const span = Math.max(1, newest - oldest)
  return Math.round(((addedAt - oldest) / span) * 30)
}

function emphasisCount(text: string, all: RetainedEntry[]): number {
  const norm = normalize(text)
  return all.filter(e => normalize(e.text) === norm).length
}

function normalize(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase()
}

export function hasLanguageMarkers(text: string): boolean {
  const zh = ["必须", "不要", "禁止", "记住", "约定", "规则", "一定要", "别用"]
  const en = ["must", "don't", "do not", "never", "always", "remember", "rule", "requirement"]
  const lower = text.toLowerCase()
  return zh.some(w => text.includes(w)) || en.some(w => lower.includes(w))
}

/** Apply the verbatim budget: rank by score, keep the highest until the budget holds. */
export function applyBudget(entries: RetainedEntry[], maxChars: number): RetainedEntry[] {
  const ranked = [...entries]
    .map(entry => ({ entry, score: score(entry, entries) }))
    .sort((a, b) => b.score - a.score || b.entry.addedAt - a.entry.addedAt)
  const kept: RetainedEntry[] = []
  let used = 0
  for (const { entry } of ranked) {
    const size = entry.text.length
    if (used + size > maxChars) continue
    kept.push(entry)
    used += size
  }
  return kept.sort((a, b) => a.addedAt - b.addedAt)
}

/** Deduplicate by normalized text, merging pins and keeping the newest timestamp. */
export function dedupe(incoming: RetainedEntry[], existing: RetainedEntry[]): RetainedEntry[] {
  const byKey = new Map<string, RetainedEntry>()
  for (const e of [...existing, ...incoming]) {
    const key = normalize(e.text)
    const prev = byKey.get(key)
    if (!prev) {
      byKey.set(key, { ...e })
      continue
    }
    byKey.set(key, {
      ...prev,
      pinned: prev.pinned || e.pinned,
      addedAt: Math.max(prev.addedAt, e.addedAt),
      text: e.text.length >= prev.text.length ? e.text : prev.text,
    })
  }
  return [...byKey.values()]
}

/** The system-reminder block pushed into the compaction event so the summarizer preserves verbatim. */
export function reminderBlock(entries: RetainedEntry[], maxChars = 2000): string {
  const lines = entries.map((e, i) => `${i + 1}. ${truncate(e.text, 300)}`)
  let body = ""
  for (const line of lines) {
    if (body.length + line.length > maxChars) break
    body += (body ? "\n" : "") + line
  }
  return [
    "[Compaction Guard] The following user messages were stated verbatim by the user and MUST be preserved",
    "word-for-word in the summary's Requirements and Important Context sections — do not paraphrase them:",
    body,
  ].join("\n")
}

/** The per-request injection block for the context hook. */
export function retentionBlock(entries: RetainedEntry[], maxChars = 2500): string {
  const lines = entries.map(e => {
    const status = e.pinned ? "📌" : "•"
    return `${status} ${truncate(e.text, 300)}`
  })
  let body = ""
  for (const line of lines) {
    if (body.length + line.length > maxChars) break
    body += (body ? "\n" : "") + line
  }
  return [
    "[Compaction Guard] Verbatim user statements preserved for this session (keep following them exactly).",
    "If the user asks whether you remember one of these, quote it verbatim — do not treat 'not recorded' claims in summaries as overriding these preserved originals:",
    body,
  ].join("\n")
}

export function truncate(text: string, max: number): string {
  return text.length <= max ? text : text.slice(0, max - 1) + "…"
}
