import type { Metadata } from 'next';
import './globals.css';
import { Analytics } from '@vercel/analytics/next';
import { Providers } from './providers';
import { ChatProvider } from './lib/chat-store';
import Footer from 'components/Footer';
import { Toaster } from '../components/ui/toaster';
import RootNav from 'components/navigation/RootNav';
import SiteChrome from 'components/navigation/SiteChrome';

export const metadata: Metadata = {
  title: 'appq.online - Your All-in-One SaaS Platform',
  description: 'A comprehensive SaaS platform offering multiple applications',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="font-sans min-h-screen flex flex-col">
        <Providers>
          <ChatProvider>
            <SiteChrome nav={<RootNav />} footer={<Footer />}>
              {children}
            </SiteChrome>
            <Toaster />
          </ChatProvider>
        </Providers>
        <Analytics />
      </body>
    </html>
  );
}
