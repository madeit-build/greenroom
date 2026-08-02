import WebSocket from "ws";
import type { Diagnostics } from "./diagnostics.js";
import type { GreenroomEvent } from "./types.js";
export type SocketStatus = "connecting" | "connected" | "disconnected" | "unauthorized";
export interface SocketHandlers {
    onEvent(event: GreenroomEvent): void;
    onStatus(status: SocketStatus, detail?: string): void;
}
export interface SocketOptions {
    websocketUrl: string;
    handle: string;
    token: string;
    initialDelayMs?: number;
    maxDelayMs?: number;
    diagnostics?: Diagnostics;
    createSocket?: (url: string, protocols: string[]) => WebSocket;
}
export interface SocketHandle {
    close(): void;
}
export declare function connectSocket(options: SocketOptions, handlers: SocketHandlers): SocketHandle;
