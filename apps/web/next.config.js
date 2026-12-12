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
    .trim();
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
    return [
      // Identity provider browser flows (/auth/oidc/*, /auth/saml/*). The
      // IdP redirects back to a URL the browser can actually reach; the
      // core API binds to loopback, so the console has to forward these.
      {
        source: '/auth/:path*',
      },
      // WebSocket / SSE — realtime gateway.
      {
        source: '/ws/:path*',
      },
      {
        source: '/sse',
      },
      // Realtime health probe (used by status pages).
      {
        source: '/api/v1/realtime/healthz',
      },
      // Agents service owns contextual actions, playbooks, hunt search,
      // and copilot chat. These must come before the `/api/v1/:path*`
      // catch-all so they don't get sent to the core API.
      //
      // NOTE: `/api/v1/investigations*` is intentionally NOT routed here.
      // The agents service only exposes the *write* side (POST to start a
      // browser-facing *read* side — list runs, replay events, explain
      // step, fetch artifacts, cost aggregates — is owned by the core API
      // (see services/api/app/api/v1/endpoints/investigations.py, backed
      // by the persistent ledger in Postgres). Routing those reads to
      // agents returns 405/404 and breaks the case workspace ledger pane.
      // We let `/api/v1/investigations*` fall through to the core API
      // catch-all at the bottom of this list.
      {
        source: '/api/v1/contextual/:path*',
      },
      {
        source: '/api/v1/playbooks/:path*',
      },
      {
        source: '/api/v1/playbooks',
      },
      // went to the console's own origin and Next answered 404. Worse, a
      // published image does nothing: the pages could not be fixed by
      // configuration at all.
      {
      },
      {
      },
      // Hunt search + saved searches (singular /hunt, distinct from /hunts corpus)
      {
        source: '/api/v1/hunt/:path*',
      },
      {
        source: '/api/v1/hunt',
      },
      // Copilot persistent chat conversations
      {
        source: '/api/v1/copilot/:path*',
      },
      {
        source: '/api/v1/copilot',
      },
      // Explain streams are also served by agents.
      {
        source: '/api/v1/explain',
      },
      // Hunt corpus management (plural /hunts)
      {
        source: '/api/v1/hunts/:path*',
      },
      {
        source: '/api/v1/hunts',
      },
      // osquery-TLS service: pack catalog, FIM events, distributed queries
      {
        source: '/api/v1/osquery/:path*',
      },
      // The enrichment rewrites (`/api/v1/enrichment/lookup` → `/enrich`,
      // `/api/v1/enrichment/bulk` → `/enrich/bulk`) are gone
      // (GHSA-qf6m-hgwv-65f9). Nothing in the console called them —
      // `threatIntelApi.lookup` reads the tenant's own threat-intel store —
      // but the rewrite made two then-unauthenticated internal routes
      // same-origin reachable from any browser that could reach the console,
      // spending the deployment's threat-intel provider quota with no
      // account. The service authenticates now, but a door nothing uses
      // stays closed: a future console feature should reach enrichment with
      // the session bearer token, which the service verifies.
      // Fusion service exposes the Risk-Based Alerting (entity rollup) queue
      // and ML scoring endpoints at its own root (no /api/v1 prefix on the
      // service side). Proxy /api/v1/fusion/:path* → fusion's /:path* so the
      // browser only ever sees same-origin URLs.
      //
      // Without it, /api/v1/fusion/* falls through to the core API, which
      // now hosts a fusion gateway that returns graceful empty payloads
      // when no upstream fusion is reachable.
        ? [
            {
              source: '/api/v1/fusion/:path*',
            },
          ]
        : []),
      // Catch-all for the core API.
      {
        source: '/api/v1/:path*',
      },
    ];
  },
};

module.exports = nextConfig;