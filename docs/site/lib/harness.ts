// The one harness pick of the home page (approved option B, 2026-12-01): the
// "Install for" row, the "take it to your agent" cards and the agents view all
// read and write it. Order of choice, like the view choice in lib/audience.ts:
// ?host= in the URL, then the stored pick, then Claude Code (the prerendered
// state). A deep link shows its host and is not stored; only a click is.

import { useEffect, useState } from "react";
import type { HostId } from "@/components/host-marks";
import { HOST_IDS } from "@/lib/host-installs";

export const HARNESS_STORAGE_KEY = "ork:harness";
export const HARNESS_PARAM = "host";

/** Why the page shows the harness it shows (install_viewed.source). */
export type HarnessSource = "default" | "deeplink" | "stored" | "click";

export type HarnessPick = { id: HostId; source: HarnessSource };

const DEFAULT_PICK: HarnessPick = { id: "claude", source: "default" };

let current = DEFAULT_PICK;
const listeners = new Set<(pick: HarnessPick) => void>();

function knownHost(value: string | null): HostId | null {
	const id = value?.trim().toLowerCase();
	return HOST_IDS.find((host) => host === id) ?? null;
}

function readStored(): HostId | null {
	try {
		return knownHost(window.localStorage.getItem(HARNESS_STORAGE_KEY));
	} catch {
		return null;
	}
}

function show(id: HostId, source: HarnessSource): void {
	if (current.id === id && current.source === source) return;
	current = { id, source };
	for (const listener of listeners) listener(current);
}

/** Applies a query string: its ?host=, else the stored pick, else the default. */
export function syncHarness(search: string): void {
	const linked = knownHost(new URLSearchParams(search).get(HARNESS_PARAM));
	const stored = linked ? null : readStored();
	const id = linked ?? stored ?? DEFAULT_PICK.id;
	// A click writes its own URL; seeing it come back must not rename the source.
	if (current.source === "click" && current.id === id) return;
	show(id, linked ? "deeplink" : stored ? "stored" : "default");
}

/** A reader's own pick: stored, and shown everywhere at once. */
export function pickHarness(id: HostId): void {
	try {
		window.localStorage.setItem(HARNESS_STORAGE_KEY, id);
	} catch {
		// Storage blocked: the URL parameter still carries the choice.
	}
	show(id, "click");
}

/** ?host= for every harness but the default. Other parameters stay. */
export function harnessUrl(href: string, id: HostId): string {
	const url = new URL(href);
	if (id === DEFAULT_PICK.id) url.searchParams.delete(HARNESS_PARAM);
	else url.searchParams.set(HARNESS_PARAM, id);
	return `${url.pathname}${url.search}${url.hash}`;
}

/** The current pick. The first render is the default, as in the prerendered HTML. */
export function useHarness(): HarnessPick {
	const [pick, setPick] = useState(DEFAULT_PICK);
	useEffect(() => {
		listeners.add(setPick);
		setPick(current);
		return () => {
			listeners.delete(setPick);
		};
	}, []);
	return pick;
}

/** Back to a fresh page load. For tests; the app never calls it. */
export function resetHarness(): void {
	current = DEFAULT_PICK;
}
