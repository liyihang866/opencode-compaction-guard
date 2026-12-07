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
interface SystemPart {
    type: string;
    text: string;
}
/** The subset of the plugin context this plugin uses (structural — the host provides it). */
export interface GuardContext {
    session: {
        hook(name: "compaction", callback: (event: CompactionEvent) => Promise<void>): Promise<GuardRegistration>;
        hook(name: "context", callback: (event: ContextEvent) => Promise<void> | void): Promise<GuardRegistration>;
        synthetic(input: {
            sessionID: string;
            text: string;
        }): Promise<void>;
    };
    command: {
        transform(edit: (editor: {
            add(definition: CommandDefinition): void;
        }) => void): Promise<void>;
    };
    storage: {
        get(key: string): Promise<unknown>;
        set(key: string, value: unknown): Promise<void>;
        remove(key: string): Promise<void>;
        /** Optional in older hosts; enables cross-session GC sweeps. */
        scan?(options: {
            prefix: string;
        }): Promise<{
            entries: {
                key: string;
                value: unknown;
            }[];
            next?: string;
        }>;
    };
    options: Record<string, unknown>;
}
export interface GuardRegistration {
    dispose(): Promise<void>;
}
export interface CompactionEvent {
    sessionID: string;
    system: SystemPart[];
    messages: unknown[];
}
export interface ContextEvent {
    sessionID: string;
    system: SystemPart[];
}
export interface CommandDefinition {
    name: string;
    description?: string;
    execute(input: {
        sessionID: string;
    }): Promise<void>;
}
declare const _default: {
    id: string;
    setup: typeof setupGuard;
};
export default _default;
declare function setupGuard(context: GuardContext): Promise<(() => void) | void>;
/**
 * Extract the verbatim text of a user message from either host shape:
 *  - current host: `{ id, role: "user", content: Array<{ type: "text", text }> }` (as sent to compaction hooks)
 *  - defensive fallback: `{ type: "user", text: string }`
 * Returns undefined for non-user messages and for user messages without text parts.
 */
export declare function userMessageText(message: unknown): string | undefined;
