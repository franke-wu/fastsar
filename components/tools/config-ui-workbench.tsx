'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import * as yaml from 'js-yaml'
import {
  Boxes, Check, ChevronDown, FileInput, FileOutput, Loader2,
  PanelLeftClose, PanelLeftOpen, RotateCcw, Trash2,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ConfigUiLogo } from '@/components/brand/tool-logos'
import {
  ConfigUIDialog,
  type ConfigUITools,
} from '@/components/editor/config-ui-dialog'
import { useEditorStore, type ComponentNode } from '@/lib/store'
import {
  parseEcucYaml,
  patchEcucAst,
  stringifyEcucAst,
  yamlModuleToConfigUIData,
} from '@/lib/config-ui-value-codec'
import { cn } from '@/lib/utils'
import { STORAGE_ERROR_EVENT } from '@/lib/browser-storage'

/** Build the initial data object for a JSON Schema from its `default` values. */
function schemaDefaults(schema: any): Record<string, any> {
  if (!schema || typeof schema !== 'object') return {}
  if (Object.prototype.hasOwnProperty.call(schema, 'default')) {
    return structuredClone(schema.default ?? {})
  }
  if (schema.type === 'object' || schema.properties) {
    const out: Record<string, any> = {}
    for (const [key, sub] of Object.entries(schema.properties || {})) {
      const value = schemaDefaults(sub)
      if (value !== undefined && !(typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0)) {
        out[key] = value
      }
    }
    return out
  }
  if (schema.type === 'array' || schema.items) return []
  return {}
}

