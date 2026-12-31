import type { Metadata } from 'next'
import './globals.css'
import { AppFrame } from '@/components/layout/app-frame'

export const metadata: Metadata = {
  title: {
    default: 'Fast SAR — Free Online AUTOSAR Tool',
    template: '%s · Fast SAR',
  },
  description:
    'For learning AUTOSAR methodology and design ideas only. Commercial product use is prohibited.',
  icons: {
    icon: '/logo.png',
    shortcut: '/logo.png',
    apple: '/logo.png',
  },
}

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=IBM+Plex+Mono:wght@400;500;600&family=Noto+Sans+SC:wght@400;500;700&display=swap"
        />
      </head>
      <body className="font-sans antialiased">
        <AppFrame>{children}</AppFrame>
      </body>
    </html>
  )
}
