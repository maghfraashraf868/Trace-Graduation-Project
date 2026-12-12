/** @type {import('next').NextConfig} */

const fs = require('fs');
const path = require('path');

// Repo-root VERSION file is the single source of truth for the app version.
// Baked into the bundle at build time since the browser has no way to read a
// file off the deployed container's disk; `GET /api/runtime-config` serves it
// to the console, and `useConsoleVersion` is the only thing that reads it.
//
// The fallback is an empty string, not "0.0.0". A build context that does not
// carry the file through (a Dockerfile COPY list out of sync, `next build`
// from an unexpected working directory) has not told us the version, and
// "0.0.0" is a version-shaped answer to a question nobody answered — the
// console rendered it as `v0.0.0` beside a real release. It also made the
// runtime route's own "unknown" branch unreachable, because the substituted
// value was always present. Empty means absent, and absent renders as
// "unknown".
try {
  appVersion = fs.readFileSync(path.resolve(__dirname, "../../VERSION"), "utf8").trim();
} catch {
  console.warn(
    '[next.config.js] Could not read repo-root VERSION file; this build will report its version as unknown',
  );
}

// ─── Server-side rewrite targets ────────────────────────────────────────────
//
// These are the *origin* URLs the Next.js server uses when proxying
// `/api/v1/*`, `/api/v1/contextual/*`, `/ws/*` and `/sse` to downstream
// services. They never reach the browser — only the Node.js process.
//
// Defaults are localhost for `pnpm --filter @aisoc/web dev` outside Docker.
// In the demo Compose stack the `web` service overrides these via env to
// Docker DNS names (`http://api:8000`, `http://agents:8084`,
// `http://realtime:4000`).
// Fusion service exposes /entity-risk/*, /ml/*, /metrics, /health at root.
// We surface those to the browser under the same-origin namespace
// /api/v1/fusion/* so the bundle stays host-agnostic.
//
// deployment), the rewrite is omitted entirely so /api/v1/fusion/* falls
// through to the core API catch-all, which exposes a graceful fusion
// gateway (services/api/app/api/v1/endpoints/fusion.py).
// (GHSA-qf6m-hgwv-65f9) — see the note in rewrites() below.
// Both services are `extras`-profile, so the default points at the published
// host port rather than a compose service name: a developer who started them
// gets a working page, and a deployment that did not start them gets a
// connection error rather than a 404 from the console itself.

