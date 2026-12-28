---
title: Deploy edge workers with V8 isolate runtime constraints and fallback handling
impact: HIGH
impactDescription: "Workers can read bundled modules with Node.js compatibility, but writing to the bundle fails at runtime"
tags: edge, cloudflare-workers, vercel-edge, deno-deploy, v8-isolates
---

## Edge Workers & Runtime

Deploy code to Cloudflare Workers, Vercel Edge, or Deno Deploy with correct runtime constraints and platform-specific patterns.

**Incorrect on Cloudflare Workers with Node.js compatibility enabled**

With `nodejs_compat` and a compatibility date of 2025-09-01 or later, `node:fs` can read bundled modules. The [virtual filesystem](https://developers.cloudflare.com/workers/runtime-apis/nodejs/fs/) keeps `/bundle` read-only.

```typescript
import { writeFileSync } from 'node:fs';

export default {
  fetch() {
    writeFileSync('/bundle/config.json', '{}'); // Fails even with nodejs_compat.
    return new Response('Saved');
  }
};
```

**Correct for request-local scratch files**

```typescript
import { writeFileSync } from 'node:fs';

export default {
  fetch() {
    writeFileSync('/tmp/config.json', '{}');
    return new Response('Temporary file created');
  }
};
```

**Next.js 16 request routing**

[Proxy](https://nextjs.org/docs/app/api-reference/file-conventions/proxy) defaults to Node.js. Keep authorization checks in the application too.

```typescript
// proxy.ts
import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

export const config = { matcher: ['/dashboard/:path*'] };

export function proxy(request: NextRequest) {
  const token = request.cookies.get('session');
  if (!token) {
    return NextResponse.redirect(new URL('/login', request.url));
  }
  // A/B testing via cookie
  const bucket = request.cookies.get('ab-bucket')?.value || 'control';
  return NextResponse.rewrite(new URL(`/${bucket}${request.nextUrl.pathname}`, request.url));
}
```

**Key rules:**
- Check each runtime and compatibility date before importing Node.js modules
- Available: `fetch`, `Request`, `Response`, `crypto.subtle`, `TextEncoder`, streams
- Cloudflare caps each Worker at [64 MiB uncompressed](https://developers.cloudflare.com/workers/platform/limits/#worker-size). Keep bundles small for faster startup.
- Use KV (Cloudflare) or Edge Config (Vercel) for distributed state
- Use Durable Objects for strong consistency when needed
