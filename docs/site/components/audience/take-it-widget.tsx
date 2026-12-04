"use client";

import { useEffect, useRef, useState } from "react";
import {
	Bug,
	GitCommitHorizontal,
	GitPullRequest,
	Lightbulb,
	type LucideIcon,
	ShieldCheck,
	TestTube,
} from "lucide-react";
import {
	TAKE_AGENTS,
	TAKE_SKILLS,
	type TakeAgent,
	type TakeSkill,
	type TakeSkillId,
	takeLink,
	takePrompt,
} from "@/lib/agent-take";
import { copyText } from "@/lib/copy-text";
import { capturePostHog } from "@/lib/posthog-loader";
import { track } from "@/lib/search-beacon";
import { HarnessMark } from "./agent-icon";
import { HarnessPicker, useSyncedHarness } from "./harness-picker";
import "./audience.css";

const SKILL_ICONS: Record<TakeSkillId, LucideIcon> = {
	"review-pr": GitPullRequest,
	verify: ShieldCheck,
	brainstorm: Lightbulb,
	"fix-issue": Bug,
	cover: TestTube,
	commit: GitCommitHorizontal,
};

type CopyKind = "copy" | "deeplink";
type Placement = "lead" | "row";

type ActionProps = {
	agent: TakeAgent;
	skill: TakeSkill;
	placement: Placement;
	copied: boolean;
	onUse: (skill: TakeSkillId, kind: CopyKind) => void;
};

/**
 * A card's one action. Where the agent has a documented deep link, both the
 * link and the copy button are in the HTML and CSS shows one: the link on a
 * desktop (wide, fine pointer), the copy button on phones and tablets. Either
 * way the prompt lands on the clipboard. Both carry the picked harness's logo,
 * in the copied state too.
 */
function Action({ agent, skill, placement, copied, onUse }: ActionProps) {
	const lead = placement === "lead";
	const href = takeLink(agent, skill.id);
	const base = lead ? "ork-take-btn" : "ork-take-go";
	const openLabel = `Open in ${agent.name}`;
	const copyLabel = `Copy for ${agent.name}`;
	const mark = <HarnessMark host={agent.id} size={lead ? 20 : 16} />;
	return (
		<>
			{href ? (
				<a
					href={href}
					className={`${base} ork-take-link`}
					aria-label={lead ? undefined : `${openLabel}: ${skill.id}`}
					onClick={() => onUse(skill.id, "deeplink")}
				>
					{mark}
					<span>{lead ? openLabel : "Open"}</span>
				</a>
			) : null}
			<button
				type="button"
				className={`${base} ork-take-copy${href ? " ork-take-has-link" : ""}${copied ? " ork-take-done" : ""}`}
				aria-label={lead ? undefined : `${copied ? "Copied" : copyLabel}: ${skill.id}`}
				onClick={() => onUse(skill.id, "copy")}
			>
				{mark}
				<span>{copied ? "Copied" : lead ? copyLabel : "Copy"}</span>
			</button>
		</>
	);
}

/**
 * "Take it to your agent": pick a harness once, then one lead card and a quiet
 * list. Humans view only (approved design, round 2, 2026-12-01).
 */
export function TakeItWidget() {
	const { id: picked } = useSyncedHarness();
	// "Copied" belongs to the harness it was copied for.
	const [copied, setCopied] = useState<string | null>(null);
	const [status, setStatus] = useState("");
	const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

	useEffect(
		() => () => {
			if (timer.current) clearTimeout(timer.current);
		},
		[],
	);

	const agent = TAKE_AGENTS.find((item) => item.id === picked) ?? TAKE_AGENTS[0];
	const [lead, ...rest] = TAKE_SKILLS;
	const isCopied = (skill: TakeSkillId) => copied === `${agent.id}:${skill}`;

	const clearLater = () => {
		if (timer.current) clearTimeout(timer.current);
		timer.current = setTimeout(() => {
			setCopied(null);
			setStatus("");
		}, 2400);
	};

	const use = (skill: TakeSkillId, kind: CopyKind) => {
		// The click is the signal, so it is tracked whether or not the copy works.
		track("agent_card_copied", { site: "orchestkit", card: skill, agent: agent.id, action: kind });
		// Named click events for the funnel, consented visitors only (a no-op
		// before an Allow). agent_card_copied above stays the first-party record.
		capturePostHog(kind === "deeplink" ? "open_in_agent_clicked" : "copy_prompt_clicked", {
			skill,
			agent: agent.id,
		});
		void copyText(takePrompt(skill, agent.id)).then((ok) => {
			if (!ok) setStatus("Copy was blocked");
			else if (kind === "deeplink") setStatus(`Opening ${agent.name}. The prompt is copied too.`);
			else setStatus(`Copied. Paste it into ${agent.name}`);
			setCopied(ok && kind === "copy" ? `${agent.id}:${skill}` : null);
			clearLater();
		});
	};

	const LeadIcon = SKILL_ICONS[lead.id];

	return (
		<section aria-labelledby="take-heading" className="ork-take" id="take">
			<div className="ork-take-inner">
				<h2 id="take-heading" className="ork-take-title" data-grid-quiet>
					Take it to your agent
				</h2>
				<HarnessPicker name="ork-harness-take" />
				<div className="ork-take-body">
					<article className="ork-take-lead">
						<span className="ork-take-tile">
							<LeadIcon size={28} aria-hidden="true" />
						</span>
						<h3>{lead.id}</h3>
						<p>{lead.what}</p>
						<Action agent={agent} skill={lead} placement="lead" copied={isCopied(lead.id)} onUse={use} />
						{agent.link ? (
							<button type="button" className="ork-take-alt" onClick={() => use(lead.id, "copy")}>
								or copy the prompt
							</button>
						) : null}
					</article>
					<ul className="ork-take-list">
						{rest.map((skill) => {
							const SkillIcon = SKILL_ICONS[skill.id];
							return (
								<li key={skill.id} className="ork-take-row">
									<span className="ork-take-tile">
										<SkillIcon size={20} aria-hidden="true" />
									</span>
									<div className="ork-take-text">
										<h3>{skill.id}</h3>
										<p>{skill.what}</p>
									</div>
									<Action agent={agent} skill={skill} placement="row" copied={isCopied(skill.id)} onUse={use} />
								</li>
							);
						})}
					</ul>
				</div>
			</div>
			<p role="status" className={`ork-toast${status ? " ork-toast-on" : ""}`}>
				{status}
			</p>
		</section>
	);
}
