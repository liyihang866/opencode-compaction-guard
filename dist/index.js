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
import { applyBudget, dedupe, hasLanguageMarkers, retentionBlock, reminderBlock, } from "./retention.js";
const STORAGE_PREFIX = "compaction-guard/";
const MAX_TOTAL_CHARS = 8_000;
const REMINDER_TOP_K = 8;
export default {
    id: "compaction-guard",
    setup: setupGuard,
};
async function setupGuard(context) {
    const maxChars = typeof context.options.maxChars === "number" ? context.options.maxChars : MAX_TOTAL_CHARS;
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
    // --- compaction hook: capture user verbatims + remind the summarizer ---
    try {
        await context.session.hook("compaction", async (event) => {
            if (disposed.value)
                return;
            const incoming = event.messages.filter(isUserMessage).map(toEntry);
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
    return () => {
        disposed.value = true;
    };
}
/** Message roles that carry user intent. Assistant/tool content is left to the native summarizer. */
function isUserMessage(message) {
    return (typeof message === "object" &&
        message !== null &&
        message.type === "user" &&
        typeof message.text === "string");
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
