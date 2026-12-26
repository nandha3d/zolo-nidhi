import type { NextConfig } from "next";

const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? '').replace(/\/+$/, '');
const cspApiUrl = API_URL ? ` ${API_URL}` : '';

function normalizeBasePath(value: string | undefined): string {
  const raw = (value ?? '').trim();
  if (!raw || raw === '/') return '';
  return `/${raw.replace(/^\/+|\/+$/g, '')}`;
}

const PUBLIC_BASE_PATH = normalizeBasePath(process.env.NEXT_PUBLIC_BASE_PATH);

// Supabase auth runs in the browser (OAuth code exchange, magic-link send), so
// its origin must be allowed in connect-src or the CSP blocks every call.
const SUPABASE_URL = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? '').replace(/\/+$/, '');
const cspSupabase = SUPABASE_URL ? ` ${SUPABASE_URL} wss://${SUPABASE_URL.replace(/^https?:\/\//, '')}` : '';
const FIREBASE_AUTH_DOMAIN = (process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN ?? '').trim();
const cspFirebaseFrame = FIREBASE_AUTH_DOMAIN && !FIREBASE_AUTH_DOMAIN.endsWith('.firebaseapp.com')
  ? ` https://${FIREBASE_AUTH_DOMAIN}`
  : '';

const securityHeaders = [
  // HSTS (ignored by browsers over plain http, so harmless in local dev). No
  // includeSubDomains: other zolofunds.com hosts (mail/ftp) are not all HTTPS.
  { key: 'Strict-Transport-Security', value: 'max-age=31536000' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(self), microphone=(), geolocation=(self)' },
  {
    key: 'Content-Security-Policy',
    value: [
      "default-src 'self'",
      // unpkg.com: Leaflet (route-tracker live map) is loaded from CDN at runtime
      // checkout.razorpay.com: Razorpay Standard Checkout (/subscribe, NACH authorisation)
      // apis.google.com: Firebase Google Auth popup/redirect helper scripts
      "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://unpkg.com https://checkout.razorpay.com https://apis.google.com",
      "frame-src 'self' blob: https://api.razorpay.com https://checkout.razorpay.com https://*.firebaseapp.com" + cspFirebaseFrame,
      "object-src 'self' blob: data:",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://unpkg.com",
      // OpenStreetMap tiles + Leaflet marker sprites for the live map
      `img-src 'self' data: blob: https://*.tile.openstreetmap.org https://unpkg.com https://*.razorpay.com${cspApiUrl}`,
      "media-src 'self' blob: data:",
      "font-src 'self' https://fonts.gstatic.com",
      `connect-src 'self'${cspApiUrl}${cspSupabase} https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://www.googleapis.com https://lumberjack.razorpay.com https://api.razorpay.com`,
      "frame-ancestors 'none'",
    ].join('; '),
  },
];

const noStoreHeaders = [
  { key: 'Cache-Control', value: 'no-store, no-cache, must-revalidate, proxy-revalidate' },
  { key: 'Pragma', value: 'no-cache' },
  { key: 'Expires', value: '0' },
];

const nextConfig: NextConfig = {
  ...(process.env.NEXT_DIST_DIR ? { distDir: process.env.NEXT_DIST_DIR } : {}),
  ...(PUBLIC_BASE_PATH ? { basePath: PUBLIC_BASE_PATH } : {}),
  output: 'standalone',
  // ExcelJS reads local streams. Load unzipper's optional S3 adapter only when invoked.
  serverExternalPackages: ['unzipper'],
  compress: true,
  allowedDevOrigins: [
    '127.0.0.1',
    '127.0.0.1:3000',
    '127.0.0.1:3100',
    '127.0.0.1:5170',
    '127.0.0.1:5171',
    'lvh.me',
    '*.lvh.me',
    'localhost:3000',
    'localhost:3001',
    'localhost:3100',
    'zolofunds.test',
    '*.zolofunds.test',
    'nidhi.test',
    '*.nidhi.test',
    'nidhicare.test',
    '*.nidhicare.test',
  ],
  typescript: {
    tsconfigPath: process.env.NEXT_TEST_TSCONFIG,
    // Type errors fail the build cleanly in tsc/CI (`npx tsc --noEmit`). When
    // deploying onto a memory-constrained 4GB VPS after CI already passed `tsc`,
    // `SKIP_NEXT_TYPECHECK=1` prevents duplicate TypeScript heap OOM (exit 137).
    ignoreBuildErrors: process.env.SKIP_NEXT_TYPECHECK === '1',
  },
  turbopack: {
    root: process.cwd(),
  },
  experimental: {
    // Isolated browser tests start and stop their own server. A mid-request restart
    // can interrupt the download of a page chunk before the client hydrates.
    ...(process.env.NEXT_TEST_TSCONFIG
      ? { webpackMemoryOptimizations: true, devMemoryThresholdRestart: false }
      : {}),
    serverActions: {
      // Forms post camera photos and PDF documents inline. Images are shrunk
      // client-side first (lib/imageCompression.ts), but PDFs cannot be, so this
      // keeps headroom. Exceeding the limit is NOT a normal 413 — Next raises it
      // as an uncaught exception that takes the whole server process down, so
      // the limit must sit comfortably above real payloads.
      bodySizeLimit: '15mb',
    },
  },
  images: {
    formats: ['image/avif', 'image/webp'],
    minimumCacheTTL: 86400,
    deviceSizes: [640, 750, 828, 1080, 1200],
    remotePatterns: [
      ...(API_URL
        ? [{
            protocol: new URL(API_URL).protocol.replace(':', '') as 'http' | 'https',
            hostname: new URL(API_URL).hostname,
            port: new URL(API_URL).port,
            pathname: '/api/files/**',
          }]
        : [{
            protocol: 'http' as const,
            hostname: 'localhost',
            port: '3001',
            pathname: '/api/files/**',
          }]
      ),
    ],
  },
  async headers() {
    return [
      {
        source: '/login',
        headers: [...securityHeaders, ...noStoreHeaders],
      },
      // Authenticated API responses: private (per-user), short TTL so proxies
      // never cache sensitive data but browsers can reuse within 30s.
      {
        source: '/api/:path*',
        headers: [
          { key: 'Cache-Control', value: 'private, max-age=30, stale-while-revalidate=60' },
        ],
      },
      // Static public assets (fonts, images). Filenames never change without a
      // rename, so cache hard — this also makes them edge-cacheable when a CDN
      // (e.g. Cloudflare) sits in front. Without this they were served through
      // Node with no cache header at all on every page view.
      {
        source: '/fonts/:path*',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=31536000, immutable' },
        ],
      },
      {
        source: '/assets/:path*',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=31536000, immutable' },
        ],
      },
      {
        source: '/(.*)',
        headers: securityHeaders,
      },
      // Allow same-origin PDF preview iframes (`?inline=1`) on report & statutory endpoints
      ...[
        '/api/chits/:id/auctions/:auctionId/report',
        '/api/v1/chits/:id/auctions/:auctionId/report',
        '/api/borrower/chits/:id/auctions/:auctionId/report',
        '/api/v1/borrower/chits/:id/auctions/:auctionId/report',
        '/api/chits/:id/statutory',
        '/api/nidhi/customer/regulatory',
      ].map((source) => ({
        source,
        headers: [
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
          {
            key: 'Content-Security-Policy',
            value: "default-src 'self'; object-src 'self' blob: data:; frame-ancestors 'self'",
          },
        ],
      })),
    ];
  },
};

export default nextConfig;
