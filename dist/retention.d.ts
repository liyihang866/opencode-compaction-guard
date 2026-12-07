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
    text: string;
    /** When the message was said (epoch ms, from the message metadata if present). */
    addedAt: number;
    /** How many compactions this entry has survived. */
    survived: number;
    /** Explicit user marking (prefix `!!` or /guard keep). */
    pinned: boolean;
}
/** Shape of a per-session stored record, as far as GC cares. */
export interface StoredRecordShape {
    entries?: RetainedEntry[];
    updatedAt?: number;
}
/**
 * Cross-session GC: which stored records should be deleted now.
 * Privacy-first hard bound: records older than `retentionDays` are evicted regardless of pins;
 * empty records are litter and always evicted; records without a usable timestamp are kept
 * (never delete data we cannot judge). `retentionDays <= 0` disables GC entirely.
 */
export declare function staleKeys(items: {
    key: string;
    record: StoredRecordShape;
}[], now: number, retentionDays: number): string[];
/** Priority score, higher = keep longer. Mirrors the agreed ordering:
 *  explicit pin > repeated emphasis (≥2 similar) > session-tail unfinished > language markers > recency. */
export declare function score(entry: RetainedEntry, allEntries: RetainedEntry[]): number;
export declare function hasLanguageMarkers(text: string): boolean;
/** Apply the verbatim budget: rank by score, keep the highest until the budget holds. */
export declare function applyBudget(entries: RetainedEntry[], maxChars: number): RetainedEntry[];
/** Deduplicate by normalized text, merging pins and keeping the newest timestamp. */
export declare function dedupe(incoming: RetainedEntry[], existing: RetainedEntry[]): RetainedEntry[];
/** The system-reminder block pushed into the compaction event so the summarizer preserves verbatim. */
export declare function reminderBlock(entries: RetainedEntry[], maxChars?: number): string;
/** The per-request injection block for the context hook. */
export declare function retentionBlock(entries: RetainedEntry[], maxChars?: number): string;
export declare function truncate(text: string, max: number): string;
