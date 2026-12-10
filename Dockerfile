# OrchestKit Docs MCP server (stdio) — used by MCP registries (e.g. Glama) to
# boot the server and run introspection checks, and by anyone preferring a
# containerized stdio MCP client over the hosted Streamable HTTP endpoint at
# https://orchestkit.dev/api/mcp.
#
#   docker build -t orchestkit-docs-mcp .
#   docker run -i --rm orchestkit-docs-mcp
#
# Tool listing works offline; tool calls fetch from the public docs API.

# Digest-pinned (Scorecard Pinned-Dependencies; alerts #204/#206). The digests are
# multi-arch manifest LISTS (amd64 and arm64), so the one pin that release.yml
# pushes covers both. Kept in step with .nvmrc and the root package.json engines
# range; the docker ecosystem in .github/dependabot.yml bumps them (#3477). To
# refresh manually:
#   docker buildx imagetools inspect node:24-alpine
#   docker buildx imagetools inspect oven/bun:1.4.5-alpine
#
# Bun move, step 4 part b. Bun is the INSTALLER only. Stage 1 installs from the
# frozen bun.lock, stage 2 builds the bundle with node, stage 3 is the runtime.
# Stages 1 and 2 run on $BUILDPLATFORM: the release job builds arm64 under QEMU
# and an emulated bun or esbuild is slow and fragile; the output is one plain JS
# file, so it does not depend on the target arch. The Bun tag must equal ci.yml
# bun-version and renovate.json constraints.bun (tests/ci/test-dockerfile-bun-stage.sh).
FROM --platform=$BUILDPLATFORM oven/bun:1.4.5-alpine@sha256:da816670775f4c2b4e990b6b1847cf5540dcdc721a42033dd331ce7a88ba6a3b AS deps
USER bun
WORKDIR /home/bun
COPY --chown=bun:bun src/mcp-server/package.json src/mcp-server/bun.lock ./
RUN bun install --frozen-lockfile --ignore-scripts

FROM --platform=$BUILDPLATFORM node:24-alpine@sha256:06d7adf3e0ef61a13f1d28682726366f97a15aa1888c934d3ecec86c33918b53 AS build
USER node
WORKDIR /home/node
COPY --chown=node:node --from=deps /home/bun/node_modules ./node_modules
COPY --chown=node:node src/mcp-server/package.json src/mcp-server/tsconfig.json src/mcp-server/esbuild.config.mjs ./
COPY --chown=node:node src/mcp-server/src ./src
RUN npm run build

FROM node:24-alpine@sha256:06d7adf3e0ef61a13f1d28682726366f97a15aa1888c934d3ecec86c33918b53
# MCP registry ownership validation, must match server.json "name"
LABEL io.modelcontextprotocol.server.name="io.github.yonatangross/orchestkit"
# Auto-links the GHCR package to this repo (grants Actions GITHUB_TOKEN write
# access to the package and surfaces the repo README on the package page).
LABEL org.opencontainers.image.source="https://github.com/yonatangross/orchestkit"
LABEL org.opencontainers.image.description="OrchestKit Docs MCP server (stdio) — docs search + Markdown fetch. linux/amd64 + linux/arm64."
ENV NODE_ENV=production
WORKDIR /app
# Root-owned: the server only reads its entrypoint, so the runtime user (node)
# must not be able to overwrite it. WORKDIR /app is root-owned too.
COPY --chown=0:0 --from=build /home/node/dist/docs-server.mjs ./docs-server.mjs
USER node
ENTRYPOINT ["node", "/app/docs-server.mjs"]
