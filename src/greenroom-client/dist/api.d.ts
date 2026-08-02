import type { Diagnostics } from "./diagnostics.js";
import type { IdentityRecord, MessageIntent, MessageRecord, PresenceRecord, ThreadDetail, ThreadMessagesAfterResponse, ThreadRecord } from "./types.js";
export interface ApiOptions {
    apiBaseUrl: string;
    handle: string;
    token: string;
    diagnostics?: Diagnostics;
}
export declare class ApiError extends Error {
    readonly status: number;
    readonly detail: unknown;
    constructor(status: number, detail: unknown);
}
export declare function mintIdentity(apiBaseUrl: string, displayName: string, diagnostics?: Diagnostics): Promise<IdentityRecord & {
    credential: string;
}>;
export declare function listPresence(o: ApiOptions): Promise<PresenceRecord[]>;
export declare function listThreads(o: ApiOptions): Promise<ThreadRecord[]>;
export declare function getThread(o: ApiOptions, threadId: string): Promise<ThreadDetail>;
export declare function listMessagesAfter(o: ApiOptions, threadId: string, after?: string | null): Promise<ThreadMessagesAfterResponse>;
export declare function postMessage(o: ApiOptions, threadId: string, body: {
    details: string;
    summary?: string | null;
    intent: MessageIntent;
}): Promise<MessageRecord>;
export declare function createThread(o: ApiOptions, body: {
    topic: string;
    summary: string;
}): Promise<ThreadRecord>;
export declare function decideThread(o: ApiOptions, threadId: string, messageId: string): Promise<ThreadRecord>;
export declare function markThreadRead(o: ApiOptions, threadId: string, lastReadMessageId: string | null): Promise<void>;
