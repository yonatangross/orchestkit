export const THUMBNAILS_DIR: string;
export function registeredIds(source?: string): string[];
export function orphans(dir: string, ext: string, ids?: string[]): string[];
export function assertNoOrphans(dir: string, ext: string, ids?: string[]): void;
