import { cn } from '@/lib/utils'

interface ToolLogoProps {
  className?: string
}

/**
 * SWC Editor logo — a three-node component hierarchy (parent node branching
 * to two children) on a sky-to-blue tile.
 */
export function SwcEditorLogo({ className }: ToolLogoProps) {
  return (
    <svg viewBox="0 0 32 32" className={cn('h-6 w-6 shrink-0', className)} aria-hidden="true">
      <defs>
        <linearGradient id="fastsar-swc-logo" x1="4" y1="2" x2="28" y2="30" gradientUnits="userSpaceOnUse">
          <stop stopColor="#38bdf8" />
          <stop offset="1" stopColor="#2563eb" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="8" fill="url(#fastsar-swc-logo)" />
      <rect x="0.5" y="0.5" width="31" height="31" rx="7.5" fill="none" stroke="#ffffff" strokeOpacity="0.2" />
      <rect x="9" y="6" width="14" height="7" rx="2.2" fill="#ffffff" />
      <path d="M16 13v2.6" stroke="#ffffff" strokeWidth="1.6" strokeLinecap="round" />
      <path
        d="M10.5 18.4v-1.1c0-1 .8-1.7 1.8-1.7h7.4c1 0 1.8.7 1.8 1.7v1.1"
        fill="none"
        stroke="#ffffff"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
      <rect x="5.5" y="18.4" width="10" height="7" rx="2.2" fill="#ffffff" />
      <rect x="16.5" y="18.4" width="10" height="7" rx="2.2" fill="#ffffff" />
    </svg>
  )
}

/**
 * Config UI logo — three adjustment sliders on a teal tile.
 */
export function ConfigUiLogo({ className }: ToolLogoProps) {
  return (
    <svg viewBox="0 0 32 32" className={cn('h-6 w-6 shrink-0', className)} aria-hidden="true">
      <defs>
        <linearGradient id="fastsar-config-logo" x1="4" y1="2" x2="28" y2="30" gradientUnits="userSpaceOnUse">
          <stop stopColor="#2dd4bf" />
          <stop offset="1" stopColor="#0d9488" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="8" fill="url(#fastsar-config-logo)" />
      <rect x="0.5" y="0.5" width="31" height="31" rx="7.5" fill="none" stroke="#ffffff" strokeOpacity="0.2" />
      <path
        d="M8 10h16M8 16h16M8 22h16"
        stroke="#ffffff"
        strokeOpacity="0.5"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
      <circle cx="13" cy="10" r="2.7" fill="#ffffff" />
      <circle cx="20.5" cy="16" r="2.7" fill="#ffffff" />
      <circle cx="11.5" cy="22" r="2.7" fill="#ffffff" />
    </svg>
  )
}
