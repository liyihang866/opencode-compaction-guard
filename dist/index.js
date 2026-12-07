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
import { applyBudget, dedupe, hasLanguageMarkers, retentionBlock, reminderBlock, staleKeys, } from "./retention.js";
const STORAGE_PREFIX = "compaction-guard/";
const MAX_TOTAL_CHARS = 8_000;
const REMINDER_TOP_K = 8;
export default {
    id: "compaction-guard",
    setup: setupGuard,
};
async function setupGuard(context) {
    const maxChars = typeof context.options.maxChars === "number" ? context.options.maxChars : MAX_TOTAL_CHARS;
    // Cross-session GC: stored records older than retentionDays (and empty records) are removed
    // whenever a sweep runs. 0 disables GC. Default 30 days.
    const retentionDays = typeof context.options.retentionDays === "number" && context.options.retentionDays >= 0
        ? context.options.retentionDays
        : 30;
    const disposed = { value: false };
    const key = (sessionID) => `${STORAGE_PREFIX}${sessionID}`;
    async function load(sessionID) {
        const raw = (await context.storage.get(key(sessionID)));
        if (raw && Array.isArray(raw.entries))
            return raw;
        return { entries: [], updatedAt: Date.now() };
    }
    async function save(sessionID, record) {
        if (disposed.value)
            return;
        record.updatedAt = Date.now();
        await context.storage.set(key(sessionID), record);
    }
    /** Best-effort cross-session GC: drop expired or empty records via paginated storage.scan. */
    async function sweepExpired() {
        if (disposed.value)
            return;
        const scan = context.storage.scan;
        if (!scan)
            return;
        try {
            let cursor;
            do {
                const page = await scan.call(context.storage, cursor ? { prefix: STORAGE_PREFIX, after: cursor } : { prefix: STORAGE_PREFIX });
                const items = (page.entries ?? []).map(entry => ({
                    key: entry.key,
                    record: entry.value,
                }));
                for (const stale of staleKeys(items, Date.now(), retentionDays)) {
                    await context.storage.remove(stale);
                }
                cursor = page.next;
            } while (cursor);
        }
        catch {
            // GC is best-effort; a missing or broken scan must never break the session.
        }
    }
    // --- compaction hook: capture user verbatims + remind the summarizer ---
    try {
        await context.session.hook("compaction", async (event) => {
            if (disposed.value)
                return;
            const incoming = event.messages
                .map(userMessageText)
                .filter((text) => typeof text === "string" && text.length > 0)
                .map(text => toEntry({ text }));
            if (incoming.length === 0)
                return;
            const record = await load(event.sessionID);
            const merged = dedupe(incoming, record.entries).map(entry => ({
                ...entry,
                // Entries that matter (marked or language-matched) survive one more compaction.
                survived: entry.pinned || hasLanguageMarkers(entry.text) ? entry.survived + 1 : entry.survived,
            }));
            const budgeted = applyBudget(merged, maxChars);
            await save(event.sessionID, { entries: budgeted, updatedAt: Date.now() });
            // Remind the summarizer to carry the most important entries verbatim.
            if (!event.system.some(part => part.text.includes("[Compaction Guard]"))) {
                event.system.push({ type: "text", text: reminderBlock(budgeted.slice(0, REMINDER_TOP_K)) });
            }
            // Cross-session GC piggybacks on compaction: sweeps are rare and bounded.
            await sweepExpired();
        });
    }
    catch {
        // Host predates the session compaction hook.
    }
    // --- context hook: reinject preserved statements into every model request ---
    try {
        await context.session.hook("context", async (event) => {
            if (disposed.value)
                return;
            const record = (await context.storage.get(key(event.sessionID)));
            const entries = record?.entries ?? [];
            if (entries.length === 0)
                return;
            if (event.system.some(part => part.text.includes("[Compaction Guard]")))
                return;
            event.system.push({ type: "text", text: retentionBlock(applyBudget(entries, maxChars)) });
        });
    }
    catch {
        // Host predates the context hook.
    }
    // --- /guard command: audit ---
    try {
        await context.command.transform(editor => {
            editor.add({
                name: "guard",
                description: "Show which user statements Compaction Guard has preserved for this session",
                execute: async (input) => {
                    const record = (await context.storage.get(key(input.sessionID)));
                    const entries = record?.entries ?? [];
                    const report = entries.length === 0
                        ? "Compaction Guard: nothing preserved yet for this session (no compaction has run, or nothing was captured)."
                        : [
                            `Compaction Guard — ${entries.length} preserved statement(s), last updated ${new Date(record.updatedAt).toLocaleString()}:`,
                            ...entries.map((e, i) => `${i + 1}. ${e.pinned ? "📌 " : ""}${e.text} (survived ${e.survived} compaction(s))`),
                        ].join("\n");
                    await context.session.synthetic({ sessionID: input.sessionID, text: report });
                },
            });
        });
    }
    catch {
        // Command registration is best-effort.
    }
    // Initial sweep at load: clears residue from sessions that will never compact again.
    await sweepExpired();
    return () => {
        disposed.value = true;
    };
}
/**
 * Extract the verbatim text of a user message from either host shape:
 *  - current host: `{ id, role: "user", content: Array<{ type: "text", text }> }` (as sent to compaction hooks)
 *  - defensive fallback: `{ type: "user", text: string }`
 * Returns undefined for non-user messages and for user messages without text parts.
 */
export function userMessageText(message) {
    if (typeof message !== "object" || message === null)
        return undefined;
    const m = message;
    const isUser = (typeof m.role === "string" && m.role === "user") ||
        (m.type === "user" && typeof m.text === "string");
    if (!isUser)
        return undefined;
    if (typeof m.text === "string")
        return m.text;
    if (Array.isArray(m.content)) {
        const text = m.content
            .filter((part) => typeof part === "object" &&
            part !== null &&
            part.type === "text" &&
            typeof part.text === "string")
            .map(part => part.text)
            .join("\n")
            .trim();
        return text.length > 0 ? text : undefined;
    }
    if (typeof m.content === "string")
        return m.content;
    return undefined;
}
function toEntry(message) {
    const pinned = /^\s*!!/.test(message.text);
    return {
        text: pinned ? message.text.replace(/^\s*!!/, "").trim() : message.text.trim(),
        addedAt: Date.now(),
        survived: 0,
        pinned,
    };
}
