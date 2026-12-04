"use client";

import Link from "next/link";
import type { ComponentProps } from "react";
import { capturePostHog } from "@/lib/posthog-loader";

type Props = Omit<ComponentProps<typeof Link>, "onClick"> & {
	/** Where the link sits, sent as the `location` property (hero, host-card). */
	location: string;
};

/**
 * A "Get started" link that reports `get_started_clicked` {location} to
 * PostHog. A no-op until the visitor allows analytics (capturePostHog), so it
 * is safe in server-rendered pages: this file is the client boundary.
 */
export function GetStartedLink({ location, ...link }: Props) {
	return <Link {...link} onClick={() => capturePostHog("get_started_clicked", { location })} />;
}
