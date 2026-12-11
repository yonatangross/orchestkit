/** Type surface for bin/retention.mjs. */
export declare const SECRET_STASH_MAX_AGE_MS: number;
export declare const HEADROOM_MAX_AGE_MS: number;
export declare const SWEEP_EVERY_MS: number;
export declare function expireFiles(dir: string, maxAgeMs: number, now?: number): number;
export declare function sweep(options?: { home?: string; tmpDirs?: string[]; now?: number }): void;
export declare function sweepIfDue(options?: { home?: string; tmpDirs?: string[]; now?: number }): boolean;
export declare function within<T>(dir: string, fn: () => T): T | undefined;
export declare function ensureDirs(root: string, ...parts: string[]): string | null;
