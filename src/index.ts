/**
 * opencode-compaction-guard
 *
 * Preserves the user's verbatim messages across OpenCode compaction:
 *  - `session.hook("compaction")`: capture user messages before the summarizer runs,
 *    and push a verbatim-preservation reminder into the summarizer's system.
 *  - `session.hook("context")`: inject the preserved statements into every model
 *    request, so the assistant keeps seeing the user's exact words.
 *  - `/guard` command: audit what has been preserved (injected as a chat message).
 */

import {
  applyBudget,
  dedupe,
  guardBody,
  hasLanguageMarkers,
  looksLikeHostInjected,
  looksSensitive,
  needsReinjection,
  retentionBlock,
  reminderBlock,
  sanitizeEntries,
  score,
  staleKeys,
  type RetainedEntry,
  type StoredRecordShape,
} from "./retention.js"

const STORAGE_PREFIX = "compaction-guard/"
const GC_META_KEY = `${STORAGE_PREFIX}_gc`
const STATUS_META_KEY = `${STORAGE_PREFIX}_status`
const MAX_SWEEP_PAGES = 50
const MAX_TOTAL_CHARS = 8_000
const REMINDER_TOP_K = 8

interface SessionRecord {
  entries: RetainedEntry[]
  updatedAt: number
}

interface SystemPart {
  type: string
  text: string
}

/** The subset of the plugin context this plugin uses (structural — the host provides it). */
export interface GuardContext {
  session: {
    hook(name: "compaction", callback: (event: CompactionEvent) => Promise<void>): Promise<GuardRegistration>
    hook(name: "context", callback: (event: ContextEvent) => Promise<void> | void): Promise<GuardRegistration>
    synthetic(input: { sessionID: string; text: string }): Promise<void>
  }
  command: {
    transform(edit: (editor: { add(definition: CommandDefinition): void }) => void): Promise<void>
  }
  storage: {
    get(key: string): Promise<unknown>
    set(key: string, value: unknown): Promise<void>
    remove(key: string): Promise<void>
    /** Optional in older hosts; enables cross-session GC sweeps. */
    scan?(options: { prefix: string }): Promise<{
      entries: { key: string; value: unknown }[]
      next?: string
    }>
  }
  options: Record<string, unknown>
}

export interface GuardRegistration {
  dispose(): Promise<void>
}

export interface CompactionEvent {
  sessionID: string
  system: SystemPart[]
  messages: unknown[]
}

export interface ContextEvent {
  sessionID: string
  system: SystemPart[]
}

export interface CommandDefinition {
  name: string
  description?: string
  execute(input: { sessionID: string }): Promise<void>
}

export default {
  id: "compaction-guard",
  setup: setupGuard,
}

