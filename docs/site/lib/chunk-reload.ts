// Recover from a stale deploy: a tab opened before a release asks for a
// content-hashed chunk the new deploy no longer serves, webpack rejects with a
// ChunkLoadError ("Loading chunk 123 failed"), and the page stays broken until
// the visitor reloads. Reload once, automatically.
//
// The loop guard is a flag on the current history entry (history.state), not
// sessionStorage or a cookie: the site promises that nothing is stored before
// consent, and history.state is neither. A reload keeps the entry and its
// state, so a chunk that is still missing after the reload finds the flag and
// the page stays put (the error is still reported). A later navigation is a
// new entry without the flag, which gets its own single reload.

const FLAG = "__orkChunkReloaded";

const CHUNK_MESSAGE = /Loading (?:CSS )?chunk [\w-]+ failed|ChunkLoadError/i;

/** True for webpack's chunk download failure (a ChunkLoadError or its message). */
export function isChunkLoadError(reason: unknown): boolean {
	if (reason instanceof Error) {
		return reason.name === "ChunkLoadError" || CHUNK_MESSAGE.test(reason.message);
	}
	return typeof reason === "string" && CHUNK_MESSAGE.test(reason);
}

/**
 * Reload the page once if `reason` is a chunk load failure. Returns true when
 * it started a reload. Never throws.
 */
export function reloadOnceOnChunkError(reason: unknown): boolean {
	try {
		if (typeof window === "undefined" || !isChunkLoadError(reason)) return false;
		const state: Record<string, unknown> =
			window.history.state && typeof window.history.state === "object" ? window.history.state : {};
		if (state[FLAG]) return false;
		window.history.replaceState({ ...state, [FLAG]: true }, "");
		window.location.reload();
		return true;
	} catch {
		return false;
	}
}
