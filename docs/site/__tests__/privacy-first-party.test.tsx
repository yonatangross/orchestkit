// The privacy notice names the site's own first-party counts and says what each
// form carries. The facts come from the code (lib/analytics-consent-gate.ts,
// lib/search-beacon.ts, lib/analytics-server.ts); this pins the page to them.

import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import PrivacyPage from "@/app/(home)/privacy/page";

function pageText(): string {
	const { container } = render(<PrivacyPage />);
	return (container.textContent ?? "").replace(/\s+/g, " ");
}

describe("/privacy names the first-party stream", () => {
	it("has its own section and names the address and the database", () => {
		const t = pageText();
		expect(t).toContain("The site's own usage counts (our database)");
		expect(t).toContain("/api/analytics");
		expect(t).toContain("stored in our own database");
	});

	it("says what the anonymous form carries and what it drops", () => {
		const t = pageText();
		expect(t).toContain("Before you choose, and after Decline");
		expect(t).toContain("Your IP address, country and browser string are removed");
		expect(t).toContain("What you typed in a search stays in your browser");
	});

	it("says what Allow adds, and how to go back", () => {
		const t = pageText();
		expect(t).toContain("After you allow analytics");
		for (const field of ["salted hash of your IP address", "your country", "your browser string", "hq_ref"]) {
			expect(t, field).toContain(field);
		}
		expect(t).toContain("press Decline in the banner");
		expect(t).toContain("Stop analytics");
		expect(t).toContain("the hq_ref cookie is deleted");
	});

	it("says Do Not Track and Global Privacy Control keep the anonymous form after Allow", () => {
		const t = pageText();
		expect(t).toContain("Do Not Track or Global Privacy Control");
		expect(t).toContain("stay in the anonymous form even after you press Allow");
		expect(t).toContain("sent only over HTTPS");
		expect(t).toContain("PostHog counts nothing from it, before or after you press Allow");
	});

	it("says error reports and server-side counts follow their own rule", () => {
		const t = pageText();
		expect(t).toContain("Page error reports");
		// The anonymous form carries no error text (c9, #5716): a kind, a short code, file names and line numbers.
		expect(t).toContain("In the anonymous form they carry no error text");
		expect(t).toContain("a short code made from the message so that the same error groups together");
		expect(t).toContain("the stack as file names with line and column numbers only");
		expect(t).toContain("After you press Allow they also carry the error message and a trimmed stack, as written");
		expect(t).not.toContain("never its path or query");
		expect(t).toContain("counted on the server, which cannot see your banner choice, so they are always in the anonymous form");
		expect(t).toContain("The text of a search that found nothing is dropped from them");
	});

	it("says what PostHog, Vercel and the site's own page views carry before you choose", () => {
		const t = pageText();
		// PostHog: the address and the referring page, both without query or fragment, and no campaign properties.
		expect(t).toContain("both without any query string or fragment, and with no campaign properties");
		// Vercel: nothing is sent when the address or the referrer has a query or a fragment.
		expect(t).toContain("is not sent at all when the page address, the event address or the referrer has a query string or a fragment");
		// The site's own page-view and web-vitals events.
		expect(t).toContain("page-view event also carries the address of the page you came from, with its path and without its query string or fragment");
		expect(t).toContain("page-speed (web vitals) events");
	});

	it("says what Decline and the privacy signals really do to PostHog", () => {
		const t = pageText();
		expect(t).toContain("PostHog then stops in that browser, nothing it had queued is sent, and the PostHog cookie from an earlier visit is deleted");
		expect(t).toContain("also deleted when Do Not Track or Global Privacy Control is on");
	});

	it("says the Vercel drop also applies with Do Not Track or Global Privacy Control after Allow", () => {
		const t = pageText();
		expect(t).toContain("Before you allow analytics, or with Do Not Track or Global Privacy Control on");
	});

	it("says how the page view and its referrer travel after Allow", () => {
		const t = pageText();
		expect(t).toContain("After you allow analytics the browser sends the address of the page you came from in full");
		expect(t).toContain("our server removes its query string and fragment");
		expect(t).not.toContain("it is sent in the same anonymous form before and after you choose");
	});

	it("says a page view never carries the IP hash, the country or the browser string", () => {
		const t = pageText();
		expect(t).toContain("The page-view event never carries these");
	});

	it("tells the visitor which paths to block to stop each Vercel tool", () => {
		const t = pageText();
		expect(t).toContain("/_vercel/insights/");
		expect(t).toContain("/_vercel/speed-insights/");
	});

	it("says exactly which part of the address is kept before you choose", () => {
		const t = pageText();
		expect(t).toContain("the page address without its query string or fragment");
		expect(t).toContain("only utm_source and utm_medium are kept");
		expect(t).toContain("each only when its value is on a short list");
		expect(t).toContain("utm_campaign, utm_content, utm_term and every other part of the address are dropped");
		expect(t).not.toContain("utm_campaign are kept");
		expect(t).toContain("sources: google, bing, duckduckgo, linkedin, x, twitter, facebook, instagram, reddit, hn, github, newsletter, email, youtube");
		expect(t).toContain("media: cpc, social, email, referral, organic, newsletter, display, video");
		expect(t).toContain('any other value is sent as "other"');
		expect(t).not.toContain("letters, digits, dash and underscore, at most 64 characters");
		expect(t).not.toContain("including any campaign tag in the link you arrived by");
	});

	// c10 privacy-local: the plugin never writes a result that carries a credential, and what it does keep for a limited
	// time has a stated period (src/hooks/bin/retention.mjs).
	it("says a credential-bearing result is never written, and how long the stashes live", () => {
		const t = pageText();
		expect(t).toContain("looks like it carries a credential is masked before the model sees it and is never written to disk (a result over 512 KiB is not processed by the hook at all)");
		expect(t).toContain("at the next due sweep");
		expect(t).toContain("No setting turns that off");
		expect(t).toContain("deletes nothing through a symbolic link");
		expect(t).not.toContain("ORK_MCP_REDACT_EXEMPT_TOOLS");
		expect(t).not.toContain("the next time a hook runs");
		expect(t).toContain("deletes those files once they are an hour old");
		expect(t).toContain("deleted after 7 days");
		expect(t).not.toContain("the full text is kept in an owner only file");
	});

	it("names the right to ask for erasure and a private contact, with no deletion time promise", () => {
		const { container } = render(<PrivacyPage />);
		const t = (container.textContent ?? "").replace(/\s+/g, " ");
		expect(t).toContain("You can ask for your data to be erased by writing to");
		const mail = container.querySelector('a[href="mailto:privacy@yonyon.ai"]');
		expect(mail).not.toBeNull();
		expect(mail?.textContent).toBe("privacy@yonyon.ai");
		// The public Questions link stays, for other questions only.
		expect(t).toContain("For any other privacy question, open an issue at");
		// No period and no time promise for the deletion.
		expect(t).not.toMatch(/within \d+ (days|hours|weeks)/i);
	});

	it("states the retention as it is: kept, with no automatic deletion, and no deletion offer on a public channel", () => {
		const t = pageText();
		expect(t).toContain("kept in PostHog and in our own database, with no automatic deletion");
		// "yet" promised a deletion job, and the Questions address is the public issue tracker.
		expect(t).not.toContain("no automatic deletion yet");
		expect(t).not.toContain("You can ask for deletion at the address under Questions below");
		// The 13 month promise is not true yet and must not come back before the job is live.
		expect(t).not.toContain("13 months");
		expect(t).not.toContain("then deleted");
		expect(t).not.toContain("does not state a period");
	});

	it("control: a page without the section fails the same check", () => {
		expect(() => expect("The documentation site only.").toContain("/api/analytics")).toThrow();
	});
});
