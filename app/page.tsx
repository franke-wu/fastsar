import type { Metadata } from 'next'
import Link from 'next/link'
import {
  AlertTriangle, ArrowRight, Check, ChevronDown, Code2, Layers,
  LockKeyhole, Zap,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ConfigUiLogo, SwcEditorLogo } from '@/components/brand/tool-logos'
import { githubUrl } from '@/lib/site'

export const metadata: Metadata = {
  title: 'Free Online AUTOSAR Tool',
  description:
    'A free online AUTOSAR tool for learning AUTOSAR methodology and design ideas through SWC YAML editing and schema-driven Config UI editing. For learning only; commercial product use is prohibited.',
}

const tools = [
  {
    logo: SwcEditorLogo,
    tag: 'SWC Editor',
    title: 'Edit SWC YAML with full class awareness',
    description:
      'Work on tagged AUTOSAR SWC YAML with class-driven attribute completion, cross-file reference resolution, and ARXML import / export.',
    href: '/tools/yaml-editor',
    cta: 'Open SWC Editor',
    features: [
      'Tag-aware YAML editing with &Class completion',
      'Cross-file references with rename propagation',
      '1516 AUTOSAR classes loaded on demand',
      'ARXML import / export round-trip',
    ],
  },
  {
    logo: ConfigUiLogo,
    tag: 'Config UI Editor',
    title: 'Configure ECU components through a live tree',
    description:
      'Load AUTOSAR ECU module schemas and edit configuration values in a structured tree with references, Hex / Dec formats and project export.',
    href: '/tools/config-ui',
    cta: 'Launch Config UI',
    features: [
      'Schema-driven configuration tree',
      '$data reference dropdowns from SWC paths and ECUC data',
      'Import / export ECUC YAML across all components',
      'Local AUTOSAR 4.0.3 / 4.4.0 module library',
    ],
  },
]

const highlights = [
  {
    icon: Check,
    title: 'Free for learning',
    body: 'No license key, subscription or registration. Free for learning AUTOSAR methodology; commercial product use is prohibited.',
  },
  {
    icon: LockKeyhole,
    title: 'Runs locally in your browser',
    body: 'YAML, ARXML and configuration files are processed on your machine and never uploaded.',
  },
  {
    icon: Layers,
    title: 'Built for AUTOSAR CP',
    body: 'Class metadata and ECU schemas follow AUTOSAR 4.0 definitions.',
  },
  {
    icon: Zap,
    title: 'No toolchain required',
    body: 'Open a tab, import your files and start editing without an installer.',
  },
]

const swcPreviewLines = [
  { text: 'PKG_Modes:', indent: 0, color: '#0f766e' },
  { text: 'myModes: !ModeDeclarationGroup', indent: 1, color: '#1d4ed8' },
  { text: 'ModeDeclarations:', indent: 2, color: '#475569' },
  { text: 'INIT: !ModeDeclaration', indent: 3, color: '#7e22ce' },
  { text: 'MyModeIF: !ModeSwitchInterface', indent: 1, color: '#0f766e' },
  { text: 'myModesPrototype: !ModeGroup', indent: 2, color: '#b45309' },
]

const configTree = [
  { label: 'BswMConfig', indent: 0, badge: '' },
  { label: 'BswMArbitration', indent: 1, badge: '' },
  { label: 'BswMRule', indent: 2, badge: '1' },
  { label: 'BswMModeControl', indent: 1, badge: '' },
]

