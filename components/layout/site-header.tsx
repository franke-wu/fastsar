'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { Cpu, Github, Mail } from 'lucide-react'
import { ConfigUiLogo, SwcEditorLogo } from '@/components/brand/tool-logos'
import { authorAvatar, authorEmail, authorName, githubUrl } from '@/lib/site'
import { cn } from '@/lib/utils'

const tools = [
  { href: '/tools/yaml-editor', label: 'SWC Editor', logo: SwcEditorLogo },
  { href: '/tools/config-ui', label: 'Config UI', logo: ConfigUiLogo },
]

export function SiteHeader() {
  const pathname = usePathname()
  return (
    <header className="sticky top-0 z-40 w-full text-slate-100">
      <div className="relative overflow-hidden border-b border-white/[0.07] bg-[linear-gradient(180deg,#162b49_0%,#0f2038_58%,#0b1729_100%)] shadow-[0_20px_44px_-30px_rgba(2,6,23,0.95)]">
        {/* Ambient glows and a fine accent hairline along the bottom edge */}
        <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(620px_130px_at_12%_-20%,rgba(56,189,248,0.20),transparent_70%),radial-gradient(560px_130px_at_88%_-30%,rgba(129,140,248,0.18),transparent_72%)]" />
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-px bg-gradient-to-r from-transparent via-sky-300/45 to-transparent" />

        <div className="relative flex h-14 w-full items-center gap-2.5 px-3 sm:h-[58px] sm:gap-4 sm:px-6">
          <Link
            href="/"
            className="group flex shrink-0 items-center gap-2.5 rounded-xl py-1 pr-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60"
            aria-label="Fast SAR home"
          >
            <span className="relative flex h-9 w-9 items-center justify-center overflow-hidden rounded-[11px] bg-gradient-to-br from-sky-400 via-sky-500 to-indigo-600 text-white shadow-[0_8px_20px_-8px_rgba(56,189,248,0.9)] ring-1 ring-inset ring-white/25 transition-transform duration-200 group-hover:scale-[1.04]">
              <span className="absolute inset-x-0 top-0 h-1/2 bg-gradient-to-b from-white/30 to-transparent" />
              <Cpu className="relative h-[18px] w-[18px]" />
            </span>
            <span className="flex flex-col leading-none">
              <span className="text-[15.5px] font-bold tracking-[-0.01em] text-white">Fast SAR</span>
              <span className="mt-[5px] font-mono text-[8.5px] font-medium uppercase tracking-[0.22em] text-sky-200/60">
                AUTOSAR Tool
              </span>
            </span>
          </Link>

          <span className="hidden h-7 w-px bg-gradient-to-b from-transparent via-white/15 to-transparent sm:block" />

          <nav
            aria-label="Tools"
            className="flex min-w-0 items-center gap-1 rounded-[13px] border border-white/[0.07] bg-[#071322]/60 p-1 shadow-[inset_0_1px_3px_rgba(0,0,0,0.42)] backdrop-blur-sm"
          >
            {tools.map(({ href, label, logo: Logo }) => {
              const active = pathname === href || pathname.startsWith(`${href}/`)
              return (
                <Link
                  key={href}
                  href={href}
                  aria-current={active ? 'page' : undefined}
                  className={cn(
                    'inline-flex h-8 items-center gap-1.5 rounded-[9px] px-2.5 text-[12px] font-medium tracking-tight transition-all duration-150 sm:px-3.5',
                    active
                      ? 'bg-gradient-to-b from-white to-[#edf3fb] text-slate-900 shadow-[0_8px_18px_-10px_rgba(2,6,23,0.95),inset_0_1px_0_rgba(255,255,255,0.95)] ring-1 ring-white/60'
                      : 'text-slate-300/85 hover:bg-white/[0.06] hover:text-white',
                  )}
                >
                  <Logo className="h-4 w-4" />
                  <span className="whitespace-nowrap">{label}</span>
                </Link>
              )
            })}
          </nav>

          <div className="ml-auto flex shrink-0 items-center gap-1.5 sm:gap-2">
            <span className="hidden h-8 items-center gap-2 rounded-full border border-emerald-300/15 bg-emerald-400/[0.07] px-3 font-mono text-[10px] tracking-tight text-emerald-50/85 lg:inline-flex">
              <span className="relative flex h-1.5 w-1.5">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400/70" />
                <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]" />
              </span>
              Local
              <span className="h-3 w-px bg-emerald-200/20" />
              <span className="text-emerald-100/70">Learning only</span>
            </span>

            <span className="hidden h-5 w-px bg-white/10 lg:block" />

            <a
              href={`mailto:${authorEmail}`}
              aria-label={`Email ${authorName}: ${authorEmail}`}
              title={`${authorName} · ${authorEmail}`}
              className="hidden h-8 w-8 items-center justify-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-0 font-mono text-[10px] text-slate-300 transition-colors hover:border-sky-300/30 hover:bg-white/[0.09] hover:text-white sm:inline-flex xl:w-auto xl:justify-start xl:px-3"
            >
              <Mail className="h-3.5 w-3.5 text-sky-300/80" />
              <span className="hidden xl:inline">{authorEmail}</span>
            </a>

            <a
              href={githubUrl}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`${authorName} on GitHub`}
              title={`${authorName} · GitHub`}
              className="group relative inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-white/15 bg-white/[0.05] p-0.5 transition-colors hover:border-sky-300/50 hover:bg-white/10"
            >
              {/* Author logo, using the GitHub avatar */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={authorAvatar}
                alt={`${authorName} GitHub avatar`}
                width={28}
                height={28}
                className="h-7 w-7 rounded-full object-cover ring-1 ring-white/20"
              />
              <span className="absolute -bottom-0.5 -right-0.5 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-[#0f2038] text-slate-200 ring-1 ring-white/20 transition-colors group-hover:bg-sky-500 group-hover:text-white">
                <Github className="h-2.5 w-2.5" />
              </span>
            </a>
          </div>
        </div>
      </div>
    </header>
  )
}
