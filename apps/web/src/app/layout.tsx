import type { Metadata, Viewport } from 'next';
import './globals.css';
import { Providers } from './providers';

export const metadata: Metadata = {
  title: {
    default: 'EdFirst — Learn smarter. Stay accountable.',
    template: '%s · EdFirst',
  },
  description:
    'EdFirst turns lecture videos and PDFs into notes, quizzes and a tutor that answers from your own material — with optional learning commitments you stake on.',
  applicationName: 'EdFirst',
  authors: [{ name: 'EdFirst' }],
  openGraph: {
    title: 'EdFirst — Learn smarter. Stay accountable.',
    description:
      'Upload a lecture. Get an outline, notes and a quiz grounded in it, ask a tutor that cites your own material, and commit to goals you actually meet.',
    siteName: 'EdFirst',
    type: 'website',
  },
};

export const viewport: Viewport = {
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#faf8f5' },
    { media: '(prefers-color-scheme: dark)', color: '#0f131c' },
  ],
  width: 'device-width',
  initialScale: 1,
};

/**
 * Applies the saved theme before first paint.
 *
 * Without this the page renders in the OS theme and then snaps to the chosen
 * one, which is exactly the flash a study app should not have.
 */
const themeScript = `
(function () {
  try {
    var saved = localStorage.getItem('edfirst.theme');
    if (saved === 'dark' || saved === 'light') {
      document.documentElement.setAttribute('data-theme', saved);
    }
  } catch (e) {}
})();
`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap"
        />
      </head>
      <body>
        <a href="#main" className="skip-link">Skip to content</a>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
