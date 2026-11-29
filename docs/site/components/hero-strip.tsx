// The hero proof strip (approved mockup: strip and table, Yonatan 16.11.2026 09:28; restyled to
// approved-design/mockup.html, 2026-11-29): stars, MIT and free, and the host count, linking to the
// compatibility table. Host names and order come from HOST_INSTALLS, so a host added there shows
// here too; they stay in the link's text for screen readers and crawlers, the eye reads the count.
import { StarLink } from "@/app/(home)/star-link";
import { HOST_INSTALLS } from "@/lib/host-installs";

export function HeroStrip({ stars }: { stars: number | null }) {
	return (
		// Spacing, not divider glyphs: a divider in a wrapping row ends a line on its own at 390.
		<div className="home-hero-proof flex flex-wrap items-center justify-start gap-x-5 gap-y-1 font-mono text-[12px] text-fd-muted-foreground">
			<StarLink stars={stars} />
			<span className="inline-flex items-center gap-1.5">MIT, free, no account</span>
			<a
				href="/docs/compatibility"
				className="inline-flex min-h-11 items-center gap-1.5 text-fd-muted-foreground underline-offset-2 hover:text-fd-foreground hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fd-primary"
			>
				Works in {HOST_INSTALLS.length} agents
				<span className="sr-only">: {HOST_INSTALLS.map((h) => h.name).join(" · ")}</span>
				<span aria-hidden="true">→</span>
			</a>
		</div>
	);
}
