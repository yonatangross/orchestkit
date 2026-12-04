#!/usr/bin/env bash
# Builds the hero conductor art, one image per theme, in three steps:
#
#   1. crop the source to the orchestra and conductor (the empty stage around
#      them made the picture read small, operator 2026-12-01);
#   2. redraw it in plum and gold with a gradient map (approved-design/
#      mockup.html, operator pick 2026-11-29; free, no image credits). Each
#      source pixel's lightness picks a colour on a ramp of design-token
#      package values:
#        dark:  plum ground #221b22 -> plum -> gold #c8962f -> #e0b45a -> warm white
#        light: deep plum -> bronze #8a6415 -> gold #b3862a -> cream paper
#   3. turn the flat backdrop into transparency (colour to alpha): each pixel is
#      split into a colour and an alpha that composite back to the same value
#      over the backdrop colour, so no box or seam can show over the page glow,
#      the vignette or the grid. No blend mode needed.
#
# Sources, at their original resolution (never upscaled):
#   assets/hero/conductor-blue-2688x1520.png   the dark original
#   public/brand/hero-conductor-light.jpg      the light restyle, 1680x1448
# Both crops frame the same scene at 1.517:1.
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

magick assets/hero/conductor-blue-2688x1520.png -crop 1608x1060+1080+180 +repage -colorspace gray -colorspace sRGB .hero-ramp/dark.png -clut -type TrueColor .hero-ramp/plum-dark.png
magick public/brand/hero-conductor-light.jpg -crop 1680x1108+0+166 +repage -colorspace gray -colorspace sRGB -level 0%,97% .hero-ramp/light.png -clut -type TrueColor .hero-ramp/plum-light.png

# Colour to alpha. The backdrop colour is what each ramp leaves on the source's
# empty stage: #241c24 in dark, #fcfaf6 (the light page) in light. In the first
# pass the alpha is the largest per-channel distance from that colour; alpha
# under 1.6% is noise on the backdrop and is dropped. In the second pass u is
# the art, u[1] the alpha and u[2] the flat backdrop. Nothing in the light art
# is brighter than its backdrop (the ramp ends there).
magick .hero-ramp/plum-dark.png -fx 'fred=36/255; fgrn=28/255; fblu=36/255; dred=u.r>fred?(u.r-fred)/(1-fred):(fred-u.r)/fred; dgrn=u.g>fgrn?(u.g-fgrn)/(1-fgrn):(fgrn-u.g)/fgrn; dblu=u.b>fblu?(u.b-fblu)/(1-fblu):(fblu-u.b)/fblu; most=max(dred,max(dgrn,dblu)); most<0.016?0:most' -colorspace gray .hero-ramp/alpha-dark.png
magick .hero-ramp/plum-light.png -fx 'fred=252/255; fgrn=250/255; fblu=246/255; dred=(fred-u.r)/fred; dgrn=(fgrn-u.g)/fgrn; dblu=(fblu-u.b)/fblu; most=max(0,max(dred,max(dgrn,dblu))); most<0.016?0:most' -colorspace gray .hero-ramp/alpha-light.png

magick .hero-ramp/plum-dark.png .hero-ramp/alpha-dark.png \( -size 1608x1060 xc:'#241c24' \) -fx 'cov=u[1].r; cov>0?(u-u[2]*(1-cov))/cov:u[2]' .hero-ramp/colour-dark.png
magick .hero-ramp/plum-light.png .hero-ramp/alpha-light.png \( -size 1680x1108 xc:'#fcfaf6' \) -fx 'cov=u[1].r; cov>0?(u-u[2]*(1-cov))/cov:u[2]' .hero-ramp/colour-light.png

magick .hero-ramp/colour-dark.png .hero-ramp/alpha-dark.png -alpha off -compose CopyOpacity -composite -strip -quality 90 -define webp:alpha-quality=100 public/brand/hero-conductor-plum-dark.webp
magick .hero-ramp/colour-light.png .hero-ramp/alpha-light.png -alpha off -compose CopyOpacity -composite -strip -quality 90 -define webp:alpha-quality=100 public/brand/hero-conductor-plum-light.webp

rm -rf .hero-ramp
echo "wrote public/brand/hero-conductor-plum-dark.webp public/brand/hero-conductor-plum-light.webp"
