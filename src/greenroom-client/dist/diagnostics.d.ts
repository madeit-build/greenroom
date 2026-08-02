export interface DiagnosticEvent {
    at: string;
    kind: string;
    detail?: Record<string, unknown>;
}
export interface Diagnostics {
    log(kind: string, detail?: Record<string, unknown>): void;
    tail(count: number): DiagnosticEvent[];
}
export declare function redact(value: unknown): unknown;
export declare function createDiagnostics(path: string | null): Diagnostics;