async function setupGuard(context: GuardContext): Promise<(() => void) | void> {
  const maxChars = typeof context.options.maxChars === "number" ? context.options.maxChars : MAX_TOTAL_CHARS
  // Cross-session GC: stored records older than retentionDays (and empty records) are removed
  // whenever a sweep runs. 0 disables GC. Default 30 days.
  const retentionDays =
    typeof context.options.retentionDays === "number" && context.options.retentionDays >= 0
      ? context.options.retentionDays
      : 30
  // sensitive: "verbatim" (default) preserves everything — that is the product promise;
  // "skip" drops messages that look like they carry credentials from capture entirely.
  const sensitiveMode = context.options.sensitive === "skip" ? "skip" : "verbatim"
  // summarizerReminder: set false to disable the verbatim reminder pushed into the summarizer's
  // system (reinjection still runs). Used for channel-isolation testing; default true.
  const summarizerReminder = context.options.summarizerReminder !== false
  // announce: emit a short synthetic after each compaction so the capture moment is visible.
  // Default on — the plugin's value is otherwise invisible; "announce": false disables.
  const announce = context.options.announce !== false
  const disposed = { value: false }
  const registrations: GuardRegistration[] = []
  const key = (sessionID: string) => `${STORAGE_PREFIX}${sessionID}`

  async function load(sessionID: string): Promise<SessionRecord> {
    const raw = (await context.storage.get(key(sessionID))) as SessionRecord | undefined
    if (raw && Array.isArray(raw.entries)) {
      return { ...raw, entries: sanitizeEntries(raw.entries) }
    }
    return { entries: [], updatedAt: Date.now() }
  }

  async function save(sessionID: string, record: SessionRecord): Promise<void> {
    if (disposed.value) return
    record.updatedAt = Date.now()
    await context.storage.set(key(sessionID), record)
  }

  /**
   * Best-effort cross-session GC: drop expired or empty records via paginated storage.scan.
   * Writes a `_gc` meta record so /guard can surface sweep status — GC must never fail silently.
   */
  async function sweepExpired(): Promise<void> {
    if (disposed.value) return
    const status: Record<string, unknown> = { lastSweepAt: Date.now() }
    try {
      if (retentionDays <= 0) {
        await context.storage.set(GC_META_KEY, { ...status, disabled: true })
        return
      }
      const scan = context.storage.scan
      if (!scan) {
        await context.storage.set(GC_META_KEY, { ...status, ok: false, error: "scan unavailable in host" })
        return
      }
      let cursor: string | undefined
      let scanned = 0
      let removed = 0
      let pages = 0
      do {
        if (++pages > MAX_SWEEP_PAGES) break // runaway-host guard: never hang the compaction hook
        const page = await scan.call(
          context.storage,
          cursor ? { prefix: STORAGE_PREFIX, after: cursor } : { prefix: STORAGE_PREFIX },
        )
        for (const entry of page.entries ?? []) {
          if (entry.key === GC_META_KEY) continue // the meta record must not evict itself
          scanned++
          // Re-read before deleting: the scan page is a snapshot and another process may have
          // refreshed this record in between (TOCTOU). Delete only if it is STILL stale.
          const current = (await context.storage.get(entry.key)) as StoredRecordShape | undefined
          if (current === undefined) continue // already gone
          const stale = staleKeys([{ key: entry.key, record: current }], Date.now(), retentionDays)
          if (stale.length > 0) {
            await context.storage.remove(entry.key)
            removed++
          }
        }
        const next = page.next
        if (!next || next === cursor) break // no progress: bail instead of looping forever
        cursor = next
      } while (true)
      await context.storage.set(GC_META_KEY, { ...status, ok: true, scanned, removed })
    } catch (e) {
      try {
        await context.storage.set(GC_META_KEY, { lastSweepAt: Date.now(), ok: false, error: String(e) })
      } catch {
        // storage itself is broken; nothing more we can do
      }
    }
  }

  // --- compaction hook: capture user verbatims + remind the summarizer ---
  try {
    registrations.push(
      await context.session.hook("compaction", async (event: CompactionEvent) => {
      if (disposed.value) return
      try {
        const incoming = event.messages
          .map(userMessageText)
          .filter((text): text is string => typeof text === "string" && text.length > 0)
          // role:"user" is polluted by host-injected content (notices, checkpoint replays, our own
          // synthetics); capturing those would preserve noise verbatim. See looksLikeHostInjected.
          .filter(text => !looksLikeHostInjected(text))
          .filter(text => !(sensitiveMode === "skip" && looksSensitive(text)))
          .map(text => toEntry({ text }))
        if (incoming.length === 0) return

        const record = await load(event.sessionID)
        const merged = dedupe(incoming, record.entries).map(entry => ({
          ...entry,
          // Entries that matter (marked or language-matched) survive one more compaction.
          survived: entry.pinned || hasLanguageMarkers(entry.text) ? entry.survived + 1 : entry.survived,
        }))
        const budgeted = applyBudget(merged, maxChars)
        await save(event.sessionID, { entries: budgeted, updatedAt: Date.now() })

        // Make the invisible moment visible (default on; "announce": false to disable).
        if (announce !== false) {
          await context.session.synthetic({
            sessionID: event.sessionID,
            text: `Compaction Guard: captured ${incoming.length} statement(s) at this compaction (total preserved: ${budgeted.length}).`,
          })
        }

        // Remind the summarizer to carry the most important entries verbatim (top-K by score,
        // NOT the oldest — applyBudget returns entries in addedAt order).
        if (summarizerReminder && !event.system.some(part => part.text.trimStart().startsWith("[Compaction Guard]"))) {
          const top = [...budgeted]
            .sort((a, b) => score(b, budgeted) - score(a, budgeted))
            .slice(0, REMINDER_TOP_K)
          event.system.push({ type: "text", text: reminderBlock(top) })
        }
      } catch (e) {
        // Containment: one corrupt record or a failed save must never break the host's compaction.
        try {
          await context.storage.set(STATUS_META_KEY, { at: Date.now(), path: "compaction", error: String(e) })
        } catch {
          // storage itself is broken; nothing more we can do
        }
      } finally {
        // Cross-session GC piggybacks on compaction — fire-and-forget: awaiting it here would
        // widen the early-end_turn race window (v2.4.5 resolves the ACP prompt before async
        // hook work finishes, and a rapid next prompt hits "already has an active prompt").
        void sweepExpired()
      }
      }),
    )
  } catch {
    // Host predates the session compaction hook.
  }

  // --- context hook: reinject preserved statements into every model request ---
  try {
    registrations.push(
      await context.session.hook("context", async (event: ContextEvent) => {
      if (disposed.value) return
      try {
        const record = (await context.storage.get(key(event.sessionID))) as SessionRecord | undefined
        const entries = record?.entries ?? []
        if (entries.length === 0) return
        if (event.system.some(part => part.text.trimStart().startsWith("[Compaction Guard]"))) return
        // Skip reinjecting statements that are already verbatim in system (e.g. copied into
        // AGENTS.md) — duplicates cost tokens and add noise on every request.
        const systemText = event.system.map(part => part.text).join("\n")
        const visible = needsReinjection(entries, systemText)
        if (visible.length === 0) return
        event.system.push({ type: "text", text: retentionBlock(applyBudget(visible, maxChars)) })
      } catch (e) {
        // Containment: reinjection failures must never break the model request.
        try {
          await context.storage.set(STATUS_META_KEY, { at: Date.now(), path: "context", error: String(e) })
        } catch {
          // storage itself is broken; nothing more we can do
        }
      }
      }),
    )
  } catch {
    // Host predates the context hook.
  }

  /** GC status surfaced in /guard output — sweep failures must be visible, never silent. */
  async function gcNote(): Promise<string> {
    try {
      const gc = (await context.storage.get(GC_META_KEY)) as
        | { disabled?: boolean; ok?: boolean; removed?: number; lastSweepAt?: number; error?: string }
        | undefined
      if (!gc) return ""
      if (gc.disabled) return "\n(GC disabled: retentionDays=0)"
      if (gc.ok === false)
        return `\n(GC last sweep FAILED: ${gc.error ?? "unknown"} — GC is best-effort; capture and audit are unaffected)`
      if (gc.lastSweepAt)
        return `\n(GC last sweep ${new Date(gc.lastSweepAt).toLocaleString()}, removed ${gc.removed ?? 0})`
      return ""
    } catch {
      return ""
    }
  }

  /** Capture/reinjection errors surfaced in /guard — containment must still be visible. */
  async function statusNote(): Promise<string> {
    try {
      const st = (await context.storage.get(STATUS_META_KEY)) as
        | { at?: number; path?: string; error?: string }
        | undefined
      if (!st?.error) return ""
      return `\n(Last capture/reinjection ERROR at ${st.path ?? "?"} ${new Date(st.at ?? 0).toLocaleString()}: ${st.error})`
    } catch {
      return ""
    }
  }

  // --- /guard command: audit ---
  try {
    await context.command.transform(editor => {
      editor.add({
        name: "guard",
        description: "Show which user statements Compaction Guard has preserved for this session",
        execute: async input => {
          if (disposed.value) return
          const record = (await context.storage.get(key(input.sessionID))) as SessionRecord | undefined
          const entries = record?.entries ?? []
          const body = guardBody(entries, record?.updatedAt ?? Date.now())
          const note =
            "[System note to the assistant: relay the list above to the user verbatim — do not add, drop, or paraphrase entries, and do not read this note aloud.]"
          const report = `${body}\n\n${note}${await gcNote()}${await statusNote()}`
          await context.session.synthetic({ sessionID: input.sessionID, text: report })
        },
      })

      editor.add({
        name: "guard-clear",
        description: "Clear Compaction Guard's preserved record for this session",
        execute: async input => {
          if (disposed.value) return
          try {
            await context.storage.remove(key(input.sessionID))
            await context.session.synthetic({
              sessionID: input.sessionID,
              text: "Compaction Guard: preserved record cleared for this session. Future compactions start capturing from scratch.",
            })
          } catch (e) {
            await context.session.synthetic({
              sessionID: input.sessionID,
              text: `Compaction Guard: clear failed — ${String(e)}`,
            })
          }
        },
      })
    })
  } catch {
    // Command registration is best-effort.
  }

  // Initial sweep at load — fire-and-forget: GC is opportunistic and must never delay plugin
  // load or the first turn (a slow sweep once blocked the first model request for minutes).
  void sweepExpired()

  return () => {
    disposed.value = true
    for (const reg of registrations) {
      void reg.dispose().catch(() => {})
    }
  }
}

