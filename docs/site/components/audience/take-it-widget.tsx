"use client";

import { type ComponentType, useEffect, useRef, useState } from "react";
import {
	Bug,
	Check,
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
	type TakeAgentId,
	type TakeSkill,
	type TakeSkillId,
	takeLink,
	takePrompt,
} from "@/lib/agent-take";
import { copyText } from "@/lib/copy-text";
import { track } from "@/lib/search-beacon";
import { AgentIcon, type AgentIconProps } from "./agent-icon";
import "./audience.css";

export const TAKE_AGENT_STORAGE_KEY = "ork:take-agent";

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
	icon: ComponentType<AgentIconProps>;
};

/**
 * A card's one action. Where the agent has a documented deep link, both the
 * link and the copy button are in the HTML and CSS shows one: the link on a
 * desktop (wide, fine pointer), the copy button on phones and tablets. Either
 * way the prompt lands on the clipboard.
 */
function Action({ agent, skill, placement, copied, onUse, icon: Icon }: ActionProps) {
	const lead = placement === "lead";
	const href = takeLink(agent, skill.id);
	const base = lead ? "ork-take-btn" : "ork-take-go";
	const openLabel = `Open in ${agent.name}`;
	const copyLabel = `Copy for ${agent.name}`;
	return (
		<>
			{href ? (
				<a
					href={href}
					className={`${base} ork-take-link`}
					aria-label={lead ? undefined : `${openLabel}: ${skill.id}`}
					onClick={() => onUse(skill.id, "deeplink")}
				>
					<Icon agent={agent} placement={placement} />
					<span>{lead ? openLabel : "Open"}</span>
				</a>
			) : null}
			<button
				type="button"
				className={`${base} ork-take-copy${href ? " ork-take-has-link" : ""}${copied ? " ork-take-done" : ""}`}
				aria-label={lead ? undefined : `${copied ? "Copied" : copyLabel}: ${skill.id}`}
				onClick={() => onUse(skill.id, "copy")}
			>
				{copied ? (
					<Check size={lead ? 20 : 16} aria-hidden="true" />
				) : (
					<Icon agent={agent} placement={placement} />
				)}
				<span>{copied ? "Copied" : lead ? copyLabel : "Copy"}</span>
			</button>
		</>
	);
}

function isAgentId(value: string | null): value is TakeAgentId {
	return TAKE_AGENTS.some((agent) => agent.id === value);
}

/**
 * "Take it to your agent": pick an agent once, then one lead card and a quiet
 * list. Humans view only (approved design, round 2, 2026-12-01).
 */
export function TakeItWidget({
	icon: Icon = AgentIcon,
}: {
	/** Harness icon treatment (see AgentIcon). */
	icon?: ComponentType<AgentIconProps>;
}) {
	const [picked, setPicked] = useState<TakeAgentId>("claude");
	const [copied, setCopied] = useState<TakeSkillId | null>(null);
	const [status, setStatus] = useState("");
	const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

	// The prerendered HTML shows Claude; a stored pick applies after hydration.
	useEffect(() => {
		try {
			const stored = window.localStorage.getItem(TAKE_AGENT_STORAGE_KEY);
			if (isAgentId(stored)) setPicked(stored);
		} catch {
			// Storage blocked: keep the default.
		}
		return () => {
			if (timer.current) clearTimeout(timer.current);
		};
	}, []);

	const agent = TAKE_AGENTS.find((item) => item.id === picked) ?? TAKE_AGENTS[0];
	const [lead, ...rest] = TAKE_SKILLS;

	const clearLater = () => {
		if (timer.current) clearTimeout(timer.current);
		timer.current = setTimeout(() => {
			setCopied(null);
			setStatus("");
		}, 2400);
	};

	const pick = (id: TakeAgentId) => {
		setPicked(id);
		setCopied(null);
		setStatus("");
		try {
			window.localStorage.setItem(TAKE_AGENT_STORAGE_KEY, id);
		} catch {
			// Storage blocked: the pick lasts for this page.
		}
	};

	const use = (skill: TakeSkillId, kind: CopyKind) => {
		// The click is the signal, so it is tracked whether or not the copy works.
		track("agent_card_copied", { site: "orchestkit", card: skill, agent: agent.id, action: kind });
		void copyText(takePrompt(skill)).then((ok) => {
			if (!ok) setStatus("Copy was blocked");
			else if (kind === "deeplink") setStatus(`Opening ${agent.name}. The prompt is copied too.`);
			else setStatus(`Copied. Paste it into ${agent.name}`);
			setCopied(ok && kind === "copy" ? skill : null);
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
				<fieldset className="ork-take-pick">
					<legend className="sr-only">Your agent</legend>
					{TAKE_AGENTS.map((item) => (
						<span key={item.id} className="ork-take-option">
							<input
								type="radio"
								name="ork-take-agent"
								id={`ork-take-agent-${item.id}`}
								value={item.id}
								checked={item.id === picked}
								onChange={() => pick(item.id)}
							/>
							<label htmlFor={`ork-take-agent-${item.id}`} title={item.name}>
								<Icon agent={item} placement="picker" />
								<span className="ork-take-name">{item.name}</span>
							</label>
						</span>
					))}
				</fieldset>
				<div className="ork-take-body">
					<article className="ork-take-lead">
						<span className="ork-take-tile">
							<LeadIcon size={28} aria-hidden="true" />
						</span>
						<h3>{lead.id}</h3>
						<p>{lead.what}</p>
						<Action agent={agent} skill={lead} placement="lead" copied={copied === lead.id} onUse={use} icon={Icon} />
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
									<Action agent={agent} skill={skill} placement="row" copied={copied === skill.id} onUse={use} icon={Icon} />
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
