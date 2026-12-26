import type { Metadata } from "next";
import { ContentPage } from "@/components/content-page";
import { CONTACT_EMAIL, ORG, PERSON, SITE } from "@/lib/constants";

// The accessibility contact the maintainer chose. The phone number is the
// business number already published on yonyon.ai/accessibility.
const CONTACT = {
	email: CONTACT_EMAIL,
	phone: "+972552914940",
	phoneShown: "+972 55-291-4940",
} as const;

export const metadata: Metadata = {
	title: "Accessibility statement",
	description: `Accessibility of the ${SITE.name} documentation site: conformance status, what was adjusted, known gaps, and how to report a problem.`,
	alternates: { canonical: `${SITE.domain}/accessibility` },
};

// Every sentence here must stay true. The maintainer's picks (1 December
// 2026): partial conformance, never full; no coordinator and no exemption
// claim; answers within 7 business days; no in-person service. Update the
// date when the content changes.
export default function AccessibilityPage() {
	return (
		<ContentPage
			title="Accessibility statement"
			path="/accessibility"
			lead="We want this documentation site to work for everyone, including people who use a keyboard, a screen reader or screen magnification."
		>
			<p>
				Last updated: <time dateTime="2026-12-01">1 December 2026</time>. This
				statement covers {SITE.domain}.
			</p>

			<h2>Conformance status</h2>
			<p>
				This site partially conforms to Israeli Standard IS 5568 part 1
				(September 2023) at level AA, which is based on WCAG 2.0 level AA with
				national changes. Partially means that some parts may not meet the
				standard; the known gaps are listed below. A full accessibility audit
				has not been done.
			</p>

			<h2>What has been adjusted</h2>
			<ul>
				<li>A &quot;Skip to main content&quot; link at the start of each page.</li>
				<li>The page language is declared as English.</li>
				<li>A light theme and a dark theme. The first visit follows your system setting.</li>
				<li>Parts of the site reduce their motion when your system asks for reduced motion.</li>
				<li>The top navigation menus are buttons that a keyboard can open.</li>
				<li>
					An automated check (axe-core, WCAG 2.0, 2.1 and 2.2 level A and AA rules)
					runs when the site changes and fails on serious or critical findings.
					It covers the home page, changelog, community, about, privacy, terms,
					this page and four documentation pages, in a desktop browser with the
					light theme. The home page and three of the documentation pages are
					also checked in the dark theme, and one documentation page at phone
					width.
				</li>
			</ul>

			<h2>Known gaps</h2>
			<ul>
				<li>
					Automated checks find only some problems. A manual check with a
					keyboard only and with screen readers is planned and has not been done
					yet.
				</li>
				<li>
					Most documentation, reference and lab pages are outside the automated
					check, and so are most pages in the dark theme and on phone sized
					screens.
				</li>
				<li>
					Videos, demos, diagrams and interactive playgrounds have not been
					reviewed for captions, audio description, text alternatives or
					keyboard use.
				</li>
				<li>
					Pages we link to on other services, such as GitHub, are not covered by
					this statement.
				</li>
			</ul>

			<h2>Report a problem or ask for help</h2>
			<p>
				If something on this site is hard or impossible to use, or you need
				content in another form, contact {PERSON.name}, who handles
				accessibility requests:
			</p>
			<ul>
				<li>
					Email: <a href={`mailto:${CONTACT.email}`}>{CONTACT.email}</a>
				</li>
				<li>
					Business phone:{" "}
					<a href={`tel:${CONTACT.phone}`}>{CONTACT.phoneShown}</a>
				</li>
			</ul>
			<p>
				We respond within 7 business days. Include the page address, what you
				tried to do, and the browser and assistive technology you use. The
				service is online only; there is no in-person service.
			</p>
			<p>
				You can also open an issue at{" "}
				<a href={ORG.supportUrl}>{ORG.supportUrl}</a>. Issues are public and
				need a GitHub account, so do not include personal or health information
				there.
			</p>
		</ContentPage>
	);
}