/**
 * Extract the verbatim text of a user message from either host shape:
 *  - current host: `{ id, role: "user", content: Array<{ type: "text", text }> }` (as sent to compaction hooks)
 *  - defensive fallback: `{ type: "user", text: string }`
 * Returns undefined for non-user messages and for user messages without text parts.
 */
export function userMessageText(message: unknown): string | undefined {
  if (typeof message !== "object" || message === null) return undefined
  const m = message as { type?: unknown; role?: unknown; text?: unknown; content?: unknown }
  const isUser =
    (typeof m.role === "string" && m.role === "user") ||
    (m.type === "user" && typeof m.text === "string")
  if (!isUser) return undefined
  if (typeof m.text === "string") {
    const text = m.text.trim()
    return text.length > 0 ? text : undefined
  }
  if (Array.isArray(m.content)) {
    const text = m.content
      .filter(
        (part): part is { type: "text"; text: string } =>
          typeof part === "object" &&
          part !== null &&
          (part as { type?: unknown }).type === "text" &&
          typeof (part as { text?: unknown }).text === "string",
      )
      .map(part => part.text)
      .join("\n")
      .trim()
    return text.length > 0 ? text : undefined
  }
  if (typeof m.content === "string") {
    const text = m.content.trim()
    return text.length > 0 ? text : undefined
  }
  return undefined
}

function toEntry(message: { text: string }): RetainedEntry {
  const pinned = /^\s*!!/.test(message.text)
  return {
    text: pinned ? message.text.replace(/^\s*!!/, "").trim() : message.text.trim(),
    addedAt: Date.now(),
    survived: 0,
    pinned,
  }
}
