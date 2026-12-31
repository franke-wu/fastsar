"use client"

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { JsonForms, withJsonFormsControlProps } from '@jsonforms/react'
import { shadcnRenderers, shadcnCells } from '@fragno-dev/jsonforms-shadcn-renderers'
import { rankWith, schemaTypeIs, uiTypeIs } from '@jsonforms/core'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Field, FieldLabel, FieldContent } from '@/components/ui/field'
import { useEditorStore } from '@/lib/store'
import { STORAGE_KEYS } from '@/lib/browser-storage'
import { resolveSwcTagOptions } from '@/lib/swc-session-options'
import {
  choiceVariants,
  instanceRefMeta,
  isInstanceRefSchema,
  isReferenceSchema,
  normalizeInstanceRefValue,
  referenceDefinition,
  resolveDataReference,
  wrapInstanceRefValue,
  type InstanceRefEntry,
} from '@/lib/config-ui-value-codec'
import {
  Braces, ChevronDown, ChevronRight, FileJson, List, Plus, Save, Upload, X
} from 'lucide-react'

// ─── Path helpers (support "key[idx]" segments for nested arrays) ──

const SEG_RE = /^(.+)\[(\d+)\]$/

function parseSeg(seg: string): { key: string; index: number | null } {
  const m = seg.match(SEG_RE)
  return m ? { key: m[1], index: +m[2] } : { key: seg, index: null }
}

function getNested(obj: any, path: string[]): any {
  let cur = obj
  for (const seg of path) {
    if (cur == null) return undefined
    const { key, index } = parseSeg(seg)
    cur = cur[key]
    if (index !== null) cur = cur?.[index]
  }
  return cur
}

function setNested(obj: any, path: string[], value: any): any {
  const clone = structuredClone(obj || {})
  let cur = clone
  for (let i = 0; i < path.length - 1; i++) {
    const { key, index } = parseSeg(path[i])
    if (index !== null) {
      if (!Array.isArray(cur[key])) cur[key] = []
      if (cur[key][index] == null || typeof cur[key][index] !== 'object') cur[key][index] = {}
      cur = cur[key][index]
    } else {
      if (cur[key] == null || typeof cur[key] !== 'object') cur[key] = {}
      cur = cur[key]
    }
  }
  const { key, index } = parseSeg(path[path.length - 1])
  if (index !== null) {
    if (!Array.isArray(cur[key])) cur[key] = []
    cur[key][index] = value
  } else {
    cur[key] = value
  }
  return clone
}

function pushArray(obj: any, path: string[], value: any): any {
  const clone = structuredClone(obj || {})
  let cur = clone
  for (let i = 0; i < path.length - 1; i++) {
    const { key, index } = parseSeg(path[i])
    if (index !== null) {
      cur = cur[key]?.[index]
      if (cur == null) return clone
    } else {
      if (cur[key] == null || typeof cur[key] !== 'object') cur[key] = {}
      cur = cur[key]
    }
  }
  const { key, index } = parseSeg(path[path.length - 1])
  if (index !== null) return clone
  if (!Array.isArray(cur[key])) cur[key] = []
  cur[key].push(value)
  return clone
}

function removeArrayAt(obj: any, path: string[], idx: number): any {
  const clone = structuredClone(obj || {})
  let cur = clone
  for (let i = 0; i < path.length - 1; i++) {
    const { key, index } = parseSeg(path[i])
    cur = index !== null ? cur?.[key]?.[index] : cur?.[key]
    if (cur == null) return clone
  }
  const { key, index } = parseSeg(path[path.length - 1])
  if (index !== null) return clone
  if (Array.isArray(cur[key])) cur[key].splice(idx, 1)
  return clone
}

// ─── Schema helpers ────────────────────────────────────────────

function isPrimitiveSchema(schema: any): boolean {
  if (!schema || typeof schema !== 'object') return false
  if (schema.type === 'object' || schema.type === 'array') return false
  if (schema.properties) return false
  return true
}

function isObjectSchema(schema: any): boolean {
  return !!schema && typeof schema === 'object' && (schema.type === 'object' || !!schema.properties)
}

function isPrimitiveArraySchema(schema: any): boolean {
  if (!schema || schema.type !== 'array') return false
  return isPrimitiveSchema(flattenOneOf(schema.items || {}))
}

function camelRefType(token: string): string {
  return String(token || '')
    .replace(/\*/g, '')
    .toLowerCase()
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('')
}

/** Merge the selected oneOf variant's schema onto the base object schema. */
function mergeChoiceVariant(rawSchema: any, selectedTitle: string): { schema: any; variants: Array<{ title: string; schema: any }>; selected: string } {
  const variants = choiceVariants(rawSchema)
  if (!variants.length) return { schema: flattenOneOf(rawSchema), variants: [], selected: '' }
  const chosen = variants.find((v) => v.title === selectedTitle) ?? variants[0]
  const { oneOf, anyOf, ...base } = rawSchema
  const baseFlat = flattenOneOf({ ...base, properties: { ...(base.properties || {}) } })
  const variantFlat = flattenOneOf({ ...chosen.schema, properties: { ...(chosen.schema.properties || {}) } })
  const merged: any = {
    ...baseFlat,
    ...variantFlat,
    properties: { ...(baseFlat.properties || {}), ...(variantFlat.properties || {}) },
    required: [...new Set([...(baseFlat.required || []), ...(variantFlat.required || [])])],
  }
  if (!merged.description) merged.description = baseFlat.description
  merged.$choice = {
    raw: rawSchema,
    variants: variants.map((v) => ({ title: v.title, schema: v.schema })),
    selected: chosen.title,
  }
  return { schema: merged, variants, selected: chosen.title }
}

function choiceSelection(schema: any, obj: any): string {
  const variants: Array<{ title: string }> = schema?.$choice?.variants ?? []
  if (!variants.length) return ''
  const current = obj?.__variant
  return variants.some((v) => v.title === current) ? String(current) : (schema.$choice.selected || variants[0].title)
}

function createDefaultValue(schema: any): any {
  if (!schema) return undefined
  if (schema.default !== undefined) return schema.default
  if (schema.type === 'array') return []
  if (isInstanceRefSchema(schema)) return wrapInstanceRefValue({}, instanceRefMeta(schema))
  const variants = choiceVariants(schema)
  if (variants.length) {
    const merged = mergeChoiceVariant(schema, variants[0].title).schema
    const obj: Record<string, any> = { __variant: variants[0].title }
    for (const [key, propSchema] of Object.entries(merged.properties || {})) {
      const value = createDefaultValue(propSchema)
      if (value !== undefined) obj[key] = value
    }
    return obj
  }
  switch (schema.type) {
    case 'object': return {}
    case 'integer':
    case 'number': return 0
    case 'boolean': return false
    case 'string': return schema.enum?.length ? schema.enum[0] : ''
    default: return schema.properties ? {} : undefined
  }
}

