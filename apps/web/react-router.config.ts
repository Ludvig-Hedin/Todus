import type { Config } from '@react-router/dev/config';

/**
 * React Router v7 configuration.
 *
 * SEO CRITICAL: `prerender` generates static HTML at build time for public marketing pages.
 * This ensures Google sees real content (not an empty JS shell) without enabling full SSR
 * which would require significant refactoring of the app's auth and data loading patterns.
 *
 * The app still uses `ssr: false` (client-side rendering) for authenticated routes (/mail, /settings).
 * Public pages listed in `prerender` get static HTML output that includes all meta tags,
 * structured data, and visible text content — exactly what search engines need.
 */
export default {
  ssr: false,
  buildDirectory: 'build',
  appDirectory: 'app',
  routeDiscovery: {
    mode: 'initial',
  },
  prerender: [
    '/manifest.webmanifest',
    // Public pages. The site is under construction and noindexed (see root meta
    // and the _headers plugin in vite.config.ts); the old marketing pages were removed on 2026-12-09.
    '/',
    '/terms',
    '/privacy',
  ],
  future: {
    unstable_viteEnvironmentApi: true,
  },
} satisfies Config;
