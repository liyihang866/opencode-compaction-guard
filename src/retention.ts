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
  "Compaction Guard —",
  "Instructions from:",
  "A goal is now active",
  "The server restarted",
  "Orca restarted",
  "Continue where you left off",
  "You are a subagent",
  "Your last response hit the output token limit",
]

/**
 * Real-host pollution (dogfood 2026-12-15): role:"user" carries harness injections whose set is
 * open-ended — known plain-text notices above, plus a family of structured tags that ALL start
 * with "<" (<shell id=…>, <subagent…>, <background-result…>, <conversation-checkpoint>…).
 * Real user messages rarely start with "<" — documented limitation (a user opening a message
 * with an XML tag gets skipped).
 */
export function looksLikeHostInjected(text: string): boolean {
  const trimmed = text.trimStart()
  if (trimmed.startsWith("<")) return true
  return HOST_INJECTED_PREFIXES.some(prefix => trimmed.startsWith(prefix))
}

/**
 * Messages likely carrying credentials. Only consulted when the user opts into
 * `sensitive: "skip"` — the default ("verbatim") preserves everything by design.
 */
const SENSITIVE_HINTS = /api[-_ ]?key|passwd|password|secret|token|credential|私钥|密[码钥]|口令/i

export function looksSensitive(text: string): boolean {
  return SENSITIVE_HINTS.test(text)
}

/** Shape of a per-session stored record, as far as GC cares. */
export interface StoredRecordShape {
  entries?: RetainedEntry[]
  updatedAt?: number
}

/** Drop malformed and host-injected entries from a loaded record — self-heals data written before
 *  the filter existed (dogfood records contained "Instructions from:" etc.). */
export function sanitizeEntries(entries: unknown[]): RetainedEntry[] {
  return (entries ?? []).filter(
    (e): e is RetainedEntry =>
      !!e &&
      typeof (e as RetainedEntry).text === "string" &&
      (e as RetainedEntry).text.length > 0 &&
      typeof (e as RetainedEntry).addedAt === "number" &&
      !looksLikeHostInjected((e as RetainedEntry).text),
  )
}

/** /guard listing body: at most the latest `max` entries (chronological); older ones are noted in
 *  the header but remain injected into every request. Empty record → the standard "nothing" line. */
export function guardBody(entries: RetainedEntry[], updatedAt: number, max = 20): string {
  if (entries.length === 0) {
    return "Compaction Guard: nothing preserved yet for this session (no compaction has run, or nothing was captured)."
  }
  const sorted = [...entries].sort((a, b) => a.addedAt - b.addedAt)
  const shown = sorted.slice(-max)
  const head =
    entries.length > max
      ? `Compaction Guard — ${entries.length} preserved statement(s), showing latest ${max} (older ones are still injected into every request), last updated ${new Date(updatedAt).toLocaleString()}:`
      : `Compaction Guard — ${entries.length} preserved statement(s), last updated ${new Date(updatedAt).toLocaleString()}:`
  return [
    head,
    ...shown.map((e, i) => `${i + 1}. ${e.pinned ? "📌 " : ""}${e.text} (survived ${e.survived} compaction(s))`),
  ].join("\n")
}

/** Entries NOT already present verbatim in the system text — those still need reinjection.
 *  Statements already in system (e.g. copied into AGENTS.md) are skipped to save tokens. */
export function needsReinjection(entries: RetainedEntry[], systemText: string): RetainedEntry[] {
  return entries.filter(e => !systemText.includes(e.text))
}

/**
 * Cross-session GC: which stored records should be deleted now.
 * Privacy-first hard bound: records older than `retentionDays` are evicted regardless of pins;
 * records with an EMPTY entries array are litter and always evicted. Records whose shape we
 * cannot recognize (missing entries, foreign objects, corrupt values) are NEVER deleted —
 * "never delete data we cannot judge" applies to shape as well as timestamp.
 * `retentionDays <= 0` disables GC entirely.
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
      if (!record || typeof record !== "object") return false // unknown shape: keep
      if (!Array.isArray(record.entries)) return false // unknown shape: keep
      if (record.entries.length === 0) return true // empty: litter
      return typeof record.updatedAt === "number" && record.updatedAt < cutoff
    })
    .map(({ key }) => key)
}

/** Priority score, higher = keep longer. Mirrors the documented ordering:
 *  explicit pin > language markers > survived compactions > recency.
 *  ("Repeated emphasis" is unobservable here: dedupe merges identical texts before scoring,
 *   so emphasisCount could never exceed 1 in the real pipeline — see CHANGELOG 0.2.1.) */
export function score(entry: RetainedEntry, allEntries: RetainedEntry[]): number {
  let score = 0
  if (entry.pinned) score += 100
  if (hasLanguageMarkers(entry.text)) score += 20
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

function normalize(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase()
}

export function hasLanguageMarkers(text: string): boolean {
  const zh = ["必须", "不要", "禁止", "记住", "约定", "规则", "一定要", "别用"]
  const en = ["must", "don't", "do not", "never", "always", "remember", "rule", "requirement"]
  const lower = text.toLowerCase()
  return zh.some(w => text.includes(w)) || en.some(w => lower.includes(w))
}

/** Apply the verbatim budget: rank by score, keep the highest until the budget holds.
 *  Pinned statements bypass the budget entirely (the user explicitly demanded them, README
 *  promises they survive every compaction). Oversized unpinned entries are truncated with an
 *  explicit marker instead of vanishing silently. */
export function applyBudget(entries: RetainedEntry[], maxChars: number): RetainedEntry[] {
  const ranked = [...entries]
    .map(entry => ({ entry, score: score(entry, entries) }))
    .sort((a, b) => b.score - a.score || b.entry.addedAt - a.entry.addedAt)
  const kept: RetainedEntry[] = []
  let used = 0
  for (const { entry } of ranked) {
    const size = entry.text.length
    if (entry.pinned) {
      kept.push(entry)
      used += size
      continue
    }
    if (used + size <= maxChars) {
      kept.push(entry)
      used += size
      continue
    }
    const room = Math.max(0, maxChars - used)
    const cap = Math.min(800, room)
    if (cap >= 80) {
      kept.push({ ...entry, text: entry.text.slice(0, cap) + `…[truncated ${size - cap} chars]` })
      used += cap
    }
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