/** Structured editor for EcucInstanceReferenceDef values (ValueIref). */
function InstanceReferenceEditor({
  schema,
  value,
  onChange,
}: {
  schema: any
  value: any
  onChange: (next: any) => void
}) {
  const meta = instanceRefMeta(schema)
  const current = normalizeInstanceRefValue(value, meta)
  const contextTypes = meta.destinationContext.map(camelRefType)
  const targetType = camelRefType(meta.destinationType)
  const update = (next: typeof current) => onChange(wrapInstanceRefValue(next, meta))
  const setContext = (index: number, patch: Partial<InstanceRefEntry>) => {
    const next = normalizeInstanceRefValue(current, meta)
    next.ContextElementRef[index] = { ...next.ContextElementRef[index], ...patch }
    update(next)
  }
  const addContext = () => {
    const next = normalizeInstanceRefValue(current, meta)
    const fallbackType = contextTypes[Math.min(next.ContextElementRef.length, Math.max(contextTypes.length - 1, 0))] || targetType
    next.ContextElementRef.push({ type: fallbackType, ref: '' })
    update(next)
  }
  const removeContext = (index: number) => {
    const next = normalizeInstanceRefValue(current, meta)
    next.ContextElementRef.splice(index, 1)
    update(next)
  }
  return (
    <div className="space-y-4">
      <div>
        <div className="flex items-center gap-2 mb-2">
          <span className="text-[11px] font-semibold font-mono">ValueIref</span>
          <Badge variant="outline" className="text-[9px] px-1.5 h-4 font-mono">instance ref</Badge>
        </div>
        <div className="space-y-3 rounded-md border p-3 bg-muted/10">
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-[10.5px] font-mono text-muted-foreground">ContextElementRef</span>
              <button
                type="button"
                className="inline-flex items-center gap-1 text-[10.5px] text-primary hover:underline"
                onClick={addContext}
              >
                <Plus className="h-3 w-3" /> Add context element
              </button>
            </div>
            {current.ContextElementRef.length === 0 && (
              <div className="text-[10.5px] font-mono text-muted-foreground/70 py-1">No context elements</div>
            )}
            <div className="space-y-1.5">
              {current.ContextElementRef.map((entry, index) => (
                <div key={index} className="flex items-center gap-1.5">
                  <Input
                    className="h-7 w-44 text-[10.5px] font-mono shrink-0"
                    placeholder={contextTypes[Math.min(index, Math.max(contextTypes.length - 1, 0))] || 'ContextType'}
                    value={entry.type}
                    list="configui-iref-context-types"
                    onChange={(e) => setContext(index, { type: e.target.value })}
                  />
                  <Input
                    className="h-7 flex-1 text-[10.5px] font-mono"
                    placeholder="/path/to/context/element"
                    value={entry.ref}
                    onChange={(e) => setContext(index, { ref: e.target.value })}
                  />
                  <button
                    type="button"
                    className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-red-400/70 hover:text-red-500 hover:bg-muted"
                    title="Remove context element"
                    onClick={() => removeContext(index)}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          </div>
          <div>
            <div className="text-[10.5px] font-mono text-muted-foreground mb-1.5">TargetRef</div>
            <div className="flex items-center gap-1.5">
              <Input
                className="h-7 w-44 text-[10.5px] font-mono shrink-0"
                placeholder={targetType || 'TargetType'}
                value={current.TargetRef.type}
                list="configui-iref-target-types"
                onChange={(e) => update({ ...current, TargetRef: { ...current.TargetRef, type: e.target.value } })}
              />
              <Input
                className="h-7 flex-1 text-[10.5px] font-mono"
                placeholder="/path/to/target/element"
                value={current.TargetRef.ref}
                onChange={(e) => update({ ...current, TargetRef: { ...current.TargetRef, ref: e.target.value } })}
              />
            </div>
          </div>
        </div>
      </div>
      {contextTypes.length > 0 && (
        <datalist id="configui-iref-context-types">
          {[...new Set([...contextTypes, ...current.ContextElementRef.map((e) => e.type).filter(Boolean)])]
            .map((t) => <option key={t} value={t} />)}
        </datalist>
      )}
      {(targetType || current.TargetRef.type) && (
        <datalist id="configui-iref-target-types">
          {[...new Set([targetType, current.TargetRef.type, ...contextTypes].filter(Boolean))]
            .map((t) => <option key={t} value={t} />)}
        </datalist>
      )}
    </div>
  )
}

// ─── $configRef option resolver ────────────────────────────────
//
// $configRef: '/ComConfig/ComIPduGroup'  → walk component's own
//   configUI.data by the path, collecting entries from arrays or values
//   from primitives.

interface RefOption { label: string; value: string }

/**
 * Resolve an ECUC definition path (`$data: "/AUTOSAR/EcucDefs/<Module>/..."`)
 * by stripping the `/AUTOSAR/EcucDefs` prefix and walking the actual
 * configuration data of the matching component. The prefixed module segment
 * selects the component; the remaining segments index into its config data,
 * with repeated container arrays contributing their instance `shortName`.
 */
function resolveComponentConfigDataOptions(options: {
  refPath: string
  components: any[]
  currentComponent: any
  currentData: any
  currentSchema: any
}): RefOption[] {
  const { refPath, components, currentComponent, currentData, currentSchema } = options
  const parts = String(refPath || '').split('/').filter(Boolean)
  const ecucIndex = parts.findIndex((part) => {
    const lower = part.toLowerCase()
    return lower === 'ecucdefs' || lower === 'ecudefs'
  })
  if (ecucIndex < 0) return []
  const stripped = parts.slice(ecucIndex + 1)
  if (!stripped.length) return []
  const moduleName = stripped[0]
  const target = components.find((c) => c.name === moduleName)
    ?? components.find((c) => String(c.name).toLowerCase() === moduleName.toLowerCase())
    ?? currentComponent
  if (!target) return []
  // The module segment names the component; the remaining segments index
  // into its configuration data.
  const pathSegments = stripped.slice(1)
  if (!pathSegments.length) return []
  const dataRoot = target.id === currentComponent?.id
    ? currentData
    : (target.configUIData ?? {})
  const configSet = target.configUIValueConfigSetName
  const basePath = configSet ? `/${configSet}/${target.name}` : ''
  const lastSegment = pathSegments[pathSegments.length - 1]

  const out: RefOption[] = []
  const seen = new Set<string>()
  const add = (acc: string[], item: any, fallbackName?: string) => {
    const shortName = String(item?.shortName ?? '').trim() || (fallbackName || '').trim()
    if (!shortName) return
    const value = `${basePath}/${[...acc, shortName].join('/')}`
    if (seen.has(value)) return
    seen.add(value)
    out.push({ label: shortName, value })
  }

  // Collect the instances represented by a terminal value (array of
  // containers, a single container object, or a map of `key -> container`).
  const collectTerminal = (node: any, acc: string[], label: string) => {
    if (node == null) return
    if (Array.isArray(node)) {
      node.forEach((item, i) => {
        if (item && typeof item === 'object') add(acc, item, `${label}${i + 1}`)
      })
      return
    }
    if (typeof node !== 'object') return
    if (typeof node.shortName === 'string' && node.shortName.trim()) {
      // Single container instance: its shortName replaces the schema key.
      add(acc.slice(0, -1), node)
      return
    }
    for (const [key, child] of Object.entries(node)) {
      if (child && typeof child === 'object') {
        const shortName = (child as any).shortName
        if (typeof shortName === 'string' && shortName.trim()) add(acc, child)
        else add(acc, { shortName: key })
      }
    }
  }

  const walk = (node: any, idx: number, acc: string[]) => {
    if (node == null) return
    if (idx >= pathSegments.length) {
      collectTerminal(node, acc, lastSegment)
      return
    }
    const segment = pathSegments[idx]
    if (Array.isArray(node)) {
      node.forEach((item, i) => {
        if (!item || typeof item !== 'object') return
        const name = String((item as any).shortName ?? '').trim() || `${segment}${i + 1}`
        walk(item, idx, [...acc, name])
      })
      return
    }
    if (typeof node !== 'object') return
    const key = Object.prototype.hasOwnProperty.call(node, segment)
      ? segment
      : Object.keys(node).find((k) => k.toLowerCase() === segment.toLowerCase())
    if (!key) return
    const next = (node as any)[key]
    if (Array.isArray(next)) {
      walk(next, idx + 1, acc)
    } else {
      walk(next, idx + 1, [...acc, key])
    }
  }

  walk(dataRoot, 0, [])

  // Fallback: if the strict path walk found nothing (e.g. data organised
  // under a different root), locate the target container name anywhere in
  // the module data and collect its instances.
  if (out.length === 0 && lastSegment) {
    const wanted = lastSegment.toLowerCase()
    const scan = (node: any, acc: string[], depth: number) => {
      if (!node || typeof node !== 'object' || depth > 12 || out.length > 0) return
      if (Array.isArray(node)) {
        node.forEach((item, i) => scan(item, [...acc, `${lastSegment}${i + 1}`], depth + 1))
        return
      }
      for (const [key, child] of Object.entries(node)) {
        if (key.toLowerCase() === wanted) {
          collectTerminal(child, acc, lastSegment)
          if (out.length > 0) return
        }
        if (child && typeof child === 'object') scan(child, [...acc, key], depth + 1)
      }
    }
    scan(dataRoot, [], 0)
  }

  return out
}

function resolveConfigRef(refPath: string, schemaRoot: any, dataRoot: any): RefOption[] {
  if (!refPath) return []
  const parts = refPath.split('/').filter(Boolean)
  let curSchema: any = schemaRoot
  let curData: any = dataRoot
  let parentLabel = parts[parts.length - 1] || 'entry'
  for (const part of parts) {
    if (curSchema?.properties?.[part]) {
      curSchema = flattenOneOf(curSchema.properties[part])
      curData = curData?.[part]
      parentLabel = part
    } else if (Array.isArray(curSchema?.items)) {
      curSchema = curSchema?.items?.[0] ?? curSchema?.[0]
      curData = curData?.[part]
      parentLabel = part
    } else if (curSchema?.properties) {
      curSchema = curSchema.properties[part]
      curData = curData?.[part]
      parentLabel = part
    } else if (curData && typeof curData === 'object' && Object.prototype.hasOwnProperty.call(curData, part)) {
      // Schema no longer describes this segment — keep resolving against the
      // current component's configuration data so `/path` markers still work.
      curData = curData[part]
      curSchema = undefined
      parentLabel = part
    } else {
      return []
    }
  }
  const out: RefOption[] = []
  const push = (label: string, value: string) => {
    if (!out.some((item) => item.value === value)) out.push({ label, value })
  }

  // Pick the display name for a $configRef dropdown option.
  // Only item.shortName is authoritative — we do NOT scan for arbitrary
  // "name" / "id" keys because those pick up msgId, handleId, etc. and turn
  // the dropdown into numbers. If shortName is not set, fall back to the
  // default label derived from the array property name + index.
  const pickDisplayName = (item: any, idx: number): string => {
    if (item == null) return `${parentLabel}${idx + 1}`
    if (typeof item !== 'object') return String(item)
    if (item.shortName) return String(item.shortName)
    if (item.name) return String(item.name)
    return `${parentLabel}${idx + 1}`
  }

  const addFromArray = (arr: any[]) => {
    for (let i = 0; i < arr.length; i++) {
      const label = pickDisplayName(arr[i], i)
      push(label, label)  // value = label — match by shortName
    }
  }

  if (Array.isArray(curData)) {
    addFromArray(curData)
  } else if (typeof curData === 'object' && curData != null) {
    if (curData.shortName) {
      // Path points at a single named instance.
      push(String(curData.shortName), String(curData.shortName))
    }
    if (curSchema?.properties) {
      for (const [k, v] of Object.entries(curSchema.properties) as [string, any][]) {
        const val = flattenOneOf(v)
        const nested = curData?.[k]
        if (val?.type === 'array' && Array.isArray(nested)) {
          parentLabel = k
          addFromArray(nested)
        }
      }
    } else {
      for (const [k, nested] of Object.entries(curData) as [string, any][]) {
        if (Array.isArray(nested)) {
          parentLabel = k
          addFromArray(nested)
        }
      }
    }
  } else if (curData !== undefined && curData !== null && !curSchema) {
    const value = String(curData)
    if (value) push(value, value)
  }
  return out
}

/**
 * JSON Schema numeric keywords must be JSON numbers. Some generated schemas
 * contain strings like `"-INF"` (or non-finite numbers), which makes Ajv reject
 * the whole schema; drop non-finite bounds and coerce numeric strings.
 */
function sanitizeSchemaNumber(value: any): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return undefined
    const upper = trimmed.toUpperCase()
    if (['INF', 'INFTY', 'INFINITY', '+INF', '+INFTY', '+INFINITY'].includes(upper)) return Infinity
    if (['-INF', '-INFTY', '-INFINITY'].includes(upper)) return -Infinity
    const num = Number(trimmed)
    return Number.isFinite(num) ? num : undefined
  }
  return undefined
}

const NUMERIC_KEYWORDS = new Set([
  'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf',
])

// Merge oneOf/anyOf variants into the parent schema so all choice fields are editable
function flattenOneOf(schema: any): any {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return schema
  const union = schema.oneOf || schema.anyOf
  if (union && Array.isArray(union)) {
    // Nested choice (titled oneOf variants) must keep its union so the tree
    // can show a variant selector instead of merging every variant's fields.
    if (choiceVariants(schema).length > 0) {
      const preserved: any = {}
      for (const [k, v] of Object.entries(schema)) {
        if (k === 'oneOf' || k === 'anyOf') {
          preserved[k] = Array.isArray(v) ? v.map((variant: any) => flattenOneOf(variant)) : v
        } else if (k === 'properties' && v && typeof v === 'object') {
          preserved[k] = Object.fromEntries(
            Object.entries(v).map(([pk, pv]) => [pk, flattenOneOf(pv)]),
          )
        } else if (NUMERIC_KEYWORDS.has(k) && typeof v !== 'boolean') {
          const num = sanitizeSchemaNumber(v)
          if (num !== undefined && Number.isFinite(num)) preserved[k] = num
        } else {
          preserved[k] = flattenOneOf(v)
        }
      }
      return preserved
    }
    const { oneOf, anyOf, ...base } = schema
    const merged: any = { ...base, properties: { ...(schema.properties || {}) } }
    for (const variant of union) {
      if (variant && typeof variant === 'object') {
        const v = flattenOneOf(variant)
        if (v.properties && typeof v.properties === 'object') {
          Object.assign(merged.properties, v.properties)
        }
        if (v.type && !merged.type) merged.type = v.type
      }
    }
    return flattenOneOf(merged)
  }
  const out: any = {}
  for (const [k, v] of Object.entries(schema)) {
    if (NUMERIC_KEYWORDS.has(k) && typeof v !== 'boolean') {
      const num = sanitizeSchemaNumber(v)
      if (num !== undefined && Number.isFinite(num)) out[k] = num
      continue
    }
    out[k] = k === 'properties' && v && typeof v === 'object'
      ? Object.fromEntries(Object.entries(v).map(([pk, pv]) => [pk, flattenOneOf(pv)]))
      : flattenOneOf(v)
  }
  return out
}

interface UINode {
  id: string
  parentId: string
  label: string
  type: 'object' | 'array' | 'primitive'
  schema: any
  depth: number
}

// Build flat tree nodes. Data-driven: array items expose their schema
// children (objects / object arrays) below the item row to keep hierarchy.
function buildNodes(schema: any, data: any, parentId = '', parentPath = '', depth = 0): UINode[] {
  if (!schema?.properties || isInstanceRefSchema(schema)) return []
  const out: UINode[] = []
  // Tree sections are shown in reverse declaration order.
  const entries = (Object.entries(schema.properties) as [string, any][]).reverse()
  for (const [key, rawVal] of entries) {
    const id = parentPath ? `${parentPath}.${key}` : key
    if (rawVal?.type !== 'array' && isInstanceRefSchema(rawVal, key)) {
      out.push({ id, parentId, label: key, type: 'object', schema: rawVal, depth })
      continue
    }
    const variants = choiceVariants(rawVal)
    if (variants.length) {
      const itemData = getNested(data, id.split('.'))
      const selected = choiceSelection({ $choice: { variants, selected: variants[0].title } }, itemData)
      const merged = mergeChoiceVariant(rawVal, selected).schema
      out.push({ id, parentId, label: key, type: 'object', schema: merged, depth })
      out.push(...buildNodes(merged, data, id, id, depth + 1))
      continue
    }
    const val = flattenOneOf(rawVal)
    if (isObjectSchema(val)) {
      out.push({ id, parentId, label: key, type: 'object', schema: val, depth })
      out.push(...buildNodes(val, data, id, id, depth + 1))
    } else if (val?.type === 'array' && !isPrimitiveArraySchema(val)) {
      out.push({ id, parentId, label: key, type: 'array', schema: val, depth })
      const arr = getNested(data, id.split('.'))
      const count = Array.isArray(arr) ? arr.length : 0
      const rawItemSchema = val.items || {}
      const itemVariants = choiceVariants(rawItemSchema)
      for (let i = 0; i < count; i++) {
        const itemId = `${id}[${i}]`
        let itemSchema = flattenOneOf(rawItemSchema)
        if (itemVariants.length) {
          const itemData = getNested(data, itemId.split('.'))
          const selected = choiceSelection({ $choice: { variants: itemVariants, selected: itemVariants[0].title } }, itemData)
          itemSchema = mergeChoiceVariant(rawItemSchema, selected).schema
        }
        out.push(...buildNodes(itemSchema, data, itemId, itemId, depth + 2))
      }
    }
    // primitives and primitive arrays are rendered in the right panel of
    // their parent object/array item — never show them as tree nodes
  }
  return out
}

// Collect object/array node ids under a newly created array item so the
// whole sub-tree can be auto-expanded
function collectExpandableIds(schema: any, basePath: string): string[] {
  const out: string[] = []
  const walk = (s: any, parentPath: string) => {
    if (!s?.properties) return
    for (const [key, rawVal] of Object.entries(s.properties) as [string, any][]) {
      const val = flattenOneOf(rawVal)
      if (isPrimitiveArraySchema(val)) continue
      const id = parentPath ? `${parentPath}.${key}` : key
      if (isObjectSchema(val)) {
        out.push(id)
        walk(val, id)
      } else if (val?.type === 'array') {
        out.push(id)
      }
    }
  }
  walk(schema, basePath)
  return out
}

// ─── Fallback renderer ─────────────────────────────────────────

function FallbackControl(props: any) {
  const { schema, path, data } = props
  return (
    <Field>
      <FieldLabel>{schema.title || path?.split('.').pop() || path}</FieldLabel>
      <FieldContent>
        <div className="text-[11px] text-muted-foreground p-2 border rounded bg-muted/20 whitespace-pre-wrap break-all font-mono">
          {data !== undefined ? JSON.stringify(data, null, 2) : '(empty)'}
        </div>
      </FieldContent>
    </Field>
  )
}

function ArrayWrapper(props: any) {
  const { schema, path, data } = props
  const items: any[] = Array.isArray(data) ? data : []
  return (
    <Field>
      <FieldLabel>{schema.title || path?.split('.').pop() || path}</FieldLabel>
      <FieldContent>
        {items.length === 0 && (
          <div className="text-[11px] text-muted-foreground p-2 border rounded bg-muted/20">(empty)</div>
        )}
        {items.map((item: any, idx: number) => (
          <div key={idx} className="border rounded p-2 mb-2 bg-card">
            <div className="text-[10px] font-medium text-muted-foreground mb-1">[{idx}]</div>
            <div className="text-[11px] font-mono whitespace-pre-wrap break-all">{JSON.stringify(item, null, 2)}</div>
          </div>
        ))}
      </FieldContent>
    </Field>
  )
}

// ─── Hex/Dec number input ──────────────────────────────────────
// Shared number input with a small Hex/Dec toggle on the right.
// Internal model is always decimal; hex display converts on the fly.

function HexDecInput({
  value,
  onChange,
  className = '',
  disabled = false,
}: {
  value: number | undefined | null
  onChange: (v: number | undefined) => void
  className?: string
  disabled?: boolean
}) {
  const [mode, setMode] = useState<'dec' | 'hex'>('dec')
  const [draft, setDraft] = useState<string>(() =>
    value === undefined || value === null ? '' : mode === 'hex' ? value.toString(16).toUpperCase() : String(value)
  )

  // Sync draft when external value changes (switching component, etc.)
  useEffect(() => {
    if (value === undefined || value === null) setDraft('')
    else if (mode === 'hex') setDraft(value.toString(16).toUpperCase())
    else setDraft(String(value))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value])

  // Safe call — JsonForms renderers may leave onChange undefined if the
  // tester over-matches, so never assume it's a function.
  const emit = (v: number | undefined) => {
    if (typeof onChange === 'function') onChange(v)
  }

  const commit = (text: string) => {
    const trimmed = text.trim()
    if (trimmed === '' || trimmed === '-') {
      emit(undefined)
      return
    }
    // Auto-detect 0x / 0X hex prefix even in Dec mode — switch to Hex mode,
    // strip the prefix, and parse as hex.
    const hasHexPrefix = /^0[xX]/.test(trimmed)
    const effectiveMode: 'dec' | 'hex' = hasHexPrefix ? 'hex' : mode
    const clean = hasHexPrefix ? trimmed.slice(2) : trimmed
    if (hasHexPrefix) setMode('hex')
    const parsed = effectiveMode === 'hex'
      ? parseInt(clean, 16)
      : Number(clean)
    if (isNaN(parsed)) return
    emit(parsed)
  }

  const onInputChange = (raw: string) => {
    // Filter characters per mode before updating draft.
    // Dec allows digits, optional leading minus, optional single dot.
    // Hex allows optional 0x prefix + hex digits.
    let filtered = raw
    if (mode === 'dec') {
      // keep only 0-9, '-', '.' — allow leading minus and one dot
      filtered = raw.replace(/[^0-9.\-]/g, '')
      const dotIdx = filtered.indexOf('.')
      if (dotIdx !== -1) filtered = filtered.slice(0, dotIdx + 1) + filtered.slice(dotIdx + 1).replace(/\./g, '')
      const minusIdx = filtered.indexOf('-')
      if (minusIdx > 0) filtered = filtered.replace(/-/g, '')
    } else {
      // hex — allow optional 0x prefix + [0-9a-fA-F]
      const match = raw.match(/^0[xX]?[0-9a-fA-F]*$/)
      if (match) filtered = raw
      else if (raw === '0' || raw === '0x' || raw === '0X') filtered = raw
      else {
        // preserve leading 0x if present, then only keep hex digits
        const prefix = /^0[xX]/.test(raw) ? raw.slice(0, 2) : ''
        filtered = prefix + raw.slice(prefix.length).replace(/[^0-9a-fA-F]/g, '')
      }
    }
    setDraft(filtered)
  }

  const toggleMode = () => {
    const newMode = mode === 'dec' ? 'hex' : 'dec'
    setMode(newMode)
    if (value !== undefined && value !== null) {
      setDraft(newMode === 'hex' ? value.toString(16).toUpperCase() : String(value))
    }
  }

  return (
    <div className={`flex items-center gap-1 ${className}`}>
      <input
        type="text"
        disabled={disabled}
        value={draft}
        onChange={(e) => onInputChange(e.target.value)}
        onBlur={() => commit(draft)}
        onKeyDown={(e) => { if (e.key === 'Enter') { commit(draft); (e.target as HTMLInputElement).blur() } }}
        className="h-8 flex-1 rounded-md border border-input bg-background px-2 text-[11px] font-mono focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50"
        placeholder={mode === 'hex' ? '0xA' : '0'}
      />
      <div className="flex h-8 rounded-md border border-input overflow-hidden shrink-0">
        <button
          type="button"
          disabled={disabled}
          onClick={() => { if (mode !== 'dec') toggleMode() }}
          className={`px-2 text-[10px] font-mono font-semibold transition-colors
            ${mode === 'dec' ? 'bg-primary text-primary-foreground' : 'bg-muted hover:bg-accent'}
            ${disabled ? 'opacity-50 cursor-not-allowed' : ''}
          `}
          title="Decimal"
        >Dec</button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => { if (mode !== 'hex') toggleMode() }}
          className={`px-2 text-[10px] font-mono font-semibold transition-colors border-l border-input
            ${mode === 'hex' ? 'bg-primary text-primary-foreground' : 'bg-muted hover:bg-accent'}
            ${disabled ? 'opacity-50 cursor-not-allowed' : ''}
          `}
          title="Hexadecimal"
        >Hex</button>
      </div>
    </div>
  )
}

