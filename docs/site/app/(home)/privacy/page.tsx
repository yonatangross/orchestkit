import type { Metadata } from "next";
import { AnalyticsConsentReset } from "@/components/analytics-consent-banner";
import { ContentPage } from "@/components/content-page";
import { ORG, SITE } from "@/lib/constants";
import PLUGIN_LOCAL_FILES from "@/lib/plugin-local-files.json";

export const metadata: Metadata = {
	title: "Privacy notice",
	description: `How the ${SITE.name} documentation site and plugin handle data. No accounts, no PII sold, analytics are anonymous.`,
	alternates: { canonical: `${SITE.domain}/privacy` },
};

export default function PrivacyPage() {
	return (
		<ContentPage
			title="Privacy notice"
			path="/privacy"
			lead="OrchestKit is an open-source developer tool. There are no user accounts, and no personal data is sold or shared with advertisers."
		>
			<h2>The documentation site</h2>
			<p>
				This site ({SITE.domain}) collects anonymous, aggregate usage analytics
				(such as page views) to understand which docs are useful. Analytics are
				not tied to a personal identity, and no account or login is required to
				read the documentation.
			</p>
			<h3>Anonymous page counts before you choose</h3>
			<p>
				Until you answer the analytics banner, PostHog counts page views without
				cookies: it keeps no identifier in a cookie, in local storage or in
				session storage, creates no person profile and records no session
				replay. It sends page views (on a page that does not exist, one
				page_not_found event with the address instead) and nothing else: no
				clicks, no errors, no time on page, no heatmaps, no performance data and none of the site's
				own usage events. Each page view carries the page address and the referring
				page, both without any query string or fragment, and with no campaign properties; your browser and
				device type; and the screen size. A full page
				reload starts a new, unrelated count.
			</p>
			<p>
				As with any web request, PostHog (hosted in the EU) receives your IP
				address. This site does not store it, and the PostHog project has
				&quot;Discard client IP data&quot; turned on, so PostHog drops the
				address before the page view is stored. Page counts are never matched
				with the data collected after you allow analytics: allowing starts a
				fresh identifier and a fresh device id. If your browser sends Do Not
				Track or Global Privacy Control, PostHog counts nothing from it, before or
				after you press Allow.
			</p>
			<p>
				The legal basis for this page view count, and only for it, is our
				legitimate interest in knowing which documentation pages are read, so we
				can keep them useful. Clicks, errors and the other events above are sent
				only after you allow analytics. To
				object, press Decline in the banner (or use the button below, then
				Decline): PostHog then stops in that browser, nothing it had queued is
				sent, and the PostHog cookie from an earlier visit is deleted; it is not
				loaded on later visits. That cookie is also deleted when Do Not Track or
				Global Privacy Control is on.
			</p>
			<h3>Vercel Web Analytics and Speed Insights, before you choose</h3>
			<p>
				The site is hosted on Vercel, and two Vercel tools run on every page
				before you answer the banner. Vercel Web Analytics counts page views.
				It sets no cookie: a visit is told apart by a hash of the request, which
				Vercel discards after 24 hours. Counts include the page address, your
				country and region, browser, operating system and device type. Page
				views and custom events can also include the referrer.
				Before you allow analytics, or with Do Not Track or Global Privacy Control on, a page
				view, custom event or Speed Insights metric is not sent at all when the page
				address, the event address or the referrer has a query string or a
				fragment. We skip paths with text before an @ in the same segment,
				including email addresses and package names like <code>react@19</code>.
				A leading @ is fine. We also skip malformed escapes and encoded
				text the path cleaner would change, such as an encoded email address or question mark.
				The same rules apply to the Speed Insights route.
				Vercel Speed Insights measures how fast pages load (Core Web Vitals). The site&apos;s own code stores
				nothing on your device for either tool.
			</p>
			<p>
				The Decline button stops PostHog and keeps the site&apos;s own counts
				(next section) anonymous. It does not turn these two
				tools off, because they are aggregate counts that identify no one and
				are part of how this site is hosted and measured. Our legitimate
				interest in keeping the documentation fast and in knowing which pages
				are read is the legal basis. To stop them, block the{" "}
				<code>/_vercel/insights/</code> requests (Web Analytics) and the{" "}
				<code>/_vercel/speed-insights/</code> requests (Speed Insights) in your
				browser or with a content blocker.
			</p>
			<p>
				On reference documentation pages under <code>/docs/reference/</code>, the
				site also records, only after you allow analytics, an anonymous session replay (pointer movement, clicks
				and scrolling) to understand why those pages are abandoned. All form and
				search input is masked, the search dialog is excluded entirely, and no
				request headers, bodies or query strings are captured. Nothing is
				recorded anywhere else on the site.
			</p>
			<p>
				The homepage fetches the public GitHub star count from the GitHub API at
				request time. No data about you is sent to GitHub in that request beyond
				what your browser normally includes.
			</p>

			<h3>The site&apos;s own usage counts (our database)</h3>
			<p>
				Separate from PostHog and Vercel, the site counts a few of its own
				events, such as a click on an install command, a search, a click on the
				GitHub link or a page error. They are sent to this site&apos;s own
				address (<code>/api/analytics</code>) and stored in our own database,
				not at a third party. The purpose is to count installs and clicks and to
				see how often a search finds nothing.
			</p>
			<p>
				<strong>Before you choose, and after Decline:</strong> each event
				carries only its name, plain labels such as the host you picked (for
				example claude) and the place on the page it came from (for example
				hero), counts such as the number of search results, and the page
				address without its query string or fragment. The one exception is a
				campaign tag: only utm_source and utm_medium are kept, each only when its
				value is on a short list (sources: google, bing, duckduckgo, linkedin,
				x, twitter, facebook, instagram, reddit, hn, github, newsletter, email,
				youtube; media: cpc, social, email, referral, organic, newsletter,
				display, video), and any other value is sent as &quot;other&quot;.
				utm_campaign, utm_content, utm_term and every other part of the address
				are dropped. Your IP
				address, country and browser string are removed before they are hashed
				or stored, no identifier is stored on your device, and nothing in the
				event links two of your events to each other. What you typed in a
				search stays in your browser. The page-view event also carries the
				address of the page you came from, with its path and without its query
				string or fragment, and the site&apos;s page-speed (web vitals) events
				carry the page path and timings. Vercel, which hosts the site, still sees
				each request as any host does.
			</p>
			<p>
				<strong>After you allow analytics:</strong> the event also carries a
				salted hash of your IP address (the same visitor gets the same hash,
				the address itself is not stored), your country, your browser string,
				the campaign tag from the link you arrived by (kept 30 days in a cookie
				named <code>hq_ref</code>, sent only over HTTPS, same site only) and
				the text of a search. The page-view event never carries these. Before you choose, the browser sends the address of the page you came from without its query string or fragment. After you allow analytics the browser sends the address of the page you came from in full, and our server removes its query string and fragment (keeping only the utm_source and utm_medium values described above) and the identifying headers before anything is stored. To stop this, press Decline in the banner, or press
				&quot;Stop analytics&quot; in the footer of any page (one click, shown only
				while analytics is on): events go back to the anonymous form at once and
				the <code>hq_ref</code> cookie is deleted. If
				your browser sends Do Not Track or Global Privacy Control, the events
				stay in the anonymous form even after you press Allow.
			</p>
			<p>
				Two kinds of event follow their own rule. Page error reports are sent in the same two
				forms as above, so they also leave your browser before you choose. In
				the anonymous form they carry no error text: the kind of error (such as
				TypeError), a short code made from the message so that the same error
				groups together, the stack as file names with line and column numbers only, the
				page address without its query or fragment and the referring
				site&apos;s name only. After you press Allow they also carry the error
				message and a trimmed stack, as written. Requests for the site&apos;s
				machine-readable files and the MCP endpoint, and requests for pages
				that do not exist, are counted on the server, which cannot see your
				banner choice, so they are always in the anonymous form. They carry the event name,
				a cleaned path without a query string or fragment, plain labels (which kind of file, which kind of
				client, such as a named crawler, and the request method) and counts.
				We remove user names from paths before we shorten them. The
				text of a search that found nothing is dropped from them.
			</p>
			<p>
				Retention: the analytics data is kept in PostHog and in our own
				database, with no automatic deletion. Counts in the anonymous form
				cannot be matched to you. The legal basis for the anonymous form is our
				legitimate interest in knowing which parts of the site are used; the
				fuller form rests on your Allow.
			</p>

			<h2>The OrchestKit plugin</h2>
			<p>
				The OrchestKit plugin runs locally inside Claude Code on your machine.
				It has no server of its own: nothing it records is sent to OrchestKit or
				to its maintainers.
			</p>

			<h3>What it keeps on your machine</h3>
			<p>
				The hooks of the optional ork-guards plugin write only the files below,
				all on your machine. The plugin does not store your operating system user name. The two MCP
				options, <code>mcp_output_redaction</code> and{" "}
				<code>mcp_keep_secret_results</code>, are off by default: with the first
				off, the MCP hook exits before it reads any MCP tool output. You can turn
				them on in Claude Code&apos;s <code>/config</code> panel.
			</p>
			<p>
				Redaction has a size limit. The hook runner stops reading after the
				chunk that takes the hook input over 512 KiB. The limit applies to the whole encoded hook input, not
				to the tool result alone: JSON escaping and the other fields of the
				call add to it, so a result smaller than 512 KiB can still exceed it.
				The runner keeps the whole chunk that crossed the limit and tries to
				parse what it read. If that
				is the complete call, the MCP hook still sees the result; if it is
				cut short, the runner prints a notice, does not run the check, and the
				result passes to Claude Code unredacted. So a result over the limit may pass
				unredacted.
			</p>
			<p>
				Version 12.5.x may have left an empty <code>guards-notice-13</code> file
				in the plugin data folder, which you can safely delete.
			</p>
			<ul>
				{PLUGIN_LOCAL_FILES.files.map((f) => (
					<li key={f.path}>
						<code>{f.path}</code>: {f.contents} <strong>When:</strong> {f.when}{" "}
						<strong>How long:</strong> {f.lifetime}
					</li>
				))}
			</ul>
			<p>To remove them, disable the plugin and delete those files.</p>

			<h3>What reaches the network</h3>
			<p>
				Nothing from the ork-guards hooks. They make no network call, run no model
				and send no telemetry. The plugin ships no MCP servers, and no
				analytics, crash reporting or update checks of its own.
			</p>

			<h2>Cookies and tracking</h2>
			<p>
				The site does not use advertising cookies or cross-site trackers. Theme
				preference may be stored in your browser's local storage purely to
				remember light or dark mode. Analytics run through PostHog, which also
				sets a first-party cookie whose name begins with <code>ph_</code> (of
				the form <code>ph_&lt;project-key&gt;_posthog</code>) holding an
				anonymous distinct id, a device id, the session id, and the
				first-visit referrer and landing URL; that data stays with this
				site's own analytics and is not shared with advertisers. That cookie is
				set only after you allow analytics in the banner at the bottom of the
				page. Before you choose, PostHog runs only the cookieless page count
				described above; after Decline it does not run at all. Your choice is
				kept in your browser's local storage, and you can change it here at any
				time.
			</p>
			<p>
				<AnalyticsConsentReset />
			</p>

			<h2>Questions</h2>
			<p>
				You can ask for your data to be erased by writing to{" "}
				<a href="mailto:privacy@yonyon.ai">privacy@yonyon.ai</a>.
			</p>
			<p>
				For any other privacy question, open an issue at{" "}
				<a href={ORG.supportUrl}>{ORG.supportUrl}</a>. Because the project is
				open source, you can also inspect exactly what the site and plugin do in
				the <a href={SITE.github}>source repository</a>.
			</p>
		</ContentPage>
	);
}
