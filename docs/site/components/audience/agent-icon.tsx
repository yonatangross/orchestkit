import type { TakeAgent } from "@/lib/agent-take";
import { AGENT_MARKS, type AgentMarkName } from "./agent-mark-data";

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
			className="ork-mark"
		>
			<path d={mark.path} />
		</svg>
	);
}

/** Where the widget draws an agent's icon. */
export type AgentIconPlacement = "picker" | "lead" | "row";

export type AgentIconProps = { agent: TakeAgent; placement: AgentIconPlacement };

const SIZE: Record<AgentIconPlacement, number> = { picker: 18, lead: 20, row: 16 };

/**
 * The one seam for the harness icon treatment. Round 3 (options A, B, C) is
 * not decided yet: this draws the round 2 marks. To change the treatment,
 * edit this component or pass another one as TakeItWidget's `icon` prop.
 */
export function AgentIcon({ agent, placement }: AgentIconProps) {
	return <Mark name={agent.mark} size={SIZE[placement]} />;
}
