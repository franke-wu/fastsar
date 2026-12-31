import { Github, Mail } from 'lucide-react'
import { authorEmail, authorName, githubUrl } from '@/lib/site'

export function SiteFooter() {
  return (
    <footer className="relative shrink-0 border-t border-white/[0.06] bg-[#0b1729] px-4 py-2 text-slate-400">
      <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-white/10 to-transparent" />
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
        <p className="flex items-center gap-2">
          <span className="inline-flex h-4 w-4 items-center justify-center rounded bg-gradient-to-br from-sky-400 to-indigo-500 text-white">
            <svg viewBox="0 0 12 12" className="h-2.5 w-2.5" aria-hidden="true">
              <path d="M2 2.5h8M6 2.5v7M3.5 6h5M3.5 9.5h5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" fill="none" />
            </svg>
          </span>
          <span>
            © {new Date().getFullYear()} Fast SAR · Author: {authorName} · Learning AUTOSAR methodology only, no
            commercial product use
          </span>
        </p>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <a
            href={`mailto:${authorEmail}`}
            className="inline-flex items-center gap-1.5 text-slate-400 transition-colors hover:text-sky-200"
            title={`Email ${authorName}`}
          >
            <Mail className="h-3.5 w-3.5" />
            {authorEmail}
          </a>
          <a
            href={githubUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 text-slate-400 transition-colors hover:text-sky-200"
          >
            {/* Author logo from GitHub avatar */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/author-avatar.png"
              alt={`${authorName} GitHub avatar`}
              width={16}
              height={16}
              className="h-4 w-4 rounded-full object-cover ring-1 ring-white/20"
            />
            {githubUrl}
          </a>
        </div>
      </div>
    </footer>
  )
}
