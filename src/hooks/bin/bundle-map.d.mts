/** Type surface for bin/bundle-map.mjs. */
export const BUNDLES_OF: Readonly<Record<string, readonly string[]>>;
export function bundleCandidates(hookName: string): readonly string[];
export const BUILD_ID_RE: RegExp;
export function readBuildId(file: string): string | null;
export function pickBundle(hookName: string, dir: string): { name: string | null; conflict: string | null };
