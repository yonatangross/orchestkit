import type { HostId } from "@/components/host-marks";
import { AGENT_MARKS, type AgentMarkName, HARNESS_MARKS } from "./agent-mark-data";

export function Mark({ name, size }: { name: AgentMarkName; size: number }) {
	const mark = AGENT_MARKS[name];
	return (
		<svg
			viewBox={mark.viewBox}
			width={size}
			height={size}
			fill="currentColor"
			aria-hidden="true"
			focusable="false"
			className="ork-mark shrink-0"
			data-mark={name}
		>
			<path d={mark.path} />
		</svg>
	);
}

/** A harness's logo: on its picker chip and on every button that copies for it. */
export function HarnessMark({ host, size }: { host: HostId; size: number }) {
	return <Mark name={HARNESS_MARKS[host]} size={size} />;
}