// JsonForms renderer for number / integer fields — wraps HexDecInput.
// Must be wrapped in withJsonFormsControlProps to get handleChange(path, value)
// injected from the JsonForms context (same as ShadcnNumberControlContext).
function JsonFormsHexDecControl({
  data,
  schema,
  path,
  handleChange,
  visible = true,
  enabled = true,
  label,
  errors,
}: any) {
  if (!visible) return null
  const currentValue = data !== undefined && data !== null && data !== '' ? Number(data) : undefined
  return (
    <div className="space-y-1">
      <div className="text-[11px] font-medium font-mono">
        {label || schema?.title}
      </div>
      <HexDecInput
        value={currentValue}
        disabled={!enabled}
        onChange={(v) => handleChange(path, v)}
      />
      {errors && <div className="text-[10px] text-destructive font-mono">{errors}</div>}
    </div>
  )
}

const JsonFormsHexDecRenderer = withJsonFormsControlProps(JsonFormsHexDecControl)

const allRenderers = [
  { tester: rankWith(15, schemaTypeIs('number')), renderer: JsonFormsHexDecRenderer },
  { tester: rankWith(15, schemaTypeIs('integer')), renderer: JsonFormsHexDecRenderer },
  ...shadcnRenderers,
  { tester: rankWith(10, uiTypeIs('ArrayControl')), renderer: ArrayWrapper },
  { tester: rankWith(1, () => true), renderer: FallbackControl },
]

