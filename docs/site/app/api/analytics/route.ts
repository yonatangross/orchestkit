import { OPTIONS, POST as edgePost } from "@yonatan-hq/analytics/edge";
import { withConsentGate } from "@/lib/analytics-consent-gate";

// Anonymous until consent: lib/analytics-consent-gate.ts removes the IP, country
// and user-agent headers before the package handler runs, unless ?consent=1.
export const POST = withConsentGate(edgePost);
export { OPTIONS };
export const runtime = "edge";