export default function HomePage() {
  return (
    <div className="bg-background">
      {/* Hero */}
      <section className="relative overflow-hidden border-b bg-gradient-to-b from-muted/40 to-background">
        <div className="mx-auto grid max-w-7xl items-center gap-12 px-4 py-16 sm:px-6 lg:grid-cols-2 lg:px-8 lg:py-24">
          <div>
            <div className="inline-flex items-center gap-2 rounded-full border bg-background px-3 py-1 font-mono text-[11px] font-medium text-muted-foreground">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
              FREE ONLINE AUTOSAR TOOL · LEARNING ONLY
            </div>
            <h1 className="mt-6 text-balance text-4xl font-bold tracking-tight sm:text-5xl lg:text-[3.25rem] lg:leading-[1.12]">
              Free Online AUTOSAR Tool, <span className="text-primary">without the toolchain.</span>
            </h1>
            <p className="mt-5 max-w-xl text-pretty text-[15px] leading-relaxed text-muted-foreground sm:text-base">
              For learning AUTOSAR methodology and design ideas only — commercial product use is
              prohibited. Edit SWC YAML with full class awareness and configure ECU components
              through a schema-driven Config UI, directly in your browser. No license, no installer,
              no account — your files stay on your machine.
            </p>
            <div className="mt-5 flex max-w-xl items-start gap-2.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-[12.5px] leading-relaxed text-amber-900 dark:text-amber-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                <strong>Scope of use:</strong> learning AUTOSAR methodology and concepts only.
                Use in commercial products is prohibited.
              </span>
            </div>
            <div className="mt-8 flex flex-wrap items-center gap-3">
              <Button size="lg" asChild className="h-11 px-6">
                <Link href="/tools/yaml-editor">
                  Open SWC Editor <ArrowRight className="h-4 w-4" />
                </Link>
              </Button>
              <Button size="lg" variant="outline" asChild className="h-11 px-6">
                <Link href="/tools/config-ui">Launch Config UI</Link>
              </Button>
            </div>
            <div className="mt-8 flex flex-wrap gap-x-6 gap-y-2 font-mono text-[11px] text-muted-foreground">
              <span>1516 AUTOSAR classes</span>
              <span>·</span>
              <span>ARXML import / export</span>
              <span>·</span>
              <span>AUTOSAR 4.0.3 / 4.4.0 schemas</span>
            </div>
          </div>

          {/* SWC Editor + Config UI preview */}
          <div className="relative">
            <div
              aria-hidden
              className="pointer-events-none absolute -inset-x-6 -inset-y-10 -z-10 rounded-[2rem] bg-[radial-gradient(ellipse_at_top,rgba(56,189,248,0.16),transparent_60%),radial-gradient(ellipse_at_bottom_right,rgba(99,102,241,0.14),transparent_55%)]"
            />
            <div className="grid gap-4">
              {/* SWC Editor card */}
              <div className="overflow-hidden rounded-xl border bg-card shadow-sm">
                <div className="flex items-center justify-between border-b px-4 py-3">
                  <div className="flex items-center gap-2.5">
                    <SwcEditorLogo className="h-5 w-5" />
                    <span className="text-[13px] font-semibold">SWC Editor</span>
                  </div>
                  <span className="font-mono text-[10.5px] text-muted-foreground">modes.yaml</span>
                </div>
                <div className="overflow-x-auto bg-muted/20 px-4 py-3 font-mono text-[11px] leading-[1.7]">
                  {swcPreviewLines.map((line, index) => (
                    <div key={index} className="flex items-center gap-3 whitespace-pre">
                      <span className="w-4 shrink-0 select-none text-right text-[10px] text-muted-foreground/60">
                        {index + 1}
                      </span>
                      <span style={{ paddingLeft: line.indent * 14, color: line.color }}>{line.text}</span>
                    </div>
                  ))}
                </div>
                <div className="flex items-center gap-2 border-t bg-muted/30 px-4 py-2.5 font-mono text-[10.5px] text-muted-foreground">
                  <Code2 className="h-3.5 w-3.5 text-primary" />
                  <span>Class-aware YAML · &amp;Class references · ARXML round-trip</span>
                </div>
              </div>

              {/* Config UI card */}
              <div className="overflow-hidden rounded-xl border bg-card shadow-sm">
                <div className="flex items-center justify-between border-b px-4 py-3">
                  <div className="flex items-center gap-2.5">
                    <ConfigUiLogo className="h-5 w-5" />
                    <span className="text-[13px] font-semibold">Config UI</span>
                  </div>
                  <span className="rounded-full border bg-background px-2 py-0.5 font-mono text-[10px] text-muted-foreground">
                    AUTOSAR 4.0.3 / 4.4.0
                  </span>
                </div>
                <div className="grid grid-cols-2 divide-x">
                  <div className="space-y-1 bg-muted/10 px-3 py-3 font-mono text-[11px]">
                    {configTree.map((node) => (
                      <div
                        key={node.label}
                        className="flex items-center justify-between gap-2 truncate rounded px-1.5 py-1 text-foreground/80"
                        style={{ paddingLeft: 6 + node.indent * 12 }}
                      >
                        <span className="truncate">{node.label}</span>
                        {node.badge && (
                          <span className="rounded-full bg-primary/10 px-1.5 text-[9.5px] text-primary">
                            {node.badge}
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                  <div className="space-y-2 px-3.5 py-3">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[11px] font-medium">BswMRuleExpressionRef</span>
                      <span className="rounded border px-1 font-mono text-[9px] text-muted-foreground">ref</span>
                    </div>
                    <div className="flex h-8 items-center justify-between rounded-md border border-input bg-background px-2.5 font-mono text-[11px]">
                      <span>myModesPrototype</span>
                      <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
                    </div>
                    <div className="font-mono text-[10px] text-muted-foreground">
                      /PKG_Modes/MyModeIF/myModesPrototype
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2 border-t bg-muted/30 px-4 py-2.5 font-mono text-[10.5px] text-muted-foreground">
                  <Layers className="h-3.5 w-3.5 text-primary" />
                  <span>Schema-driven tree · $data references · ECUC YAML import / export</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Tools */}
      <section className="mx-auto max-w-7xl px-4 py-16 sm:px-6 lg:px-8 lg:py-20">
        <div className="max-w-2xl">
          <p className="font-mono text-[11px] font-semibold uppercase tracking-wider text-primary">
            Two tools
          </p>
          <h2 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">
            Everything you need for SWC and ECU configuration
          </h2>
          <p className="mt-3 text-[15px] leading-relaxed text-muted-foreground">
            Both tools run locally and share the same goal: make AUTOSAR engineering
            faster and easier to inspect.
          </p>
        </div>
        <div className="mt-10 grid gap-6 lg:grid-cols-2">
          {tools.map(({ logo: Logo, tag, title, description, href, cta, features }) => (
            <div key={href} className="flex flex-col rounded-xl border bg-card p-6 transition-shadow hover:shadow-md">
              <div className="flex items-center gap-2.5">
                <Logo className="h-10 w-10" />
                <span className="font-mono text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  {tag}
                </span>
              </div>
              <h3 className="mt-5 text-xl font-semibold tracking-tight">{title}</h3>
              <p className="mt-2 text-[13.5px] leading-relaxed text-muted-foreground">{description}</p>
              <ul className="mt-5 space-y-2">
                {features.map((feature) => (
                  <li key={feature} className="flex items-start gap-2 text-[12.5px] text-foreground/85">
                    <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
                    <span>{feature}</span>
                  </li>
                ))}
              </ul>
              <div className="mt-6 pt-4 border-t">
                <Button variant="outline" size="sm" asChild className="h-9 gap-1.5">
                  <Link href={href}>
                    {cta} <ArrowRight className="h-3.5 w-3.5" />
                  </Link>
                </Button>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Why free & local */}
      <section className="border-t bg-muted/25">
        <div className="mx-auto max-w-7xl px-4 py-16 sm:px-6 lg:px-8">
          <div className="max-w-2xl">
            <p className="font-mono text-[11px] font-semibold uppercase tracking-wider text-primary">
              Free &amp; local by design
            </p>
            <h2 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">
              Built for engineers, not licenses
            </h2>
          </div>
          <div className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {highlights.map(({ icon: Icon, title, body }) => (
              <div key={title} className="rounded-lg border bg-background p-5">
                <Icon className="h-5 w-5 text-primary" />
                <h3 className="mt-3 text-[14px] font-semibold">{title}</h3>
                <p className="mt-1.5 text-[12.5px] leading-relaxed text-muted-foreground">{body}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* CTA */}
      <section className="mx-auto max-w-7xl px-4 py-16 sm:px-6 lg:px-8">
        <div className="flex flex-col items-center justify-between gap-6 rounded-xl border bg-muted/30 px-6 py-10 sm:flex-row sm:px-10">
          <div>
            <div className="flex items-center gap-2 font-mono text-[11px] uppercase tracking-wider text-primary">
              <Code2 className="h-4 w-4" /> Free Online AUTOSAR Tool
            </div>
            <h2 className="mt-2 text-2xl font-bold tracking-tight">Start editing in your browser</h2>
            <p className="mt-1.5 text-[13.5px] text-muted-foreground">
              Import a YAML or ARXML file, edit SWC YAML or configure ECU components, and inspect
              the result instantly. Learning use only; commercial product use is prohibited.
            </p>
          </div>
          <div className="flex flex-wrap gap-3">
            <Button size="lg" asChild className="h-11 px-6">
              <Link href="/tools/yaml-editor">
                Open SWC Editor <ArrowRight className="h-4 w-4" />
              </Link>
            </Button>
            <Button variant="outline" size="lg" asChild className="h-11 px-6">
              <a href={githubUrl} target="_blank" rel="noopener noreferrer">View on GitHub</a>
            </Button>
          </div>
        </div>
      </section>
    </div>
  )
}
