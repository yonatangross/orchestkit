"use client";

import { useLayoutEffect, useSyncExternalStore } from "react";
import { usePathname } from "next/navigation";
import { Bot, User } from "lucide-react";
import { SearchParamsSync } from "@/components/search-params-sync";
import {
	AUDIENCE_PARAM,
	type Audience,
	audienceUrl,
	pickAudience,
	pickedAudience,
	readStoredAudience,
	resolveAudience,
	showAudience,
	storeAudience,
	subscribeAudience,
} from "@/lib/audience";
import { type ReadingDirection, dissolve } from "@/lib/audience-dissolve";
import { capturePostHog } from "@/lib/posthog-loader";
import { track } from "@/lib/search-beacon";
import "./audience.css";

const OPTIONS = [
	{ value: "humans", label: "Humans", Icon: User },
	{ value: "agents", label: "Agents", Icon: Bot },
] as const;

function apply(view: Audience) {
	pickAudience(view);
	showAudience(view);
}

function Control({ dir }: { dir: ReadingDirection }) {
	const picked = useSyncExternalStore(subscribeAudience, pickedAudience, (): Audience => "humans");

	// A full load already ran audienceScript() in the root layout; this covers a
	// client-side navigation to the home page, before it paints.
	useLayoutEffect(() => {
		apply(resolveAudience(window.location.search, readStoredAudience()));
	}, []);

	// A later in-app link to /?view=... switches without a click on the toggle.
	// A query without ?view= (host picker, library tab) leaves the view alone.
	const syncFromUrl = (params: URLSearchParams) => {
		if (!params.has(AUDIENCE_PARAM)) return;
		const view = resolveAudience(params.toString(), null);
		if (view !== pickedAudience()) apply(view);
	};

	const choose = (view: Audience) => {
		if (view === pickedAudience()) return;
		pickAudience(view);
		storeAudience(view);
		window.history.replaceState(null, "", audienceUrl(window.location.href, view));
		track("agent_view_toggled", { site: "orchestkit", view, source: "toggle" });
		capturePostHog("audience_toggled", { view });
		dissolve(
			() => {
				showAudience(pickedAudience());
				if (window.scrollY > 0) window.scrollTo({ top: 0, behavior: "instant" });
			},
			{ dir, to: view },
		);
	};

	return (
		<div className="ork-aud" role="radiogroup" aria-label="Who is reading this page" dir={dir}>
			<SearchParamsSync onChange={syncFromUrl} />
			<span className="ork-aud-thumb" aria-hidden="true" />
			{OPTIONS.map(({ value, label, Icon }) => (
				<span key={value} className="ork-aud-option">
					<input
						type="radio"
						name="ork-audience"
						id={`ork-audience-${value}`}
						value={value}
						checked={picked === value}
						onChange={() => choose(value)}
					/>
					<label htmlFor={`ork-audience-${value}`}>
						<Icon size={18} aria-hidden="true" />
						{label}
					</label>
				</span>
			))}
		</div>
	);
}

/**
 * Humans | Agents, in the header of the home page only. `dir` is the page's
 * reading direction: it mirrors the control and sets which way the curtain
 * travels. A right-to-left site passes "rtl".
 */
export function AudienceToggle({ dir = "ltr" }: { dir?: ReadingDirection }) {
	return usePathname() === "/" ? <Control dir={dir} /> : null;
}
