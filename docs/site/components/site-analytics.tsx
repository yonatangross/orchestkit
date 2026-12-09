"use client";

// What @yonatan-hq/analytics HQAnalytics mounted (Vercel Analytics, Vercel Speed Insights and the page-view tracker),
// with the privacy filters of this site on each: the Vercel senders go through vercelBeforeSend and the tracker uses
// the one anonymous transport. A client component because beforeSend is a function and cannot cross from the server
// layout. The tracker is off in development, as in the package.

import { Analytics } from "@vercel/analytics/next";
import { SpeedInsights } from "@vercel/speed-insights/next";
import { PageViewTracker } from "@/components/page-view-tracker";
import { vercelBeforeSend } from "@/lib/vercel-analytics-filter";

export function SiteAnalytics({ projectId }: { projectId: string }) {
	const isDev = process.env.NODE_ENV === "development";
	return (
		<>
			<Analytics beforeSend={vercelBeforeSend} />
			<SpeedInsights beforeSend={vercelBeforeSend} />
			{!isDev && <PageViewTracker projectId={projectId} />}
		</>
	);
}