export function ConfigUIWorkbench() {
  const {
    components,
    selectedComponentId,
    deleteComponent,
    selectComponent,
    autosarVersion,
    switchAutosarVersion,
    loadComponentConfig,
    clearProject,
    updateComponentConfigUIData,
    updateComponentValueYaml,
  } = useEditorStore()

  const component = components.find((c) => c.id === selectedComponentId)
  const [hydrated, setHydrated] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [componentsCollapsed, setComponentsCollapsed] = useState(false)
  const yamlInputRef = useRef<HTMLInputElement>(null)
  const toolsRef = useRef<ConfigUITools | null>(null)

  // AUTOSAR browser state — the active version lives in the persisted store so
  // its configured components are restored together with the workspace.
  const version = autosarVersion
  const [versions, setVersions] = useState<string[]>([])
  const [loadingVersions, setLoadingVersions] = useState(false)
  const [loadingModules, setLoadingModules] = useState(false)
  const [loadingConfig, setLoadingConfig] = useState<string | null>(null)

  const handleTools = useCallback((tools: ConfigUITools) => {
    toolsRef.current = tools
  }, [])

  // Restore the workspace cached in localStorage after mount (the server
  // render has no access to browser storage).
  useEffect(() => {
    let cancelled = false
    Promise.resolve(useEditorStore.persist.rehydrate()).finally(() => {
      if (!cancelled) setHydrated(true)
    })
    return () => { cancelled = true }
  }, [])

  useEffect(() => {
    const onStorageError = () => setNotice('Browser storage is full — changes are not cached locally')
    window.addEventListener(STORAGE_ERROR_EVENT, onStorageError)
    return () => window.removeEventListener(STORAGE_ERROR_EVENT, onStorageError)
  }, [])

  // The AUTOSAR version selector is always visible, so load the available
  // versions as soon as the workbench mounts.
  useEffect(() => {
    let cancelled = false
    setLoadingVersions(true)
    fetch('/api/autosar')
      .then(async (res) => {
        if (!res.ok) throw new Error('request failed')
        return res.json()
      })
      .then((data) => {
        if (cancelled) return
        setVersions(data.versions || [])
      })
      .catch(() => {
        if (!cancelled) setNotice('Could not load AUTOSAR versions')
      })
      .finally(() => {
        if (!cancelled) setLoadingVersions(false)
      })
    return () => { cancelled = true }
  }, [])

  useEffect(() => {
    if (!notice) return
    const t = setTimeout(() => setNotice(null), 3500)
    return () => clearTimeout(t)
  }, [notice])

  /** Live ConfigUI data for the selected component, falling back to the store. */
  const liveData = (c: ComponentNode) =>
    c.id === component?.id && toolsRef.current
      ? toolsRef.current.getData()
      : (c.configUIData ?? {})


  if (!hydrated) {
    return (
      <div className="flex h-full w-full items-center justify-center gap-2 bg-background font-mono text-[11.5px] text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" />
        Restoring cached workspace…
      </div>
    )
  }

  const exportYaml = () => {
    if (!components.length) {
      setNotice('No components to export')
      return
    }
    // All components that carry configuration data, regardless of which one
    // is currently selected.
    const exportable = components.filter((c) => c.configUI || c.configUIData || c.configUIValueYaml)
    if (!exportable.length) {
      setNotice('No component configuration to export')
      return
    }
    const templateComponent = components.find((c) => c.configUIValueYaml)
    let text: string
    let fileName = exportable.length === 1 ? `${exportable[0].name}.yaml` : 'config-ui.yaml'
    let exportedCount = exportable.length

    if (templateComponent?.configUIValueYaml) {
      try {
        const parsed = parseEcucYaml(templateComponent.configUIValueYaml)
        const schemas: Record<string, any> = {}
        const moduleData: Record<string, Record<string, any>> = {}
        for (const c of exportable) {
          if (!c.configUI || !parsed.modules[c.name]) continue
          schemas[c.name] = c.configUI
          moduleData[c.name] = liveData(c)
        }
        if (Object.keys(moduleData).length === 0) {
          setNotice('No loaded module matches the imported ECUC YAML')
          return
        }
        patchEcucAst(parsed, moduleData, schemas)
        text = stringifyEcucAst(parsed)
        exportedCount = Object.keys(moduleData).length
        if (parsed.configSetName) fileName = `${parsed.configSetName}.yaml`
      } catch (err: any) {
        setNotice(`Could not rebuild ECUC YAML: ${err?.message || 'invalid template'}`)
        return
      }
    } else {
      const allData: Record<string, any> = {}
      for (const c of exportable) {
        allData[c.name] = liveData(c)
      }
      try {
        text = yaml.dump(allData, { noRefs: true, lineWidth: -1 })
      } catch {
        setNotice('Could not serialize configuration to YAML')
        return
      }
    }

    const blob = new Blob([text], { type: 'application/yaml' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = fileName
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(url)
    setNotice(`Exported ${fileName} (${exportedCount} component${exportedCount === 1 ? '' : 's'})`)
  }

  const importYaml = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0]
    e.target.value = ''
    if (!f) return
    if (!components.length) {
      setNotice('Import a component before importing YAML')
      return
    }
    f.text().then((text) => {
      try {
        const parsed = parseEcucYaml(text)
        if (!parsed.configSetName) {
          setNotice('YAML must contain a configuration object')
          return
        }

        const matched: string[] = []
        for (const c of components) {
          if (!c.configUI || !parsed.modules[c.name]) continue
          const data = yamlModuleToConfigUIData(parsed, c.name, c.configUI)
          updateComponentConfigUIData(c.id, data)
          updateComponentValueYaml(c.id, text, parsed.configSetName)
          matched.push(c.name)
          if (c.id === component?.id) toolsRef.current?.importData(data)
        }

        if (matched.length > 0) {
          setNotice(`Imported ${matched.join(', ')} from ${parsed.configSetName}`)
          return
        }

        // Fallback for a plain configuration YAML without ECUC container values:
        // keys matching component names are applied to those components; a
        // single-component or selected-component workspace accepts the object
        // directly.
        const plain = yaml.load(text)
        if (!plain || typeof plain !== 'object' || Array.isArray(plain)) {
          setNotice('YAML must contain ECUC container values or a configuration object')
          return
        }
        const plainObj = plain as Record<string, any>
        const authors: string[] = []
        for (const c of components) {
          const value = plainObj[c.name]
          if (!value || typeof value !== 'object' || Array.isArray(value)) continue
          updateComponentConfigUIData(c.id, value)
          if (c.id === component?.id) toolsRef.current?.importData(value)
          authors.push(c.name)
        }
        if (authors.length > 0) {
          setNotice(`Imported YAML config into ${authors.join(', ')}`)
          return
        }
        const target = component ?? components.find((c) => c.configUI) ?? components[0]
        if (!target) {
          setNotice('No component available for this YAML')
          return
        }
        if (toolsRef.current) toolsRef.current.importData(plainObj)
        else updateComponentConfigUIData(target.id, plainObj)
        setNotice(`Imported YAML config into ${target.name}`)
      } catch (err: any) {
        setNotice(`Invalid YAML: ${err?.message || 'could not parse file'}`)
      }
    })
  }

  // ── AUTOSAR backend browsing ────────────────────────────────────────────
  const chooseVersion = async (value: string) => {
    if (!value || value === version) return
    setLoadingModules(true)
    try {
      const res = await fetch(`/api/autosar?version=${encodeURIComponent(value)}`)
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'request failed')
      const names: string[] = data.components || []
      switchAutosarVersion(value, names)
      setNotice(`Loaded ${names.length} module(s) from ${value}`)
    } catch (e: any) {
      setNotice(e?.message || 'Could not load modules')
    } finally {
      setLoadingModules(false)
    }
  }

  const loadAutosarConfig = async (c: ComponentNode) => {
    if (!version) return
    setLoadingConfig(c.id)
    try {
      const res = await fetch(
        `/api/autosar?version=${encodeURIComponent(version)}&component=${encodeURIComponent(c.name)}`
      )
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Could not load configuration')
      loadComponentConfig(c.id, data.schema, schemaDefaults(data.schema))
      setNotice(`Loaded ${c.name} configuration`)
    } catch (e: any) {
      setNotice(e?.message || `Could not load ${c.name} configuration`)
    } finally {
      setLoadingConfig(null)
    }
  }

  const chooseComponent = (c: ComponentNode) => {
    selectComponent(c.id)
    if (version && c.isAutosar && !c.configUI) loadAutosarConfig(c)
  }

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-background">
      {/* Header: title + compact toolbar on a single line */}
      <header className="relative shrink-0 border-b border-slate-200/80 bg-[linear-gradient(180deg,#ffffff_0%,#f5f8fc_100%)] px-4 py-2 sm:px-5">
        <div className="flex min-w-0 flex-nowrap items-center gap-3 overflow-x-auto">
          <div className="flex shrink-0 items-center gap-2.5 whitespace-nowrap">
            <ConfigUiLogo className="h-7 w-7 drop-shadow-[0_6px_10px_rgba(13,148,136,0.22)]" />
            <h2 className="text-[13.5px] font-semibold tracking-tight text-slate-900">Config UI Editor</h2>
            <span className="mx-0.5 h-5 w-px bg-slate-200" />
            <span
              className={cn(
                'inline-flex max-w-[220px] items-center truncate rounded-md px-2 py-1 font-mono text-[11px] font-medium ring-1 ring-inset',
                component
                  ? 'bg-white text-slate-700 shadow-[0_1px_2px_rgba(15,23,42,0.04)] ring-slate-200/80'
                  : 'bg-slate-100/70 text-slate-400 ring-slate-200/60',
              )}
            >
              {component ? component.name : 'no component'}
            </span>
            {version && (
              <span className="inline-flex items-center gap-1 rounded-full border border-teal-200/80 bg-teal-50 px-2 py-0.5 font-mono text-[9.5px] font-medium text-teal-700">
                AUTOSAR {version}
              </span>
            )}
          </div>

          <div className="ml-auto flex shrink-0 flex-nowrap items-center gap-1.5">
          <input
            ref={yamlInputRef}
            type="file"
            accept=".yaml,.yml,application/yaml,text/yaml"
            className="hidden"
            onChange={importYaml}
          />
          <Button
            variant="outline"
            className="h-8 gap-1.5 rounded-lg border-slate-200 bg-white px-2.5 text-[11.5px] font-medium text-slate-600 shadow-[0_1px_2px_rgba(15,23,42,0.04)] hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900"
            disabled={!components.length}
            title="Import an ECUC YAML configuration into every matching component, or a plain YAML keyed by component name"
            aria-label="Import YAML"
            onClick={() => yamlInputRef.current?.click()}
          >
            <FileInput className="h-3.5 w-3.5" />
            Import YAML
          </Button>
          <Button
            variant="outline"
            className="h-8 gap-1.5 rounded-lg border-slate-200 bg-white px-2.5 text-[11.5px] font-medium text-slate-600 shadow-[0_1px_2px_rgba(15,23,42,0.04)] hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900"
            disabled={!components.length}
            title="Export the current configuration of all components as one YAML file"
            aria-label="Export YAML"
            onClick={exportYaml}
          >
            <FileOutput className="h-3.5 w-3.5" />
            Export YAML
          </Button>

          <span className="mx-0.5 h-5 w-px bg-slate-200" />

          <Button
            variant="outline"
            className="h-8 w-8 shrink-0 rounded-lg border-slate-200 bg-white p-0 text-slate-500 shadow-[0_1px_2px_rgba(15,23,42,0.04)] hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600"
            title="Clear all components"
            aria-label="Clear all"
            onClick={() => {
              if (window.confirm('Clear all components?')) {
                clearProject()
                setNotice('Workspace cleared')
              }
            }}
          >
            <RotateCcw className="h-4 w-4" />
          </Button>
          </div>
        </div>
      </header>

      {/* One integrated panel: Components on the left, Config UI on the right */}
      <div className="flex min-h-0 flex-1">
        <aside
          className={cn(
            'flex shrink-0 flex-col border-r border-slate-200/70 bg-[linear-gradient(180deg,#fbfdff_0%,#f3f7fc_100%)] transition-[width] duration-200',
            componentsCollapsed ? 'w-auto max-w-[240px]' : 'w-[236px]'
          )}
        >
          {componentsCollapsed ? (
            <>
              <div className="flex shrink-0 justify-center border-b py-2.5">
                <button
                  onClick={() => setComponentsCollapsed(false)}
                  className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  title="Expand components"
                >
                  <PanelLeftOpen className="h-4 w-4" />
                </button>
              </div>
              <div className="thin-scroll flex min-h-0 flex-1 flex-col items-stretch gap-1.5 overflow-y-auto overflow-x-hidden p-1.5">
                {components.map((c) => (
                  <button
                    key={c.id}
                    onClick={() => chooseComponent(c)}
                    title={c.name}
                    className={cn(
                      'flex h-8 w-full shrink-0 items-center justify-start gap-1.5 whitespace-nowrap rounded-md px-2.5 font-mono text-[11px] font-semibold transition-colors',
                      c.id === selectedComponentId
                        ? 'bg-primary text-primary-foreground'
                        : 'bg-muted text-muted-foreground hover:bg-accent hover:text-foreground'
                    )}
                  >
                    {loadingConfig === c.id ? (
                      <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
                    ) : (
                      <Boxes className="h-3 w-3 shrink-0 opacity-60" />
                    )}
                    <span>{c.name}</span>
                  </button>
                ))}
                {components.length === 0 && <Boxes className="mx-auto mt-4 h-5 w-5 text-primary/30" />}
              </div>
            </>
          ) : (
            <>
              <div className="shrink-0 space-y-1.5 border-b px-3 py-2.5">
                <span className="font-mono text-[9.5px] font-medium uppercase tracking-[0.14em] text-slate-500">
                  AUTOSAR version
                </span>
                <div className="relative">
                  <select
                    value={version}
                    onChange={(e) => chooseVersion(e.target.value)}
                    disabled={loadingVersions || loadingModules}
                    className="h-8 w-full appearance-none rounded-lg border border-slate-200 bg-white pl-2.5 pr-7 font-mono text-[11px] text-slate-700 shadow-[0_1px_2px_rgba(15,23,42,0.04)] outline-none transition-[border-color,box-shadow] focus:border-sky-300 focus:ring-2 focus:ring-sky-500/15 disabled:opacity-60"
                  >
                    <option value="">Select version…</option>
                    {versions.map((v) => <option key={v} value={v}>{v}</option>)}
                  </select>
                  {loadingVersions || loadingModules
                    ? <Loader2 className="pointer-events-none absolute right-2 top-2 h-4 w-4 animate-spin text-slate-400" />
                    : <ChevronDown className="pointer-events-none absolute right-2 top-2 h-4 w-4 text-slate-400" />}
                </div>
              </div>

              <div className="flex items-center gap-2 border-b px-3 py-2.5">
                <Boxes className="h-3.5 w-3.5 text-teal-600" />
                <h3 className="text-[12.5px] font-semibold tracking-tight text-slate-800">Components</h3>
                <span className="rounded-full bg-white px-1.5 py-0.5 font-mono text-[9.5px] font-medium text-slate-500 ring-1 ring-inset ring-slate-200/80">
                  {components.length}
                </span>
                <button
                  onClick={() => setComponentsCollapsed(true)}
                  className="ml-auto rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  title="Collapse components"
                >
                  <PanelLeftClose className="h-3.5 w-3.5" />
                </button>
              </div>

              <div className="thin-scroll min-h-0 flex-1 overflow-y-auto p-1.5">
                {components.map((c) => (
                  <div
                    key={c.id}
                    className={cn(
                      'group flex cursor-pointer items-center gap-2 rounded-md px-2 py-2 text-[12px] transition-colors',
                      c.id === selectedComponentId ? 'bg-primary/10 text-primary' : 'hover:bg-muted'
                    )}
                    onClick={() => chooseComponent(c)}
                  >
                    <Boxes className="h-3.5 w-3.5 shrink-0" />
                    <span className="min-w-0 flex-1 truncate font-mono">{c.name}</span>
                    {loadingConfig === c.id ? (
                      <Loader2 className="h-3 w-3 shrink-0 animate-spin text-muted-foreground" />
                    ) : c.configUI ? (
                      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" title="Config UI loaded" />
                    ) : null}
                    <button
                      onClick={(e) => { e.stopPropagation(); deleteComponent(c.id) }}
                      className="hidden shrink-0 rounded p-0.5 text-muted-foreground hover:text-destructive group-hover:block"
                      title="Delete component"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                ))}
                {components.length === 0 && (
                  <div className="flex flex-col items-center gap-2 px-3 py-10 text-center">
                    <Boxes className="h-7 w-7 text-primary/30" />
                    <p className="text-[11.5px] font-medium text-foreground/70">
                      {!version ? 'Select a version' : 'No components'}
                    </p>
                  </div>
                )}
              </div>
            </>
          )}
        </aside>

        <div className="min-h-0 min-w-0 flex-1 overflow-hidden" data-config-ui-pane>
          {component ? (
            <ConfigUIDialog
              open
              onOpenChange={() => {}}
              embedded
              onToolsChange={handleTools}
            />
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-4 px-6 text-center">
              <div className="flex h-16 w-16 items-center justify-center rounded-2xl border bg-muted/30">
                {loadingConfig ? (
                  <Loader2 className="h-8 w-8 animate-spin text-primary/50" />
                ) : (
                  <ConfigUiLogo className="h-10 w-10 opacity-90" />
                )}
              </div>
              <p className="text-[15px] font-semibold text-foreground">
                {loadingConfig
                  ? 'Loading configuration…'
                  : !version
                    ? 'No AUTOSAR version selected'
                    : component
                      ? 'No Config UI loaded'
                      : 'No component selected'}
              </p>
            </div>
          )}
        </div>
      </div>

      {notice && (
        <div className="pointer-events-none fixed bottom-12 left-1/2 z-50 flex -translate-x-1/2 items-center gap-2 rounded-full border border-white/10 bg-[#0f2038] px-4 py-2 text-[12px] font-medium text-slate-100 shadow-[0_18px_40px_-18px_rgba(2,8,23,0.85)]">
          <span className="flex h-4 w-4 items-center justify-center rounded-full bg-emerald-400/15">
            <Check className="h-3 w-3 text-emerald-300" />
          </span>
          {notice}
        </div>
      )}
    </div>
  )
}
