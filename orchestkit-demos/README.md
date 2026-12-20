# OrchestKit Demo Videos

Authentic Claude Code CLI demo recordings for marketplace promotion.

## Approach

We use **VHS** (by Charmbracelet) to record terminal sessions that faithfully reproduce the real Claude Code CLI experience. No fake UIs - users see exactly what they'll get.

## Structure

```
orchestkit-demos/
├── scripts/
│   ├── demo-showcase.sh       # 30-second command showcase
│   └── demo-install.sh        # Marketplace install
├── tapes/
│   ├── showcase.tape          # Records public/showcase.mp4
│   └── install.tape           # Records output/install-demo.mp4
└── public/
    └── *.mp4                  # Committed recordings
```

## Generate a Demo

Run from `orchestkit-demos/`:

```bash
vhs tapes/showcase.tape
vhs tapes/install.tape && cp output/install-demo.mp4 public/
```

## Customization

### Edit Simulator Output
Modify `scripts/demo-showcase.sh` or `scripts/demo-install.sh` to change:
- Terminal colors
- Output text and timing
- Demo content

### Edit Recording Settings
Modify `.tape` files to change:
- Terminal size (`Set Width/Height`)
- Font (`Set FontFamily/FontSize`)
- Theme (`Set Theme`)
- Duration (`Sleep`)

## Requirements

- VHS: `brew install charmbracelet/tap/vhs`
- JetBrains Mono font (for faithful rendering)

## Why This Approach?

1. **Authentic**: Shows real CLI styling, no fake UIs
2. **Reproducible**: Scripted demos can be regenerated anytime
3. **Controllable**: Timing and content are deterministic
4. **Honest**: Users see exactly what they'll experience

## Alternative: Remotion Components

The `src/components/` directory contains Remotion components if you prefer React-based video generation:
- `StyledDemo.tsx` - CSS-styled terminal boxes
- `RichDemo.tsx` - ASCII art version (deprecated - rendering issues)

Run with `npm run dev` to preview in Remotion Studio.
