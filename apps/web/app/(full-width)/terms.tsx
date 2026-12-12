import { LegalPage } from '@/components/marketing/legal';
import { pageMeta } from '@/lib/site-config';
import { Link } from 'react-router';

export const meta = () => pageMeta('Terms of Service', 'The terms for using Todus.', '/terms');

export default function TermsOfService() {
  return <LegalPage title="Terms of Service" updated="June 19, 2026" sections={sections} />;
}

const sections = [
  {
    title: 'Overview',
    content: (
      <p>
        Todus is a productivity service for email, calendar, tasks, docs, meetings, and AI
        assistance. These terms apply to the hosted Todus web, iOS, and macOS apps. By using Todus,
        you agree to these terms and to any policies linked from the service.
      </p>
    ),
  },
  {
    title: 'Service Description',
    content: (
      <ul className="ml-4 list-disc space-y-2">
        <li>Todus can connect to third-party accounts such as email and calendar providers.</li>
        <li>Todus can store and sync user-created workspace data across supported clients.</li>
        <li>
          Todus can use AI providers to process prompts and selected workspace data at your
          direction.
        </li>
        <li>Some features may be experimental, limited, unavailable, or changed over time.</li>
      </ul>
    ),
  },
  {
    title: 'User Responsibilities',
    content: (
      <div className="space-y-3">
        <p>Users agree to:</p>
        <ul className="ml-4 list-disc space-y-2">
          <li>Comply with applicable laws and third-party provider terms.</li>
          <li>Keep account credentials secure and promptly report unauthorized access.</li>
          <li>
            Not use Todus for spam, abuse, unlawful content, malware, phishing, or harassment.
          </li>
          <li>Respect privacy, confidentiality, and intellectual property rights.</li>
          <li>Only connect accounts and data you are authorized to use.</li>
        </ul>
      </div>
    ),
  },
  {
    title: 'Connected Services and AI',
    content: (
      <div className="space-y-3">
        <p>
          Todus depends on third-party providers for connected accounts, infrastructure, billing,
          analytics, diagnostics, and AI features.
        </p>
        <ul className="ml-4 list-disc space-y-2">
          <li>Third-party services may be unavailable, rate-limited, or changed without notice.</li>
          <li>AI outputs may be inaccurate and should be reviewed before relying on them.</li>
          <li>
            You are responsible for deciding what data to send to connected services and AI
            features.
          </li>
        </ul>
      </div>
    ),
  },
  {
    title: 'Billing',
    content: (
      <div className="space-y-3">
        <p>
          Todus may offer free and paid plans depending on platform and availability. Paid iOS plan
          changes are offered only when an App Store-compliant purchase flow is available for the
          iOS app.
        </p>
        <ul className="ml-4 list-disc space-y-2">
          <li>Plan limits, pricing, and features may change over time.</li>
          <li>Refunds and cancellations may depend on the payment provider, platform, and law.</li>
          <li>
            Taxes, fees, currency conversion, and payment authorization are handled by payment
            providers.
          </li>
        </ul>
      </div>
    ),
  },
  {
    title: 'Content and Acceptable Use',
    content: (
      <ul className="ml-4 list-disc space-y-2">
        <li>
          You retain rights to your content, subject to the permissions needed to operate Todus.
        </li>
        <li>
          You must not upload, share, or generate unlawful, abusive, infringing, or harmful content.
        </li>
        <li>
          We may restrict, suspend, or remove access to protect users, Todus, providers, or legal
          compliance.
        </li>
      </ul>
    ),
  },
  {
    title: 'Disclaimers and Liability',
    content: (
      <ul className="ml-4 list-disc space-y-2">
        <li>Todus is provided as available and may contain bugs or interruptions.</li>
        <li>
          We do not guarantee that AI outputs, sync results, notifications, or imported data are
          complete or error-free.
        </li>
        <li>
          To the maximum extent permitted by law, Todus is not liable for indirect, incidental,
          special, consequential, or punitive damages.
        </li>
      </ul>
    ),
  },
  {
    title: 'Contact Information',
    content: (
      <div className="space-y-3">
        <p>For questions about these terms:</p>
        <div className="flex flex-col space-y-2">
          <Link to="/contact">Write to us</Link>
          <a href="https://github.com/Ludvig-Hedin/Todus">Open an issue on GitHub</a>
        </div>
      </div>
    ),
  },
];
