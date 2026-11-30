import Image from "next/image";

/**
 * Conductor art, one image per theme, stacked.
 * Both are the earlier conductor pair redrawn in plum and gold by
 * scripts/recolor-hero-art.sh (operator pick 2026-11-29, approved-design/
 * mockup.html): a gradient map onto design-token package colours, gold
 * players on the plum ground in dark, a plum conductor and bronze players on
 * cream paper in light. Free, no image credits.
 * Desktop: an in-flow grid item in column 2, never absolute (see
 * .home-hero-art in global.css), feathered at the edges in both themes.
 * The theme switch crossfades the two layers (.home-hero-art-layer).
 * Phone: a centred band under the hero copy, as in the mockup.
 */
export function HomeHeroArt() {
  return (
    <div
      className="home-hero-art"
      role="img"
      aria-label="A conductor leading an orchestra of agents, drawn in gold"
    >
      <Image
        src="/brand/hero-conductor-plum-dark.png"
        alt=""
        fill
        priority
        sizes="(max-width: 900px) 100vw, 50vw"
        className="home-hero-art-layer home-hero-art-dark object-cover"
      />
      <Image
        src="/brand/hero-conductor-plum-light.jpg"
        alt=""
        fill
        loading="eager"
        sizes="(max-width: 900px) 100vw, 50vw"
        className="home-hero-art-layer home-hero-art-light object-cover"
      />
    </div>
  );
}