// ─── Primitive array editor (arrays of string/number/boolean/enum/ref) ──

function PrimitiveArrayEditor({
  label, description, schema, value, onChange, refOptions, isReference,
}: {
  label: string
  description?: string
  schema: any
  value: any
  onChange: (next: any[]) => void
  refOptions?: RefOption[]
  isReference?: boolean
}) {
  const items = Array.isArray(value) ? value : []
  const isBoolean = schema?.type === 'boolean'
  const isNumber = schema?.type === 'number' || schema?.type === 'integer'
  const refUnavailable = !!isReference && (!refOptions || refOptions.length === 0)
  // EcucReferenceDef arrays always render as a reference picker; other
  // arrays only become dropdowns when $data / $configRef options exist.
  const useSelect = !!isReference || (!!refOptions && refOptions.length > 0)

  // For ref-backed arrays, each value may only appear once. Collect values
  // picked by sibling rows so we can disable them in the current row's
  // dropdown (preventing duplicate $configRef / $data entries).
  const siblingValues = useMemo(() => {
    if (!useSelect) return new Set<string>()
    const s = new Set<string>()
    for (const v of items) {
      if (v !== undefined && v !== null && v !== '') s.add(String(v))
    }
    return s
  }, [items, useSelect])

  const setAt = (idx: number, v: any) => {
    const next = [...items]
    next[idx] = v
    onChange(next)
  }

  return (
    <Field>
      <FieldLabel>
        <span className="flex items-center gap-2">
          <span>{label}</span>
          <Badge variant="outline" className="text-[9px] px-1.5 h-4 font-mono">array</Badge>
          <span className="text-[9px] text-muted-foreground font-mono">{items.length} item(s)</span>
        </span>
      </FieldLabel>
      <FieldContent>
        {description && (
          <p className="text-[10px] text-muted-foreground font-mono leading-relaxed break-words">{description}</p>
        )}
        {refUnavailable ? (
          <div className="text-[10.5px] text-muted-foreground font-mono p-2 border rounded bg-muted/20">
            No reference entries defined yet.
            {referenceDefinition(schema) && (
              <> Create instances for <code>{referenceDefinition(schema)}</code> or import the matching ECUC YAML first.</>
            )}
          </div>
        ) : (
          <>
            {items.length === 0 && (
              <div className="text-[11px] text-muted-foreground p-2 border rounded bg-muted/20">(empty)</div>
            )}
            {items.map((item: any, idx: number) => (
              <div key={idx} className="flex items-center gap-2">
                <span className="text-[10px] font-mono text-muted-foreground w-5 shrink-0">{idx + 1}</span>
                {useSelect ? (
                  <select
                    className="h-8 flex-1 rounded-md border border-input bg-background px-2 text-[11px] font-mono"
                    value={item ?? ''}
                    onChange={(e) => setAt(idx, e.target.value)}
                  >
                    <option value="">--</option>
                    {(refOptions || []).map((o) => {
                      // Disable options that are already picked by other rows in
                      // the same ref-backed array — $configRef / $data entries
                      // must be unique within an array.
                      const isSiblingPick = siblingValues.has(o.value) && String(item) !== o.value
                      return (
                        <option key={o.value} value={o.value} disabled={isSiblingPick}>
                          {o.label}{isSiblingPick ? '  (used)' : ''}
                        </option>
                      )
                    })}
                  </select>
                ) : isBoolean ? (
                  <input
                    type="checkbox"
                    className="h-4 w-4"
                    checked={!!item}
                    onChange={(e) => setAt(idx, e.target.checked)}
                  />
                ) : isNumber ? (
                  <HexDecInput
                    className="flex-1"
                    value={item === '' || item === undefined || item === null ? undefined : Number(item)}
                    onChange={(v) => setAt(idx, v)}
                  />
                ) : (
                  <Input
                    className="h-8 flex-1 text-[11px] font-mono"
                    type="text"
                    value={item ?? ''}
                    onChange={(e) => setAt(idx, e.target.value)}
                  />
                )}
                <button
                  type="button"
                  className="inline-flex items-center justify-center w-6 h-6 text-red-400/60 hover:text-red-500"
                  title="Remove item"
                  onClick={() => onChange(items.filter((_, i) => i !== idx))}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 text-[11px] w-fit"
              onClick={() => onChange([...items, createDefaultValue(schema)])}
            >
              <Plus className="h-3 w-3 mr-1" />
              Add item
            </Button>
          </>
        )}
      </FieldContent>
    </Field>
  )
}

// ─── Main Dialog ───────────────────────────────────────────────

export interface ConfigUITools {
  /** Snapshot of the live config data currently edited in the form. */
  getData: () => any
  /** Replace the live config data (e.g. after importing a YAML file). */
  importData: (data: any) => void
}

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** When true, render as an inline panel (no modal shell) for the workbench layout. */
  embedded?: boolean
  /** Receives the editor actions so a host toolbar can drive this editor. */
  onToolsChange?: (tools: ConfigUITools) => void
}

export function ConfigUIDialog({ open, onOpenChange, embedded = false, onToolsChange }: Props) {
  const {
    selectedComponentId,
    components,
    updateComponentConfigUI,
    updateComponentConfigUIData,
  } = useEditorStore()

  const component = components.find(c => c.id === selectedComponentId)
  const schema = component?.configUI && typeof component.configUI === 'object' ? component.configUI : null

  const [data, setData] = useState<any>({})
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  // Resizable split between the config tree and the content pane.
  const [treeWidth, setTreeWidth] = useState(290)
  const resizeRef = useRef<{ startX: number; startW: number } | null>(null)
  const onResizeStart = useCallback((e: React.PointerEvent) => {
    e.preventDefault()
    resizeRef.current = { startX: e.clientX, startW: treeWidth }
    const onMove = (ev: PointerEvent) => {
      if (!resizeRef.current) return
      const next = resizeRef.current.startW + (ev.clientX - resizeRef.current.startX)
      setTreeWidth(Math.max(180, Math.min(560, next)))
    }
    const onUp = () => {
      resizeRef.current = null
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }, [treeWidth])

  // SWC Editor workspace changes (other tab / route) bump this so `$data`
  // AUTOSAR-tag dropdowns re-read the Path index from localStorage.
  const [swcRevision, setSwcRevision] = useState(0)
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === STORAGE_KEYS.swcSession) {
        setSwcRevision((v) => v + 1)
      }
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  // Resolve `$data` / `$configRef` / `$reference` options.
  // - `$data: "/AUTOSAR/EcucDefs/..."` → strip the prefix, find the matching
  //   component by module name, then walk that component's configuration data
  //   for selectable container instances
  // - other `$data: "/..."` → entries found in this component's own data
  // - `$data: "MODE-DECLARATION"` (AUTOSAR XML tag) → objects indexed in the
  //   SWC Editor Path table for the matching YAML class (`!ModeDeclaration`).
  const resolveDataMarkerOptions = useCallback((refPath: string): RefOption[] => {
    if (!refPath) return []
    const parts = refPath.split('/').filter(Boolean)
    const ecucIndex = parts.findIndex((part) => {
      const lower = part.toLowerCase()
      return lower === 'ecucdefs' || lower === 'ecudefs'
    })
    if (ecucIndex >= 0) {
      const direct = resolveComponentConfigDataOptions({
        refPath,
        components,
        currentComponent: component,
        currentData: data,
        currentSchema: schema,
      })
      if (direct.length) return direct
      const moduleName = parts[ecucIndex + 1] || component?.name || ''
      const target = components.find(c => c.name === moduleName && c.configUI) ?? component
      if (target?.configUI) {
        const configSet = target.configUIValueConfigSetName
        const relative = parts.slice(ecucIndex + 2)
        const normalized = relative.length
          ? `/AUTOSAR/EcucDefs/${moduleName}/${relative.join('/')}`
          : ''
        if (!normalized) return []
        return resolveDataReference({
          refPath: normalized,
          moduleName,
          schemaRoot: target.configUI,
          dataRoot: target.id === component?.id ? data : (target.configUIData ?? {}),
          basePath: configSet ? `/${configSet}/${target.name}` : undefined,
        })
      }
      return []
    }
    if (refPath.startsWith('/')) {
      return resolveConfigRef(refPath, schema ?? {}, data)
    }
    // AUTOSAR XML tag foreign reference, e.g. "MODE-DECLARATION".
    const swcOptions = resolveSwcTagOptions(refPath)
    if (swcOptions.length) {
      return swcOptions.map(({ label, value }) => ({ label, value }))
    }
    return resolveConfigRef(refPath, schema ?? {}, data)
    // swcRevision invalidates the memoized options when the cached SWC
    // workspace changes.
  }, [components, schema, data, component, swcRevision])

  const resolveFieldOptions = useCallback((fieldSchema: any): RefOption[] => {
    if (!fieldSchema) return []
    if (isReferenceSchema(fieldSchema)) {
      const refPath = referenceDefinition(fieldSchema)
      if (refPath) return resolveDataMarkerOptions(refPath)
    }
    if (typeof fieldSchema.$data === 'string' && fieldSchema.$data) {
      return resolveDataMarkerOptions(fieldSchema.$data)
    }
    if (typeof fieldSchema.$configRef === 'string' && fieldSchema.$configRef) {
      return resolveConfigRef(fieldSchema.$configRef, schema ?? {}, data)
    }
    return []
  }, [schema, data, resolveDataMarkerOptions])

  // Reset local state whenever the dialog opens or the component/schema changes
  useEffect(() => {
    if (!open) return
    const initialData = component?.configUIData ? structuredClone(component.configUIData) : {}
    setData(initialData)
    setSelectedId(null)
    const ns = buildNodes(schema, initialData)
    setExpanded(new Set(ns.filter(n => n.depth === 0 && n.type !== 'primitive').map(n => n.id)))
  }, [open, component?.id, schema])

  // Configuration data is persisted to its owning component automatically.
  // Skip the first pass after a component switch so stale data is never written
  // into the newly selected component (the reset effect above loads its data).
  const persistedComponentRef = useRef<string | null | undefined>(component?.id)
  const persistedDataRef = useRef<string | null>(null)
  useEffect(() => {
    if (!component || !schema) return
    const serialized = JSON.stringify(data)
    if (persistedComponentRef.current !== component.id) {
      persistedComponentRef.current = component.id
      persistedDataRef.current = serialized
      return
    }
    if (persistedDataRef.current === serialized) return
    persistedDataRef.current = serialized
    updateComponentConfigUIData(component.id, data)
  })

  const nodes = useMemo(() => buildNodes(schema, data), [schema, data])
  const selectedNode = nodes.find(n => n.id === selectedId)

  const toggleExpand = useCallback((id: string) => {
    setExpanded(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])

  const handleImportFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    if (!component) return
    const reader = new FileReader()
    reader.onload = () => {
      try {
        const text = String(reader.result || '').trim()
        const parsed = JSON.parse(text)
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return
        if (!parsed.properties || typeof parsed.properties !== 'object') return
        updateComponentConfigUI(component.id, parsed)
        updateComponentConfigUIData(component.id, parsed.default || {})
      } catch {
        // Silently ignore bad JSON — user can try again
      }
    }
    reader.onerror = () => {}
    reader.readAsText(file)
    e.target.value = ''
  }

  const handleSave = () => {
    if (!component) return
    updateComponentConfigUIData(component.id, data)
    if (!embedded) onOpenChange(false)
  }

  // Publish actions to a host toolbar (workbench) so the Config UI tools can
  // live in one global toolbar instead of a panel-local one.
  const toolsRef = useRef<ConfigUITools | null>(null)
  toolsRef.current = {
    getData: () => structuredClone(data),
    importData: (next: any) => {
      if (!component || !next || typeof next !== 'object' || Array.isArray(next)) return
      setData(structuredClone(next))
      setSelectedId(null)
    },
  }
  useEffect(() => {
    if (onToolsChange && toolsRef.current) onToolsChange(toolsRef.current)
  })

  // Add an item to an array node and auto-expand the new sub-tree
  const addArrayItem = (node: UINode, currentCount: number) => {
    const itemId = `${node.id}[${currentCount}]`
    const rawItemSchema = node.schema.items || {}
    const variants = choiceVariants(rawItemSchema)
    const itemSchema = variants.length
      ? mergeChoiceVariant(rawItemSchema, variants[0].title).schema
      : flattenOneOf(rawItemSchema)
    // Persist a default shortName on the new instance immediately: the
    // config tree displays `${label}${n}` even before it is edited, and
    // `$data` reference dropdowns need a stable container name.
    const base = createDefaultValue(rawItemSchema)
    const existing = getNested(data, node.id.split('.'))
    const usedNames = new Set(
      (Array.isArray(existing) ? existing : [])
        .map((it: any, i: number) => String(it?.shortName ?? `${node.label}${i + 1}`)),
    )
    let name = `${node.label}${currentCount + 1}`
    let suffix = currentCount + 1
    while (usedNames.has(name)) {
      suffix += 1
      name = `${node.label}${suffix}`
    }
    const isContainerItem = !isInstanceRefSchema(rawItemSchema, node.label)
      && (isObjectSchema(flattenOneOf(rawItemSchema)) || choiceVariants(rawItemSchema).length > 0)
    const item = isContainerItem && base && typeof base === 'object' && !Array.isArray(base)
      ? { ...base, shortName: name }
      : base
    setData((prev: any) => pushArray(prev, node.id.split('.'), item))
    setExpanded((prev: Set<string>) => new Set([
      ...prev,
      node.id,
      itemId,
      ...collectExpandableIds(itemSchema, itemId),
    ]))
  }

  // Merge a partial change into an object (idx === null) or into array element idx
  const mergeIntoObject = (path: string[], idx: number | null, patch: Record<string, any>, replace = false) => {
    setData((prev: any) => {
      if (idx === null) {
        const existing = getNested(prev, path) || {}
        return setNested(prev, path, replace ? patch : { ...existing, ...patch })
      }
      const arr = getNested(prev, path)
      const next = [...(Array.isArray(arr) ? arr : [])]
      next[idx] = replace ? patch : { ...(next[idx] ?? {}), ...patch }
      return setNested(prev, path, next)
    })
  }

  if (!component) return null

  // ─── Shared object editor: leaf primitives + primitive arrays ──
  const renderObjectEditor = (
    objSchema: any,
    currentObj: any,
    formKey: string,
    header: React.ReactNode,
    onChangeObj: (patch: Record<string, any>) => void,
    onReplaceObj?: (next: Record<string, any>) => void
  ) => {
    const plainLeafProps: Record<string, any> = {}
    const refLeafProps: Array<{ key: string; schema: any; options: RefOption[] }> = []
    const primArrProps: Record<string, any> = {}
    for (const [key, rawVal] of Object.entries(objSchema.properties || {}) as [string, any][]) {
      if (key.startsWith('__')) continue
      if (isInstanceRefSchema(rawVal, key)) continue
      const val = flattenOneOf(rawVal)
      if (val?.type === 'array') {
        const itemsVal = flattenOneOf(val.items || {})
        if (isPrimitiveSchema(itemsVal) || isReferenceSchema(val)) primArrProps[key] = { ...val, items: itemsVal }
        continue
      }
      if (isObjectSchema(val)) continue
      const opts = resolveFieldOptions(val)
      if (opts.length > 0 || isReferenceSchema(val, key)) refLeafProps.push({ key, schema: val, options: opts })
      else plainLeafProps[key] = val
    }
    const plainLeafKeys = Object.keys(plainLeafProps)
    const formData: Record<string, any> = {}
    for (const key of plainLeafKeys) {
      formData[key] = currentObj?.[key] !== undefined ? currentObj[key] : createDefaultValue(plainLeafProps[key])
    }
    const required = (objSchema.required || []).filter((k: string) => plainLeafKeys.includes(k))
    const primArrKeys = Object.keys(primArrProps)
    const hasContent = plainLeafKeys.length > 0 || refLeafProps.length > 0 || primArrKeys.length > 0
    const choice = objSchema?.$choice
    const choiceVariantList: Array<{ title: string }> = choice?.variants ?? []
    const selectedVariant = choiceSelection(objSchema, currentObj)
    const onChangeVariant = (title: string) => {
      if (!choice?.raw || !onReplaceObj) return
      const nextMerged = mergeChoiceVariant(choice.raw, title).schema
      const { oneOf, anyOf, ...rawBase } = choice.raw
      const baseProps = flattenOneOf({ ...rawBase, properties: { ...(rawBase.properties || {}) } }).properties || {}
      const nextObj: Record<string, any> = {}
      for (const [key, value] of Object.entries(currentObj || {})) {
        if (key === '__variant' || key === 'shortName' || Object.prototype.hasOwnProperty.call(baseProps, key)) {
          nextObj[key] = value
        }
      }
      nextObj.__variant = title
      for (const [key, propSchema] of Object.entries(nextMerged.properties || {})) {
        if (!Object.prototype.hasOwnProperty.call(nextObj, key)) {
          const defaultValue = createDefaultValue(propSchema)
          if (defaultValue !== undefined) nextObj[key] = defaultValue
        }
      }
      onReplaceObj(nextObj)
    }

    return (
      <>
        {header}
        {choiceVariantList.length > 0 && (
          <div className="flex items-center gap-2 mb-3">
            <span className="text-[10.5px] font-mono text-muted-foreground shrink-0 w-20">oneOf</span>
            <select
              className="h-8 flex-1 rounded-md border border-input bg-background px-2 text-[11px] font-mono"
              value={selectedVariant}
              onChange={(e) => onChangeVariant(e.target.value)}
            >
              {choiceVariantList.map((variant) => (
                <option key={variant.title} value={variant.title}>{variant.title}</option>
              ))}
            </select>
          </div>
        )}
        {!hasContent ? (
          <div className="text-[11px] text-muted-foreground font-mono p-3 border rounded bg-muted/20">
            This section contains only sub-sections. Expand it in the tree to configure them.
          </div>
        ) : (
          <div className="space-y-4">
            {plainLeafKeys.length > 0 && (
              <JsonForms
                key={formKey}
                schema={{ type: 'object', properties: plainLeafProps, required }}
                data={formData}
                renderers={allRenderers}
                cells={shadcnCells}
                onChange={({ data: d }) => onChangeObj(d || {})}
              />
            )}
            {refLeafProps.map(({ key, schema: fSchema, options }) => (
              <Field key={`${formKey}.${key}`}>
                <FieldLabel>
                  <span className="flex items-center gap-2">
                    <span>{fSchema.title || key}</span>
                    <Badge variant="outline" className="text-[9px] px-1.5 h-4 font-mono">ref</Badge>
                  </span>
                </FieldLabel>
                <FieldContent>
                  {fSchema.description && (
                    <p className="text-[10px] text-muted-foreground font-mono leading-relaxed break-words">{fSchema.description}</p>
                  )}
                  {options.length === 0 ? (
                    <div className="text-[10.5px] text-muted-foreground font-mono p-2 border rounded bg-muted/20">
                      No reference entries defined yet.
                      {typeof fSchema.$configRef === 'string' && (
                        <> Create entries for <code>{fSchema.$configRef}</code> in the tree first.</>
                      )}
                      {typeof referenceDefinition(fSchema) === 'string' && referenceDefinition(fSchema) !== '' && (
                        <> Create instances for <code>{referenceDefinition(fSchema)}</code> or import the matching ECUC YAML first.</>
                      )}
                      {typeof fSchema.$data === 'string' && !referenceDefinition(fSchema) && (
                        <> Create instances for <code>{fSchema.$data}</code> or import the matching ECUC YAML first.</>
                      )}
                    </div>
                  ) : (
                    <select
                      className="h-8 w-full rounded-md border border-input bg-background px-2 text-[11px] font-mono"
                      value={currentObj?.[key] ?? ''}
                      onChange={(e) => onChangeObj({ [key]: e.target.value })}
                    >
                      <option value="">--</option>
                      {options.map((o) => (
                        <option key={o.value} value={o.value}>{o.label}</option>
                      ))}
                    </select>
                  )}
                </FieldContent>
              </Field>
            ))}
            {primArrKeys.map(key => {
              const sch = primArrProps[key]
              const itemsOpts = resolveFieldOptions(sch.items)
              return (
                <PrimitiveArrayEditor
                  key={`${formKey}.${key}`}
                  label={sch.title || key}
                  description={sch.description}
                  schema={sch.items}
                  value={currentObj?.[key]}
                  onChange={(nextArr) => onChangeObj({ [key]: nextArr })}
                  refOptions={itemsOpts}
                  isReference={isReferenceSchema(sch.items)}
                />
              )
            })}
          </div>
        )}
      </>
    )
  }

  // ─── Tree node rendering ────────────────────────────────────
  const renderNode = (node: UINode): React.ReactNode => {
    const isExpanded = expanded.has(node.id)
    const isSelected = selectedId === node.id
    const children = nodes.filter(n => n.parentId === node.id)

    if (node.type === 'array') {
      const arrValue = getNested(data, node.id.split('.'))
      const arrItems: any[] = Array.isArray(arrValue) ? arrValue : []
      return (
        <div key={node.id}>
          <div
            className={`flex items-center gap-1 cursor-pointer text-[11px] py-0.5 rounded-sm transition-colors ${isSelected
              ? 'bg-primary/10 text-primary'
              : 'text-muted-foreground/80 hover:text-foreground hover:bg-muted/40'
              }`}
            style={{ paddingLeft: `${6 + node.depth * 12}px` }}
            onClick={() => {
              setSelectedId(node.id)
              if (!isExpanded) toggleExpand(node.id)
            }}
          >
            <span className="w-3.5 shrink-0 flex items-center justify-center">
              <span
                onClick={(e) => { e.stopPropagation(); toggleExpand(node.id) }}
                className="flex items-center justify-center"
              >
                {isExpanded
                  ? <ChevronDown className="h-3 w-3 text-muted-foreground/50" />
                  : <ChevronRight className="h-3 w-3 text-muted-foreground/50" />}
              </span>
            </span>

            <List className="h-3 w-3 shrink-0 text-sky-500/70" />
            <span className="truncate flex-1 font-mono text-[10.5px]">{node.label}</span>
            <span className="text-[9px] font-mono text-muted-foreground/60 bg-muted px-1 rounded">
              {arrItems.length}
            </span>
          </div>

          {isExpanded && (
            <div>
              {arrItems.map((_, idx) => {
                const itemId = `${node.id}[${idx}]`
                const itemChildren = nodes.filter(n => n.parentId === itemId)
                const itemExpanded = expanded.has(itemId)
                const isItemSelected = selectedId === itemId
                const arrPath = node.id.split('.')
                const arrData = getNested(data, arrPath)
                const itemData = Array.isArray(arrData) ? arrData[idx] : undefined
                const treeLabel = itemData?.shortName || `${node.label}${idx + 1}`
                return (
                  <div key={itemId}>
                    <div
                      className={`flex items-center gap-1 cursor-pointer text-[11px] py-0.5 rounded-sm transition-colors ${isItemSelected
                        ? 'bg-primary/10 text-primary'
                        : 'text-muted-foreground/70 hover:text-foreground hover:bg-muted/40'
                        }`}
                      style={{ paddingLeft: `${6 + (node.depth + 1) * 12}px` }}
                      onClick={() => {
                        setSelectedId(itemId)
                        if (itemChildren.length > 0 && !itemExpanded) toggleExpand(itemId)
                      }}
                    >
                      <span className="w-3.5 shrink-0 flex items-center justify-center">
                        {itemChildren.length > 0 ? (
                          <span
                            onClick={(e) => { e.stopPropagation(); toggleExpand(itemId) }}
                            className="flex items-center justify-center"
                          >
                            {itemExpanded
                              ? <ChevronDown className="h-3 w-3 text-muted-foreground/50" />
                              : <ChevronRight className="h-3 w-3 text-muted-foreground/50" />}
                          </span>
                        ) : <span className="w-3.5" />}
                      </span>
                      <span className="text-[9px] font-mono text-sky-500/80 min-w-[14px] text-center">{idx + 1}</span>
                      <span className="truncate flex-1 font-mono text-[10.5px]">{treeLabel}</span>
                      <span
                        className="inline-flex items-center justify-center w-4 h-4 text-red-400/60 hover:text-red-500 cursor-pointer"
                        title="Remove item"
                        onClick={(e) => {
                          e.stopPropagation()
                          setData((prev: any) => removeArrayAt(prev, node.id.split('.'), idx))
                          if (selectedId === itemId) setSelectedId(node.id)
                        }}
                      >
                        <X className="h-3 w-3" />
                      </span>
                    </div>
                    {/* Nested object / object-array children of this item */}
                    {itemExpanded && itemChildren.map(renderNode)}
                  </div>
                )
              })}
              <div
                className="flex items-center gap-1 text-[10.5px] text-sky-600 cursor-pointer hover:bg-muted/40 py-0.5 rounded-sm"
                style={{ paddingLeft: `${6 + (node.depth + 1) * 12}px` }}
                onClick={() => addArrayItem(node, arrItems.length)}
              >
                <Plus className="h-3 w-3" />
                <span>Add item</span>
              </div>
            </div>
          )}
        </div>
      )
    }

    // object / primitive node
    const hasChildren = node.type === 'object' ? children.length > 0 : false
    return (
      <div key={node.id}>
        <div
          className={`flex items-center gap-1 cursor-pointer text-[11px] py-0.5 rounded-sm transition-colors ${isSelected
            ? 'bg-primary/10 text-primary'
            : 'text-muted-foreground/80 hover:text-foreground hover:bg-muted/40'
            }`}
          style={{ paddingLeft: `${6 + node.depth * 12}px` }}
          onClick={() => {
            setSelectedId(node.id)
            if (hasChildren && !isExpanded) toggleExpand(node.id)
          }}
        >
          <span className="w-3.5 shrink-0 flex items-center justify-center">
            {hasChildren ? (
              <span
                onClick={(e) => { e.stopPropagation(); toggleExpand(node.id) }}
                className="flex items-center justify-center"
              >
                {isExpanded
                  ? <ChevronDown className="h-3 w-3 text-muted-foreground/50" />
                  : <ChevronRight className="h-3 w-3 text-muted-foreground/50" />}
              </span>
            ) : <span className="w-3.5" />}
          </span>

          {node.type === 'object' && <FileJson className="h-3 w-3 shrink-0 text-primary/70" />}

          <span className="truncate flex-1 font-mono text-[10.5px]">{node.label}</span>
        </div>

        {isExpanded && node.type === 'object' && children.map(renderNode)}
      </div>
    )
  }

  // ─── Right panel content ───────────────────────────────────
  const renderContent = () => {
    if (!selectedId) {
      return (
        <div className="flex flex-col items-center justify-center h-full text-muted-foreground/50 gap-3">
          <FileJson className="h-10 w-10 opacity-20" />
          <p className="text-[12px] font-mono">Select a section from the tree</p>
        </div>
      )
    }

    const itemMatch = selectedId.match(/^(.*)\[(\d+)\]$/)
    if (itemMatch) {
      // Array item
      const arrayId = itemMatch[1]
      const idx = parseInt(itemMatch[2], 10)
      const arrayNode = nodes.find(n => n.id === arrayId)
      if (!arrayNode || arrayNode.type !== 'array') return null
      const path = arrayId.split('.')
      const arr = getNested(data, path)
      const rawItemsSchema = arrayNode.schema.items || {}
      const itemValue = Array.isArray(arr) ? arr[idx] : undefined
      const itemVariantList = choiceVariants(rawItemsSchema)
      const itemsSchema = itemVariantList.length
        ? mergeChoiceVariant(
            rawItemsSchema,
            choiceSelection({ $choice: { variants: itemVariantList, selected: itemVariantList[0].title } }, itemValue),
          ).schema
        : flattenOneOf(rawItemsSchema)

      if (isInstanceRefSchema(itemsSchema, arrayNode.label)) {
        return (
          <div className="p-5">
            <div className="mb-4 pb-3 border-b">
              <div className="flex items-center gap-2">
                <span className="text-[13px] font-semibold">{arrayNode.label}[{idx}]</span>
                <Badge variant="outline" className="text-[9px] px-1.5 h-4 font-mono">instance ref</Badge>
              </div>
              {itemsSchema.description && (
                <p className="text-[10px] text-muted-foreground mt-1 font-mono leading-relaxed break-words">
                  {itemsSchema.description}
                </p>
              )}
            </div>
            <InstanceReferenceEditor
              schema={itemsSchema}
              value={itemValue}
              onChange={(nextValue) => {
                const next = [...(Array.isArray(arr) ? arr : [])]
                next[idx] = nextValue
                setData((prev: any) => setNested(prev, path, next))
              }}
            />
          </div>
        )
      }

      if (isPrimitiveSchema(itemsSchema)) {
        const isBoolean = itemsSchema.type === 'boolean'
        const isNumber = itemsSchema.type === 'number' || itemsSchema.type === 'integer'
        const itemRefOpts = resolveFieldOptions(itemsSchema)
        const useRefSelect = itemRefOpts.length > 0
        return (
          <div className="p-5">
            <div className="mb-4 pb-3 border-b">
              <div className="text-[13px] font-semibold">
                {arrayNode.label}[{idx}]
              </div>
              {itemsSchema.description && (
                <p className="text-[10px] text-muted-foreground mt-1 font-mono leading-relaxed break-words">
                  {itemsSchema.description}
                </p>
              )}
            </div>
            <Field>
              <FieldLabel>
                <span className="flex items-center gap-2">
                  <span>{arrayNode.label}[{idx}]</span>
                  {useRefSelect && (
                    <Badge variant="outline" className="text-[9px] px-1.5 h-4 font-mono">ref</Badge>
                  )}
                </span>
              </FieldLabel>
              <FieldContent>
                {useRefSelect ? (
                  <select
                    className="h-8 w-full rounded-md border border-input bg-background px-2 text-[11px] font-mono"
                    value={itemValue ?? ''}
                    onChange={(e) => {
                      const next = [...(Array.isArray(arr) ? arr : [])]
                      next[idx] = e.target.value
                      setData((prev: any) => setNested(prev, path, next))
                    }}
                  >
                    <option value="">--</option>
                    {itemRefOpts.map((o) => (
                      <option key={o.value} value={o.value}>{o.label}</option>
                    ))}
                  </select>
                ) : isBoolean ? (
                  <input
                    type="checkbox"
                    checked={!!itemValue}
                    onChange={(e) => {
                      const next = [...(Array.isArray(arr) ? arr : [])]
                      next[idx] = e.target.checked
                      setData((prev: any) => setNested(prev, path, next))
                    }}
                  />
                ) : isNumber ? (
                  <HexDecInput
                    value={itemValue === '' || itemValue === undefined || itemValue === null ? undefined : Number(itemValue)}
                    onChange={(v) => {
                      const next = [...(Array.isArray(arr) ? arr : [])]
                      next[idx] = v
                      setData((prev: any) => setNested(prev, path, next))
                    }}
                  />
                ) : (
                  <Input
                    className="h-8 text-[11px] font-mono"
                    type="text"
                    value={itemValue ?? ''}
                    onChange={(e) => {
                      const next = [...(Array.isArray(arr) ? arr : [])]
                      next[idx] = e.target.value
                      setData((prev: any) => setNested(prev, path, next))
                    }}
                  />
                )}
              </FieldContent>
            </Field>
          </div>
        )
      }

      // Object item: leaf primitives + primitive arrays (objects/object arrays in tree)
      const defaultShortName = `${arrayNode.label}${idx + 1}`
      const currentShortName = itemValue?.shortName ?? defaultShortName
      // Detect duplicate shortName within this array for the red warning.
      const arrForCheck = Array.isArray(arr) ? arr : []
      const duplicatesInArray = arrForCheck.map((it, j) => it?.shortName ?? `${arrayNode.label}${j + 1}`)
      const otherOccurrences = duplicatesInArray.filter((sn, j) => j !== idx && sn === currentShortName)
      const isDuplicate = otherOccurrences.length > 0
      const header = (
        <div className="mb-4 pb-3 border-b space-y-2">
          <div className="flex items-center gap-2">
            <span className="text-[13px] font-semibold">{arrayNode.label}[{idx}]</span>
            <Badge variant="outline" className="text-[9px] px-1.5 h-4 font-mono">object</Badge>
          </div>
          {itemsSchema.description && (
            <p className="text-[10px] text-muted-foreground font-mono leading-relaxed break-words">
              {itemsSchema.description}
            </p>
          )}
          <div className="flex items-center gap-2">
            <span className="text-[10.5px] font-mono text-muted-foreground shrink-0 w-20">ShortName</span>
            <Input
              className={`h-8 text-[11px] font-mono ${isDuplicate ? 'border-destructive focus-visible:ring-destructive' : ''}`}
              type="text"
              value={currentShortName}
              onChange={(e) => {
                const val = e.target.value.trim() || defaultShortName
                const next = [...(Array.isArray(arr) ? arr : [])]
                const merged = { ...(next[idx] || {}), shortName: val }
                next[idx] = merged
                setData((prev: any) => setNested(prev, path, next))
              }}
              placeholder={defaultShortName}
            />
          </div>
          {isDuplicate && (
            <p className="text-[10.5px] font-mono text-destructive">
              ShortName "{currentShortName}" already exists in this array — {otherOccurrences.length + 1} items share this name. $configRef will resolve ambiguously.
            </p>
          )}
        </div>
      )
      return (
        <div className="p-5">
          {renderObjectEditor(
            itemsSchema,
            itemValue ?? {},
            `${arrayId}[${idx}]`,
            header,
            (patch) => mergeIntoObject(path, idx, patch),
            (next) => mergeIntoObject(path, idx, next, true)
          )}
        </div>
      )
    }

    if (!selectedNode) return null
    const path = selectedNode.id.split('.')

    // Primitive leaf
    if (selectedNode.type === 'primitive') {
      const leafKey = path[path.length - 1]
      const rawValue = getNested(data, path)
      const currentValue = rawValue !== undefined ? rawValue : createDefaultValue(selectedNode.schema)
      const refOpts = resolveFieldOptions(selectedNode.schema)
      return (
        <div className="p-5">
          <div className="mb-4 pb-3 border-b">
            <div className="flex items-center gap-2">
              <span className="text-[13px] font-semibold">{selectedNode.label}</span>
              <Badge variant="outline" className="text-[9px] px-1.5 h-4 font-mono">
                {refOpts.length > 0 ? 'ref' : (selectedNode.schema?.type || 'value')}
              </Badge>
            </div>
            {selectedNode.schema?.description && (
              <p className="text-[10px] text-muted-foreground mt-1 font-mono leading-relaxed break-words">
                {selectedNode.schema.description}
              </p>
            )}
          </div>
          {refOpts.length > 0 ? (
            <Field>
              <FieldLabel>{selectedNode.label}</FieldLabel>
              <FieldContent>
                <select
                  className="h-8 w-full rounded-md border border-input bg-background px-2 text-[11px] font-mono"
                  value={currentValue ?? ''}
                  onChange={(e) => setData((prev: any) => setNested(prev, path, e.target.value))}
                >
                  <option value="">--</option>
                  {refOpts.map((o) => (
                    <option key={o.value} value={o.value}>{o.label}</option>
                  ))}
                </select>
              </FieldContent>
            </Field>
          ) : (
            <JsonForms
              key={selectedNode.id}
              schema={{ type: 'object', properties: { [leafKey]: selectedNode.schema } }}
              data={{ [leafKey]: currentValue }}
              renderers={allRenderers}
              cells={shadcnCells}
              onChange={({ data: d }) => {
                setData((prev: any) => setNested(prev, path, d?.[leafKey]))
              }}
            />
          )}
        </div>
      )
    }

    // Object node
    if (selectedNode.type === 'object') {
      const currentObj = getNested(data, path) || {}
      const isIref = isInstanceRefSchema(selectedNode.schema, selectedNode.label)
      const header = (
        <div className="mb-4 pb-3 border-b">
          <div className="flex items-center gap-2">
            <span className="text-[13px] font-semibold">{selectedNode.label}</span>
            <Badge variant="outline" className="text-[9px] px-1.5 h-4 font-mono">
              {isIref ? 'instance ref' : 'object'}
            </Badge>
          </div>
          {selectedNode.schema.description && (
            <p className="text-[10px] text-muted-foreground mt-1 font-mono leading-relaxed break-words">
              {selectedNode.schema.description}
            </p>
          )}
        </div>
      )
      if (isIref) {
        return (
          <div className="p-5">
            {header}
            <InstanceReferenceEditor
              schema={selectedNode.schema}
              value={currentObj}
              onChange={(nextValue) => setData((prev: any) => setNested(prev, path, nextValue))}
            />
          </div>
        )
      }
      return (
        <div className="p-5">
          {renderObjectEditor(
            selectedNode.schema,
            currentObj,
            selectedNode.id,
            header,
            (patch) => mergeIntoObject(path, null, patch),
            (next) => mergeIntoObject(path, null, next, true)
          )}
        </div>
      )
    }

    // Array node selected
    const arr = getNested(data, path)
    const items: any[] = Array.isArray(arr) ? arr : []
    return (
      <div className="p-5">
        <div className="mb-4 pb-3 border-b">
          <div className="flex items-center gap-2">
            <span className="text-[13px] font-semibold">{selectedNode.label}</span>
            <Badge variant="outline" className="text-[9px] px-1.5 h-4 font-mono">array</Badge>
            <span className="text-[10px] text-muted-foreground font-mono">{items.length} item(s)</span>
          </div>
          {selectedNode.schema.description && (
            <p className="text-[10px] text-muted-foreground mt-1 font-mono leading-relaxed break-words">
              {selectedNode.schema.description}
            </p>
          )}
        </div>
        {items.length === 0 ? (
          <div className="text-[11px] text-muted-foreground font-mono p-3 border rounded bg-muted/20">
            No items. Use the Add item button in the tree.
          </div>
        ) : (
          <div className="space-y-1">
            {items.map((item: any, idx: number) => (
              <div
                key={idx}
                className="flex items-center gap-2 px-2 py-1.5 border rounded cursor-pointer hover:bg-muted/40"
                onClick={() => setSelectedId(`${selectedNode.id}[${idx}]`)}
              >
                <span className="text-[10px] font-mono text-muted-foreground w-5">{idx + 1}</span>
                <span className="text-[11px] font-mono truncate flex-1">
                  {typeof item === 'object' ? JSON.stringify(item).slice(0, 120) : String(item)}
                </span>
                <span
                  className="text-red-400/60 hover:text-red-500"
                  onClick={(e) => {
                    e.stopPropagation()
                    setData((prev: any) => removeArrayAt(prev, path, idx))
                  }}
                >
                  <X className="h-3.5 w-3.5" />
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    )
  }

  // ─── Reusable render pieces (modal shell + embedded panel) ───
  const hiddenInputs = (
    <>
      <input
        ref={fileInputRef}
        type="file"
        accept=".json,application/json"
        className="hidden"
        onChange={handleImportFile}
      />
    </>
  )

  const actionButtons = (
    <>
      <Button
        size="sm"
        variant="outline"
        className="h-8 text-[11px] bg-blue-500/10 text-blue-600 border-blue-500/30 hover:bg-blue-500/20 hover:text-blue-700 dark:text-blue-300"
        title={schema ? 'Replace the current ConfigUI with a new JSON Schema file' : 'Import a JSON Schema file'}
        onClick={() => fileInputRef.current?.click()}
      >
        <Upload className="h-3.5 w-3.5 mr-1.5" />
        {schema ? 'UpdateUI' : 'ImportUI'}
      </Button>
      {schema && (
        <Button size="sm" className="h-8 text-[11px]" onClick={handleSave}>
          <Save className="h-3.5 w-3.5 mr-1.5" />
          Save
        </Button>
      )}
    </>
  )

  const titleBlock = (
    <div className="flex items-center gap-2 min-w-0">
      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
        <Braces className="h-3.5 w-3.5" />
      </span>
      <span className="text-[13px] font-semibold shrink-0">Config UI</span>
      <span className="font-mono text-[11px] text-muted-foreground truncate">— {component.name}</span>
    </div>
  )

  const renderEditorBody = (extraClass = '') => (
    <div className={'flex flex-1 min-h-0 min-w-0 ' + extraClass}>
      {/* Tree — width is resizable via the divider on its right */}
      <div
        style={{ width: treeWidth }}
        className="thin-scroll shrink-0 select-none overflow-y-auto overflow-x-hidden border-r border-border/70 py-1 pr-3"
      >
        {schema && nodes.filter(n => n.parentId === '').map(renderNode)}
      </div>
      {/* Drag handle — resize the tree / content split */}
      <div
        role="separator"
        aria-orientation="vertical"
        title="Drag to resize tree"
        onPointerDown={onResizeStart}
        className="group/handle relative -ml-1 w-1 shrink-0 cursor-col-resize"
      >
        <span className="pointer-events-none absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-transparent transition-colors group-hover/handle:bg-primary/60 group-active/handle:bg-primary" />
      </div>
      {/* Content */}
      <div className="thin-scroll min-w-0 flex-1 overflow-y-auto overflow-x-hidden">
        {schema && renderContent()}
      </div>
    </div>
  )

  // Embedded inline panel — used by the workbench (no modal shell, no local
  // toolbar; actions are driven from the workbench's global toolbar).
  if (embedded) {
    return (
      <div className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden">
        {hiddenInputs}
        {renderEditorBody()}
      </div>
    )
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="sm:max-w-5xl max-h-[88vh] p-0 gap-0 overflow-hidden"
        onPointerDownOutside={(e) => e.preventDefault()}
        onInteractOutside={(e) => e.preventDefault()}
      >
        {hiddenInputs}
        <DialogHeader className="px-5 py-3 border-b shrink-0">
          <DialogTitle>{titleBlock}</DialogTitle>
        </DialogHeader>
        {renderEditorBody('h-[calc(88vh-130px)]')}
        <div className="flex items-center justify-end gap-2 px-5 py-3 border-t shrink-0">
          <Button size="sm" variant="outline" className="h-8 text-[11px]" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          {actionButtons}
        </div>
      </DialogContent>
    </Dialog>
  )
}
