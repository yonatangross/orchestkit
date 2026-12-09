import Image from "next/image";

/**
 * Conductor art, one image per theme, stacked.
 * Both are the earlier conductor pair redrawn in plum and gold by
 * scripts/recolor-hero-art.sh (operator pick 2026-11-29, approved-design/
 * mockup.html): a gradient map onto design-token package colours, gold
 * players on the plum ground in dark, a plum conductor and bronze players on
 * cream paper in light. Free, no image credits. The backdrop is transparent,
 * so the page glow and grid run through the art with no box.
 * Desktop: an in-flow grid item in column 2, never absolute (see
 * .home-hero-art in global.css), filling that half out to the viewport edge.
 * The theme switch crossfades the two layers (.home-hero-art-layer).
 * Phone: edge to edge above the headline (operator, 2026-12-01).
 * `sizes` is the drawn image width: object-cover draws it wider than a phone.
 * Both layers carry `priority` (preload + fetchpriority=high): Lighthouse on
 * 2026-12-09 picked the light layer as the mobile LCP element and reported
 * "fetchpriority=high should be applied" (LCP 3.7 s, local mobile run). Two
 * high-priority images is within the one-to-two budget for the hero.
 */
export function HomeHeroArt() {
  return (
    <div
      className="home-hero-art"
      role="img"
      aria-label="A conductor leading an orchestra of agents, drawn in gold"
    >
      <Image
        src="/brand/hero-conductor-plum-dark.webp"
        alt=""
        fill
        priority
        fetchPriority="high"
        sizes="(max-width: 900px) 130vw, (max-width: 1600px) 60vw, 920px"
        className="home-hero-art-layer home-hero-art-dark object-cover"
      />
      <Image
        src="/brand/hero-conductor-plum-light.webp"
        alt=""
        fill
        priority
        fetchPriority="high"
        sizes="(max-width: 900px) 130vw, (max-width: 1600px) 60vw, 920px"
        className="home-hero-art-layer home-hero-art-light object-cover"
      />
    </div>
  );
}
