import { APP_NAME } from '@/lib/branding';

/**
 * Central SEO configuration for the Todus web app.
 * All meta tags, Open Graph, Twitter Cards, and structured data are driven from here.
 * Update this file when changing branding, descriptions, or keyword targets.
 */

const TITLE = 'Todus — Email, calendar and tasks';
const DESCRIPTION =
  'Todus brings email, calendar and tasks into one app. It is under construction and in private beta, invite only. The code is open source.';

const APP_URL = import.meta.env.VITE_PUBLIC_APP_URL || 'https://todus.app';

export const siteConfig = {
  title: TITLE,
  description: DESCRIPTION,
  icons: {
    icon: '/favicon.ico',
  },
  applicationName: APP_NAME,
  creator: 'Todus',

  /** Open Graph tags for social sharing (Facebook, LinkedIn, etc.) */
  openGraph: {
    title: TITLE,
    description: DESCRIPTION,
    siteName: APP_NAME,
    images: [
      {
        url: `${APP_URL}/og.png`,
        width: 1200,
        height: 630,
        alt: 'Todus — private beta',
      },
    ],
  },

  /** Twitter/X Card tags */
  twitter: {
    card: 'summary_large_image' as const,
    title: TITLE,
    description: DESCRIPTION,
    image: `${APP_URL}/og.png`,
    // site: '@todus_app', // Uncomment when Twitter/X account is set up
  },

  category: 'Email Client',

  alternates: {
    canonical: APP_URL,
  },

  /** Brand only while the site is under construction and not indexed. */
  keywords: ['Todus', 'open source email client'],

  /**
   * JSON-LD structured data for rich search results.
   * Rendered as a <script type="application/ld+json"> in root.tsx.
   */
  structuredData: {
    organization: {
      '@context': 'https://schema.org',
      '@type': 'Organization',
      name: 'Todus',
      url: APP_URL,
      logo: `${APP_URL}/brand-logo.png`,
      description: DESCRIPTION,
      foundingDate: '2024',
      sameAs: [
        'https://github.com/Ludvig-Hedin/Todus',
        // 'https://twitter.com/todus_app', // Uncomment when live
        // 'https://linkedin.com/company/todus', // Uncomment when live
      ],
    },
    softwareApplication: {
      '@context': 'https://schema.org',
      '@type': 'SoftwareApplication',
      name: 'Todus',
      description: DESCRIPTION,
      url: APP_URL,
      applicationCategory: 'BusinessApplication',
      operatingSystem: 'Web, iOS, macOS',
    },
  },
};
