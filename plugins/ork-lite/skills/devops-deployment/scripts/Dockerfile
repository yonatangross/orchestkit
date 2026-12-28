# Multi-stage build for Node.js application
#
# Base image note: every FROM is pinned by digest (the tag stays for readers), so
# the build is reproducible and passes the OpenSSF Scorecard Pinned-Dependencies
# check. A digest pin freezes the base layer, so it can never pick up an upstream
# security patch by itself: treat it as a dependency and refresh it deliberately
# (renovate or dependabot, or a scheduled bump), never set-and-forget. To refresh:
#   docker buildx imagetools inspect node:24-alpine   # copy the top-level Digest
# then replace the digest on all three FROM lines.
#
# Stage 1: Dependencies
FROM node:24-alpine@sha256:c20202e30389495313c0525dea9595a486ff2b09dda6bdf40bf95706e2498a54 AS deps
WORKDIR /app

# Copy package files
COPY package.json package-lock.json ./

# Install dependencies (production only)
RUN npm ci --only=production

# Stage 2: Build
FROM node:24-alpine@sha256:c20202e30389495313c0525dea9595a486ff2b09dda6bdf40bf95706e2498a54 AS builder
WORKDIR /app

# Copy all package files
COPY package.json package-lock.json ./
RUN npm ci

# Copy source code
COPY . .

# Build application
RUN npm run build

# Stage 3: Production
FROM node:24-alpine@sha256:c20202e30389495313c0525dea9595a486ff2b09dda6bdf40bf95706e2498a54 AS runner
WORKDIR /app

# Create non-root user
RUN addgroup --system --gid 1001 nodejs && \
    adduser --system --uid 1001 appuser

# Copy built artifacts
COPY --from=deps /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/package.json ./

# Set ownership
RUN chown -R appuser:nodejs /app
USER appuser

# Expose port
EXPOSE 3000

# Health check
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:3000/health || exit 1

# Start application
CMD ["node", "dist/main.js"]
