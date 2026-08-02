export interface HumanCredential {
    handle: string;
    secret: string;
}
export declare class CredentialStoreError extends Error {
    constructor(message: string);
}
export declare function defaultIdentityFilePath(): string;
export declare function readHumanCredential(path: string, apiBaseUrl: string): HumanCredential | null;
export declare function writeHumanCredential(path: string, apiBaseUrl: string, credential: HumanCredential): void;
