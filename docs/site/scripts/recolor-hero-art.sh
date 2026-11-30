#!/usr/bin/env bash
# Redraws the hero conductor art in plum and gold, one image per theme, with a
# gradient map (approved-design/mockup.html, operator pick 2026-11-29: "redraw
# in plum and gold, one image per theme"; free, no image credits). Each source
# pixel's lightness picks a colour on a ramp of design-token package values:
#   dark:  plum ground #221b22 -> plum -> gold #c8962f -> #e0b45a -> warm white
#   light: deep plum -> bronze #8a6415 -> gold #b3862a -> cream paper
# The light ramp ends on the light page background (oklch 0.99 0.005 70 ~
# #fcfaf6), so the art's backdrop meets the page with no seam.
# Needs ImageMagick 7. Run from docs/site: bash scripts/recolor-hero-art.sh
# Paths are written out on purpose: the estate's command guards refuse a
# program or file list that comes from a shell expansion.
set -euo pipefail

mkdir -p .hero-ramp

magick -size 1x52 gradient:'#221b22'-'#3a2636' .hero-ramp/d1.png
magick -size 1x51 gradient:'#3a2636'-'#7a5226' .hero-ramp/d2.png
magick -size 1x51 gradient:'#7a5226'-'#c8962f' .hero-ramp/d3.png
magick -size 1x51 gradient:'#c8962f'-'#e0b45a' .hero-ramp/d4.png
magick -size 1x51 gradient:'#e0b45a'-'#fff4dc' .hero-ramp/d5.png
magick .hero-ramp/d1.png .hero-ramp/d2.png .hero-ramp/d3.png .hero-ramp/d4.png .hero-ramp/d5.png -append .hero-ramp/dark.png

magick -size 1x52 gradient:'#2b1a29'-'#5c3a2e' .hero-ramp/l1.png
magick -size 1x51 gradient:'#5c3a2e'-'#8a6415' .hero-ramp/l2.png
magick -size 1x51 gradient:'#8a6415'-'#b3862a' .hero-ramp/l3.png
magick -size 1x51 gradient:'#b3862a'-'#e9d3a0' .hero-ramp/l4.png
magick -size 1x51 gradient:'#e9d3a0'-'#fcfaf6' .hero-ramp/l5.png
magick .hero-ramp/l1.png .hero-ramp/l2.png .hero-ramp/l3.png .hero-ramp/l4.png .hero-ramp/l5.png -append .hero-ramp/light.png

magick public/brand/hero-conductor-dark.png -colorspace gray -colorspace sRGB .hero-ramp/dark.png -clut -strip public/brand/hero-conductor-plum-dark.png
magick public/brand/hero-conductor-light.jpg -colorspace gray -colorspace sRGB -level 0%,97% .hero-ramp/light.png -clut -type TrueColor -strip -quality 86 public/brand/hero-conductor-plum-light.jpg

rm -rf .hero-ramp
echo "wrote public/brand/hero-conductor-plum-dark.png public/brand/hero-conductor-plum-light.jpg"