const nextConfig = {
  reactStrictMode: true,
  // The rewrites below proxy the console to agents, fusion and the rest, and
  // Next's proxy gives up after 30 s by default. Copilot's own model budget
  // with a labelled template, so on a slow model the proxy always cut the
  // connection first: "socket hang up" and a bare 500 instead of the honest
  // fallback. Long agent calls (investigations, hunts) hit the same wall.
  experimental: {
  },
  transpilePackages: ['@aisoc/ui', '@aisoc/types', '@aisoc/report-card'],
  // pnpm monorepo: anchor Turbopack at the repository root so it can resolve
  // fail in CI with "We couldn't find the Next.js package (next/package.json)".
  turbopack: {
  },
  // Mock data in views uses shapes that diverge from the strict typed API
  // contracts. We rely on per-package type-checks (pnpm --filter <pkg> tsc)
  // for correctness; during the production build we skip Next.js's strict
  // gate so the dev container ships even when mock fixtures lag behind a
  // type change. Real API responses are validated at runtime.
  typescript: {
    ignoreBuildErrors: true,
  },
  // ─── Client-side env (baked into the JS bundle at build time) ────────────
  //
  // Defaults are empty strings, which makes every fetch in `lib/api.ts`
  // emit a same-origin path (e.g. `/api/v1/alerts`). Next.js then proxies
  // those paths to the correct service via the rewrites below. This keeps
  // a single image working on:
  //   - localhost:3000 (developer machine)
  //   - https://tryaisoc.com (Cloudflare Tunnel)
  //   - any reverse-proxy in between
  //
  // Override via build args / docker-compose if you ever want the bundle to
  // call a different origin directly (skipping the Next proxy).
  env: {
    // The canonical tenant seeded by migration 001. This defaulted to the
    // *slug* 'default', which every tenant-scoped caller then sent where a
    // UUID was required — `/api/v1/fusion/entity-risk/queue` declares
    // carries the correct UUID as its own fallback, but this inlining runs
    // first, so that fallback could never be reached and reading it suggested
    // the console was already doing the right thing. Worse, the slug is not a
    // reliable handle either — the demo seed renames tenant ...0001's slug
    // from 'default' to 'demo', so the literal matches neither the id nor the
    // `apps/web/src/lib/api.ts`; a test asserts the two agree.
  },
  // ─── Permanent URL redirects (browser-visible) ───────────────────────────
  //
  // These run *before* rewrites and emit real 308 responses (so search
  // engines update their index, cached links retain SEO value, and
  // share-card crawlers follow the redirect). Use this surface only for
  // *retired* public URLs that still get external traffic — every other
  // route should live under apps/web/src/app/.
  async redirects() {
    return [
      // /signup is intentionally not a page. AiSOC is MIT-licensed and
      // self-hostable, so the public entry point is the interactive
      // demo at /dashboard (anonymous, demo-tenant, no account needed).
      // The /signup URL still appears in cached search results, old
      // blog posts, and a few external decks, so we 308 it to the
      // intended destination instead of letting Next.js render the
      // bare unbranded 404 page. The /waitlist surface is for the
      // managed-instance invite-only beta — a different flow with its
      // own page.
      {
        source: '/signup',
        destination: '/dashboard',
        permanent: true,
      },
    ];
  },

  // ─── Static asset caching ────────────────────────────────────────────────
  //
  // Self-hosted webfonts live in `public/fonts` rather than going through
  // the bundler, because the `<link rel="preload">` tags need a stable URL
  // to name. `public/` is served with `Cache-Control: public, max-age=0`,
  // which would have browsers revalidate ~780 KB of fonts on every visit —
  //
  // Every filename carries a hash of its own bytes (see
  // caching it forever cannot serve a stale face.
  async headers() {
    return [
      {
        source: '/fonts/:file*.woff2',
        headers: [
          {
            key: 'Cache-Control',
            value: 'public, max-age=31536000, immutable',
          },
        ],
      },
    ];
  },

  // ─── Same-origin proxy rules ─────────────────────────────────────────────
  //
  // Order matters: more specific paths (contextual, realtime healthz) must
  // come before the generic `/api/v1/:path*` catch-all so they hit the
  // right downstream service.
  async rewrites() {
    const apiUrl = process.env.API_INTERNAL_URL || process.env.NEXT_PUBLIC_API_URL || 'http://api:8000';
    const agentsUrl = process.env.AGENTS_INTERNAL_URL || process.env.NEXT_PUBLIC_AGENTS_URL || 'http://agents:8084';
    const realtimeUrl = process.env.REALTIME_INTERNAL_URL || process.env.NEXT_PUBLIC_REALTIME_URL || 'http://realtime:4000';
    const fusionUrl = process.env.FUSION_INTERNAL_URL || process.env.NEXT_PUBLIC_FUSION_URL || '';

    const rules = [
      {
        source: '/auth/:path*',
        destination: `${apiUrl}/auth/:path*`,
      },
      {
        source: '/ws/:path*',
        destination: `${realtimeUrl}/ws/:path*`,
      },
      {
        source: '/sse',
        destination: `${realtimeUrl}/sse`,
      },
      {
        source: '/api/v1/realtime/healthz',
        destination: `${realtimeUrl}/healthz`,
      },
      {
        source: '/api/v1/contextual/:path*',
        destination: `${agentsUrl}/api/v1/contextual/:path*`,
      },
      {
        source: '/api/v1/playbooks/:path*',
        destination: `${agentsUrl}/api/v1/playbooks/:path*`,
      },
      {
        source: '/api/v1/playbooks',
        destination: `${agentsUrl}/api/v1/playbooks`,
      },
      {
        source: '/api/v1/hunt/:path*',
        destination: `${agentsUrl}/api/v1/hunt/:path*`,
      },
      {
        source: '/api/v1/hunt',
        destination: `${agentsUrl}/api/v1/hunt`,
      },
      {
        source: '/api/v1/copilot/:path*',
        destination: `${agentsUrl}/api/v1/copilot/:path*`,
      },
      {
        source: '/api/v1/copilot',
        destination: `${agentsUrl}/api/v1/copilot`,
      },
      {
        source: '/api/v1/explain',
        destination: `${agentsUrl}/api/v1/explain`,
      },
      {
        source: '/api/v1/hunts/:path*',
        destination: `${agentsUrl}/api/v1/hunts/:path*`,
      },
      {
        source: '/api/v1/hunts',
        destination: `${agentsUrl}/api/v1/hunts`,
      },
      {
        source: '/api/v1/osquery/:path*',
        destination: `${apiUrl}/api/v1/osquery/:path*`,
      },
    ];

    if (fusionUrl) {
      rules.push({
        source: '/api/v1/fusion/:path*',
        destination: `${fusionUrl}/:path*`,
      });
    }

    rules.push({
      source: '/api/v1/:path*',
      destination: `${apiUrl}/api/v1/:path*`,
    });

    return rules;
  },
};

module.exports = nextConfig;
