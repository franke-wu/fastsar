/**
 * Read the SWC Editor workspace cached in localStorage and expose its indexed
 * YAML objects as dropdown options for Config UI fields.
 *
 * Config UI schemas may mark a string field with `$data` set to an AUTOSAR XML
 * tag (for example `"MODE-DECLARATION"`). Those objects live in the SWC YAML
 * files edited by the SWC Editor, which are indexed by the same Path table
 * (Class column = YAML `!Tag`, e.g. `!ModeDeclaration`). The AUTOSAR XML tag
 * is matched to the YAML class name by normalizing both to uppercase
 * alphanumerics: `MODE-DECLARATION` === `ModeDeclaration`.
 */

import { STORAGE_KEYS } from './browser-storage'
import {
  buildYamlIndex,
  referenceClassAliases,
  type EditorSource,
  type YamlIndex,
} from './yaml-editor-index'

export interface SwcOption {
  label: string
  value: string
  path: string
  tag: string
}

let cachedRaw: string | null | undefined
let cachedIndex: YamlIndex | null = null

/** Normalize an AUTOSAR XML tag or YAML `!Class` name for comparison. */
export function normalizeSwcClassKey(value: string): string {
  return String(value || '')
    .replace(/^!/, '')
    .replace(/[^a-zA-Z0-9]/g, '')
    .toUpperCase()
}

function loadSwcIndex(): YamlIndex | null {
  if (typeof window === 'undefined') return null
  let raw: string | null = null
  try {
    raw = window.localStorage.getItem(STORAGE_KEYS.swcSession)
  } catch {
    return null
  }
  if (raw === cachedRaw) return cachedIndex
  cachedRaw = raw
  cachedIndex = null
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as { files?: unknown }
    const files = Array.isArray(parsed?.files) ? parsed.files : []
    const sources: EditorSource[] = []
    for (const file of files as any[]) {
      if (!file || typeof file !== 'object') continue
      if (typeof file.id !== 'string' || typeof file.name !== 'string') continue
      if (typeof file.text !== 'string') continue
      if (file.kind !== 'yaml' && file.kind !== 'json' && file.kind !== 'other') continue
      sources.push({
        id: file.id,
        name: file.name,
        path: typeof file.path === 'string' ? file.path : file.name,
        kind: file.kind,
        text: file.text,
      })
    }
    cachedIndex = buildYamlIndex(sources)
  } catch {
    cachedIndex = null
  }
  return cachedIndex
}

/**
 * Options for a `$data` AUTOSAR tag from the SWC Editor Path index. Returns
 * an empty array when the SWC session has no indexed objects of that class.
 */
export function resolveSwcTagOptions(tag: string): SwcOption[] {
  const key = normalizeSwcClassKey(tag)
  if (!key) return []
  const index = loadSwcIndex()
  if (!index) return []
  const seen = new Set<string>()
  const out: SwcOption[] = []
  // Accept alias classes (e.g. MODE-DECLARATION-GROUP-PROTOTYPE → ModeGroup)
  // in addition to the exact normalized class name.
  const acceptedKeys = new Set(
    [key, ...referenceClassAliases(tag).map(normalizeSwcClassKey)],
  )
  for (const entry of index.entries) {
    if (!acceptedKeys.has(normalizeSwcClassKey(entry.tag))) continue
    if (!entry.path || seen.has(entry.path)) continue
    seen.add(entry.path)
    out.push({
      label: entry.label && entry.label !== entry.path
        ? `${entry.label} · ${entry.path}`
        : entry.path,
      value: entry.path,
      path: entry.path,
      tag: entry.tag,
    })
  }
  out.sort((a, b) => a.path.localeCompare(b.path))
  return out
}

/** Test hook: drop the cached index (not used by production flows). */
export function clearSwcOptionCache(): void {
  cachedRaw = undefined
  cachedIndex = null
}
