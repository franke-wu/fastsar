'use client'

import { usePathname } from 'next/navigation'
import { SiteHeader } from '@/components/layout/site-header'
import { SiteFooter } from '@/components/layout/site-footer'
import { cn } from '@/lib/utils'

export function AppFrame({ children }: Readonly<{ children: React.ReactNode }>) {
  const isHome = usePathname() === '/'
  return (
    <div className={cn('flex flex-col', isHome ? 'min-h-screen' : 'h-screen overflow-hidden')}>
      <SiteHeader />
      <main className={cn('flex-1', !isHome && 'min-h-0 overflow-hidden')}>{children}</main>
      <SiteFooter />
    </div>
  )
}
