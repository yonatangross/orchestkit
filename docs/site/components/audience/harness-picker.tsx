"use client";

import { useEffect } from "react";
import type { HostId } from "@/components/host-marks";
import { TAKE_AGENTS } from "@/lib/agent-take";
import { type HarnessPick, harnessUrl, pickHarness, syncHarness, useHarness } from "@/lib/harness";
import { HarnessMark } from "./agent-icon";
import "./audience.css";

/** The shared pick, resolved from the URL and storage once the caller mounts. */
export function useSyncedHarness(): HarnessPick {
	const pick = useHarness();
	useEffect(() => {
		syncHarness(window.location.search);
	}, []);
	return pick;
}

function choose(id: HostId) {
	pickHarness(id);
	// The URL follows, or an older ?host= would win again on reload.
	window.history.replaceState(null, "", harnessUrl(window.location.href, id));
}

/**
 * The harness picker above the cards and above the agents view. Same pick, same
 * hosts and same order as the hero's "Install for" row. `name` keeps the two
 * radio groups apart.
 */
export function HarnessPicker({ name }: { name: string }) {
	const { id: picked } = useSyncedHarness();
	return (
		<fieldset className="ork-take-pick">
			<legend className="sr-only">Your agent</legend>
			{TAKE_AGENTS.map((agent) => (
				<span key={agent.id} className="ork-take-option">
					<input
						type="radio"
						name={name}
						id={`${name}-${agent.id}`}
						value={agent.id}
						checked={agent.id === picked}
						onChange={() => choose(agent.id)}
					/>
					<label htmlFor={`${name}-${agent.id}`} title={agent.name}>
						<HarnessMark host={agent.id} size={18} />
						<span className="ork-take-name">{agent.name}</span>
					</label>
				</span>
			))}
		</fieldset>
	);
}
