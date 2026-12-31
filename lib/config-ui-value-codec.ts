/**
 * ECUC value YAML <-> ConfigUI data codec.
 *
 * The Config UI stores values in a plain object shaped by the JSON Schema
 * (containers are object/array properties, instances carry `shortName`).
 * Mentor/ArcticCore style configuration files use tagged ECUC value YAML:
 *
 *   ConfigSet:
 *     Dem: !EcucModuleConfigurationValues
 *       Containers:
 *         DemGeneral: !EcucContainerValue
 *           ParameterValues:
 *             EcucNumericalParamValue:
 *               - DefinitionRef: &EcucBooleanParamDef /.../DemDevErrorDetect
 *                 Value: 1
 *
 * This module keeps the original YAML document (AST) as the export template,
 * so tags, anchors, ordering, comments and untouched values survive a
 * ConfigUI round trip byte for byte. Values changed through ConfigUI are
 * written back onto the matching AST scalar nodes.
 */

import * as yaml from 'js-yaml'

const ECUC_TAGS = [
  'EcucValueCollection',
  'EcucModuleConfigurationValues',
  'EcucContainerValue',
  'EcucNumericalParamValue',
  'EcucTextualParamValue',
  'EcucBooleanParamValue',
  'EcucReferenceValue',
  'EcucInstanceReferenceValue',
]

function mappingTag(tagName: string) {
  return yaml.defineMappingTag<Map<string, any>, Record<string, any>>(`!${tagName}`, {
    create: () => new Map<string, any>(),
    addPair: (carrier: Map<string, any>, key: unknown, value: unknown) => { carrier.set(String(key), value); return '' },
    has: (carrier: Map<string, any>, key: unknown) => carrier.has(String(key)),
    keys: (result: Record<string, any>) => Object.keys(result),
    get: (result: Record<string, any>, key: unknown) => result[String(key)],
    finalize: (carrier: Map<string, any>) => Object.fromEntries(carrier),
    identify: () => false,
  })
}

const VALUE_SCHEMA = new yaml.Schema([
  ...yaml.CORE_SCHEMA.tags,
  ...ECUC_TAGS.map(mappingTag),
])

/** Extract leading comment lines (e.g. `# AUTOSAR: 4.2.2`). */
function leadingComments(text: string): string {
  const lines: string[] = []
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*#/.test(line)) lines.push(line)
    else break
  }
  return lines.length ? `${lines.join('\n')}\n` : ''
}

export interface ParsedEcucYaml {
  text: string
  documents: any[]
  root: any
  configSetName: string
  modules: Record<string, any>
  commentPrefix: string
}

/** Parse an ECUC value YAML into a plain object while retaining its AST. */
export function parseEcucYaml(text: string): ParsedEcucYaml {
  const documents = yaml.eventsToAst(yaml.parseEvents(text, {}), {
    source: text,
    schema: VALUE_SCHEMA,
  })
  const plain = yaml.load(text, { schema: VALUE_SCHEMA }) as any
  const configSetName = Object.keys(plain || {})[0] || ''
  const configSet = plain?.[configSetName] || {}
  const modules: Record<string, any> = {}
  for (const [key, value] of Object.entries(configSet)) {
    if (key === 'ECU_CONFIGURATION_' || key === 'ECU_CONFIGURATION') continue
    if (value && typeof value === 'object' && 'Containers' in (value as any)) {
      modules[key] = value
    }
  }
  return { text, documents, root: documents[0]?.contents, configSetName, modules, commentPrefix: leadingComments(text) }
}

/* ------------------------------------------------------------------ */
/* Schema path resolution                                              */
/* ------------------------------------------------------------------ */

function unwrapSchema(schema: any): any {
  if (!schema || typeof schema !== 'object') return schema
  if (Array.isArray(schema.items)) return unwrapSchema(schema.items[0])
  if (schema.items) return unwrapSchema(schema.items)
  return schema
}

function mergedSchema(schema: any): any {
  const base = unwrapSchema(schema)
  if (!base || typeof base !== 'object') return base
  const variants = (base.oneOf || base.anyOf) as any[] | undefined
  if (!variants?.length) return base
  const properties: Record<string, any> = { ...(base.properties || {}) }
  for (const variant of variants) {
    const v = mergedSchema(variant)
    if (v?.properties) Object.assign(properties, v.properties)
  }
  const { oneOf, anyOf, ...rest } = base
  return { ...rest, properties }
}

interface PathStep {
  segment: string
  schema: any
  /** true for oneOf variant titles that do not create a data level. */
  variant: boolean
  /** true when the property is an array of container instances. */
  repeat: boolean
}

/** Resolve `/.../EcucDefs/<Module>/A/B` into schema steps, tolerating CHOICE variants. */
export function resolveSchemaSteps(schemaRoot: any, segments: string[]): {
  steps: PathStep[]
  schema: any
  rawSchema: any
  unresolved: string[]
} {
  let cur: any = schemaRoot
  const steps: PathStep[] = []
  const unresolved: string[] = []

  for (const segment of segments) {
    const raw = unwrapSchema(cur)
    const merged = mergedSchema(raw)
    if (merged?.properties && Object.prototype.hasOwnProperty.call(merged.properties, segment)) {
      const next = merged.properties[segment]
      steps.push({
        segment,
        schema: next,
        variant: false,
        repeat: !!(next?.type === 'array' || !!next?.items),
      })
      cur = next
      continue
    }

    const variants = (raw?.oneOf || raw?.anyOf) as any[] | undefined
    if (variants?.length) {
      const byTitle = variants.find((v) => v?.title === segment)
      if (byTitle) {
        steps.push({ segment, schema: byTitle, variant: true, repeat: false })
        cur = byTitle
        continue
      }
      const byProperty = variants.find((v) => v?.properties && Object.prototype.hasOwnProperty.call(v.properties, segment))
      if (byProperty) {
        const next = byProperty.properties[segment]
        steps.push({
          segment,
          schema: next,
          variant: false,
          repeat: !!(next?.type === 'array' || !!next?.items),
        })
        cur = next
        continue
      }
    }

    // Unknown segment: keep the current schema level so the remaining path can
    // still be resolved. This happens for definitions absent from the schema.
    unresolved.push(segment)
    steps.push({ segment, schema: cur, variant: true, repeat: false })
  }

  return { steps, schema: mergedSchema(cur), rawSchema: unwrapSchema(cur), unresolved }
}

export function definitionSegments(definitionRef: string, moduleName: string): string[] {
  const parts = String(definitionRef || '').split('/').filter(Boolean)
  const moduleIndex = parts.lastIndexOf(moduleName)
  if (moduleIndex < 0) return []
  return parts.slice(moduleIndex + 1)
}

function stepKey(step: PathStep, shortName?: string): string {
  return step.repeat ? `${step.segment}[${shortName ?? ''}]` : step.segment
}

function readAtPath(data: any, keys: string[]): any {
  let cur = data
  for (const key of keys) {
    if (cur == null) return undefined
    const m = key.match(/^(.+)\[(.*)\]$/)
    if (m) {
      const arr = cur[m[1]]
      if (!Array.isArray(arr)) return undefined
      cur = m[2] ? arr.find((x: any) => x?.shortName === m[2]) : arr[0]
    } else {
      cur = cur[key]
    }
  }
  return cur
}

function writeAtPath(data: any, keys: string[], value: any): void {
  let cur = data
  for (let i = 0; i < keys.length - 1; i++) {
    const key = keys[i]
    const m = key.match(/^(.+)\[(.*)\]$/)
    if (m) {
      if (!Array.isArray(cur[m[1]])) cur[m[1]] = []
      let item = m[2] ? cur[m[1]].find((x: any) => x?.shortName === m[2]) : cur[m[1]][0]
      if (!item) {
        item = { shortName: m[2] }
        cur[m[1]].push(item)
      }
      cur = item
    } else {
      if (cur[key] == null || typeof cur[key] !== 'object') cur[key] = {}
      cur = cur[key]
    }
  }
  const last = keys[keys.length - 1]
  const m = last.match(/^(.+)\[(.*)\]$/)
  if (m) {
    if (!Array.isArray(cur[m[1]])) cur[m[1]] = []
    const idx = m[2] ? cur[m[1]].findIndex((x: any) => x?.shortName === m[2]) : 0
    // Keep the caller's object reference intact: the caller fills parameter
    // and reference values onto this object after writing it into the tree.
    const stored = value && typeof value === 'object' ? value : value
    if (stored && typeof stored === 'object' && m[2] && !stored.shortName) stored.shortName = m[2]
    if (idx >= 0) cur[m[1]][idx] = stored
    else cur[m[1]].push(stored)
  } else {
    cur[last] = value
  }
}

/* ------------------------------------------------------------------ */
/* Instance reference + choice helpers                                 */
/* ------------------------------------------------------------------ */

/** OneOf/anyOf object variants carrying a title (ECUC choice containers). */
export function choiceVariants(schema: any): Array<{ title: string; schema: any }> {
  if (!schema || typeof schema !== 'object') return []
  const union = schema.oneOf || schema.anyOf
  if (!Array.isArray(union)) return []
  const out: Array<{ title: string; schema: any }> = []
  for (const variant of union) {
    if (variant && typeof variant === 'object' && typeof variant.title === 'string') {
      out.push({ title: variant.title, schema: variant })
    }
  }
  return out.length === union.length ? out : []
}

function camelToken(token: string): string {
  return String(token || '')
    .replace(/\*/g, '')
    .toLowerCase()
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('')
}

export interface InstanceRefSchemaMeta {
  destinationContext: string[]
  destinationType: string
}

export function instanceRefMeta(schema: any): InstanceRefSchemaMeta {
  const raw = schema?.type === 'array' ? schema.items : schema
  const meta = raw?.$instanceRef
  if (meta && typeof meta === 'object') {
    const destinationContext = Array.isArray(meta.destinationContext)
      ? meta.destinationContext.map((x: any) => String(x))
      : []
    return {
      destinationContext,
      destinationType: meta.destinationType ? String(meta.destinationType) : '',
    }
  }
  // Legacy schemas: instance refs were plain strings with `$data` holding an
  // ARXML destination type token instead of an `/EcucDefs/...` path.
  const legacy = typeof raw?.$data === 'string' && raw.$data && !raw.$data.startsWith('/')
    ? raw.$data
    : ''
  return { destinationContext: [], destinationType: legacy }
}

const LEGACY_INSTANCE_REF_DESTS = new Set([
  'AUTOSAR-DATA-PROTOTYPE',
  'APPLICATION-COMPOSITE-ELEMENT-DATA-PROTOTYPE',
  'IMPLEMENTATION-DATA-TYPE-ELEMENT',
  'VARIABLE-DATA-PROTOTYPE',
  'PARAMETER-DATA-PROTOTYPE',
  'NV-DATA-PROTOTYPE',
])

export function isInstanceRefSchema(schema: any, keyName = ''): boolean {
  if (!schema || typeof schema !== 'object') return false
  const raw = schema.type === 'array' ? schema.items : schema
  if (!raw || typeof raw !== 'object') return false
  if (raw.$instanceRef) return true
  if (typeof raw.$data !== 'string' || !raw.$data || raw.$data.startsWith('/')) return false
  if (keyName) return /InstanceRef$/i.test(keyName)
  return LEGACY_INSTANCE_REF_DESTS.has(raw.$data)
}

/** Destination definition path of an EcucReferenceDef (ValueRef) field. */
export function referenceDefinition(schema: any): string {
  const raw = schema?.type === 'array' ? schema.items : schema
  if (!raw || typeof raw !== 'object') return ''
  const mark = raw.$reference
  if (typeof mark === 'string' && mark === 'EcucReferenceDef') {
    return typeof raw.$data === 'string' ? raw.$data : ''
  }
  if (mark && typeof mark === 'object' && mark.type === 'EcucReferenceDef') {
    return typeof mark.destinationRef === 'string' ? mark.destinationRef : ''
  }
  // Legacy schemas only carry the destination definition path in `$data`.
  if (typeof raw.$data === 'string' && raw.$data.startsWith('/')) return raw.$data
  return ''
}

/** True when the schema describes an EcucReferenceDef (single or array). */
export function isReferenceSchema(schema: any, keyName = ''): boolean {
  const raw = schema?.type === 'array' ? schema.items : schema
  if (!raw || typeof raw !== 'object') return false
  if (raw.$reference !== undefined) {
    const mark = raw.$reference
    if (typeof mark === 'string') return mark === 'EcucReferenceDef'
    return !!mark && typeof mark === 'object' && mark.type === 'EcucReferenceDef'
  }
  // Legacy fallback: `$data` holding an ECUC definition path (not a destination
  // type token such as `VARIABLE-DATA-PROTOTYPE`) marks a plain ECUC reference.
  if (typeof raw.$data === 'string' && raw.$data.startsWith('/')) return true
  if (keyName && /Reference$|Ref$/i.test(keyName) && typeof raw.$data === 'string' && raw.$data) {
    return raw.$data.startsWith('/')
  }
  return false
}

export interface InstanceRefEntry {
  type: string
  ref: string
}

export interface InstanceRefValue {
  ContextElementRef: InstanceRefEntry[]
  TargetRef: InstanceRefEntry
}

function toInstanceRefEntry(raw: any, fallbackType: string): InstanceRefEntry {
  if (raw && typeof raw === 'object') {
    return {
      type: String(raw.type ?? raw.tag ?? raw.anchor ?? fallbackType ?? ''),
      ref: String(raw.ref ?? raw.value ?? raw.path ?? ''),
    }
  }
  return { type: fallbackType || '', ref: raw === undefined || raw === null ? '' : String(raw) }
}

/** Accept both the structured shape and legacy string/array shapes. */
export function normalizeInstanceRefValue(value: any, meta?: InstanceRefSchemaMeta): InstanceRefValue {
  const inner = value && typeof value === 'object' && value.ValueIref !== undefined
    ? value.ValueIref
    : (value || {})
  const contexts = meta?.destinationContext || []
  const rawContext = inner?.ContextElementRef
  const list = Array.isArray(rawContext) ? rawContext : rawContext === undefined || rawContext === null ? [] : [rawContext]
  const ContextElementRef = list.map((item: any, index: number) => {
    const fallback = camelToken(contexts[Math.min(index, Math.max(contexts.length - 1, 0))] || contexts[0] || '')
    return toInstanceRefEntry(item, fallback)
  })
  const targetType = camelToken(meta?.destinationType || '')
  const TargetRef = toInstanceRefEntry(inner?.TargetRef, targetType)
  return { ContextElementRef, TargetRef }
}

export function wrapInstanceRefValue(value: any, meta?: InstanceRefSchemaMeta): { ValueIref: InstanceRefValue } {
  return { ValueIref: normalizeInstanceRefValue(value, meta) }
}

interface ContainerSchemaInfo {
  keys: string[]
  schema: any
  rawSchema: any
  variantTitle: string
  segments: string[]
}

function containerSchemaInfo(moduleName: string, visit: ContainerVisit, schemaRoot: any): ContainerSchemaInfo {
  const segments = definitionSegments(visit.node?.DefinitionRef, moduleName)
  const resolved = resolveSchemaSteps(schemaRoot, segments)
  const names = { ...visit.ancestorShortNames, [segments[segments.length - 1] || '']: visit.shortName }
  const keys = resolved.steps
    .filter((step) => !step.variant)
    .map((step) => stepKey(step, names[step.segment]))
  const last = resolved.steps[resolved.steps.length - 1]
  const variantTitle = last?.variant && last.segment === visit.shortName ? last.segment : ''
  return { keys, schema: resolved.schema, rawSchema: resolved.rawSchema, variantTitle, segments }
}

function astAnchor(node: any): string {
  const anchor = node?.anchor
  return typeof anchor === 'string' ? anchor.replace(/^&/, '') : ''
}

function makeScalarNode(value: string, anchor?: string): any {
  const node: any = { kind: 'scalar', value: value === undefined || value === null ? '' : String(value), tag: 'tag:yaml.org,2002:str' }
  if (anchor) node.anchor = anchor
  return node
}

function referenceAstQueues(astNode: any, category: string): Record<string, any[]> {
  const out: Record<string, any[]> = {}
  const refs = astValue(astNode, 'ReferenceValues')
  const catValue = astValue(refs, category)
  for (const entryNode of astList(catValue)) {
    if (!entryNode || entryNode.kind !== 'mapping') continue
    const name = lastSegment(scalarString(astValue(entryNode, 'DefinitionRef')))
    if (!name) continue
    if (!out[name]) out[name] = []
    out[name].push(entryNode)
  }
  return out
}

function extractInstanceRefFromAst(entryAst: any, plainValue: any, meta: InstanceRefSchemaMeta): { ValueIref: InstanceRefValue } | null {
  const fallback = normalizeInstanceRefValue(plainValue, meta)
  const valueIrefAst = astValue(entryAst, 'ValueIref')
  if (!valueIrefAst) return { ValueIref: fallback }
  const ctxAst = astValue(valueIrefAst, 'ContextElementRef')
  const ctxItems = astList(ctxAst)
  const ContextElementRef = fallback.ContextElementRef.map((entry, index) => {
    const node = ctxItems[index]
    const anchor = astAnchor(node)
    return anchor ? { ...entry, type: anchor } : entry
  })
  // If AST has more context entries than the plain fallback (should not happen),
  // rebuild from AST anchors and plain scalar values.
  if (ctxItems.length > ContextElementRef.length) {
    for (let i = ContextElementRef.length; i < ctxItems.length; i += 1) {
      const node = ctxItems[i]
      const scalar = astScalar(node)
      if (scalar) {
        const rel = camelToken(meta.destinationContext[Math.min(i, meta.destinationContext.length - 1)] || '')
        ContextElementRef.push({ type: astAnchor(node) || rel, ref: String(scalar.value ?? '') })
      }
    }
  }
  const targetAst = astValue(valueIrefAst, 'TargetRef')
  const targetAnchor = astAnchor(targetAst)
  // ContextElementRef may be scalar when only one entry exists.
  if (ctxItems.length === 1 && astScalar(ctxItems[0]) && fallback.ContextElementRef.length === 0) {
    const anchor = astAnchor(ctxItems[0])
    ContextElementRef.push({
      type: anchor || camelToken(meta.destinationContext[0] || ''),
      ref: String(astScalar(ctxItems[0])?.value ?? ''),
    })
  }
  return {
    ValueIref: {
      ContextElementRef,
      TargetRef: targetAnchor ? { ...fallback.TargetRef, type: targetAnchor } : fallback.TargetRef,
    },
  }
}

/* ------------------------------------------------------------------ */
/* YAML -> ConfigUI data                                               */
/* ------------------------------------------------------------------ */

function containerShortNames(node: any): Record<string, string> {
  const def = String(node?.DefinitionRef || '')
  const segments = def.split('/').filter(Boolean)
  return { last: segments[segments.length - 1] || '' }
}

function convertValue(raw: any, propSchema: any): any {
  if (propSchema?.type === 'boolean') {
    if (typeof raw === 'boolean') return raw
    return raw === 1 || raw === 'true' || raw === 'TRUE'
  }
  if (propSchema?.type === 'integer' || propSchema?.type === 'number') {
    const n = Number(raw)
    return Number.isNaN(n) ? raw : n
  }
  return raw
}

function collectEntries(value: any): any[] {
  if (Array.isArray(value)) return value
  return value == null ? [] : [value]
}

interface ContainerVisit {
  node: any
  shortName: string
  ancestorShortNames: Record<string, string>
}

function containerKeys(moduleName: string, visit: ContainerVisit, schemaRoot: any): {
  keys: string[]
  schema: any
} {
  const segments = definitionSegments(visit.node?.DefinitionRef, moduleName)
  const resolved = resolveSchemaSteps(schemaRoot, segments)
  const names = { ...visit.ancestorShortNames, [segments[segments.length - 1] || '']: visit.shortName }
  const keys = resolved.steps
    .filter((step) => !step.variant)
    .map((step) => stepKey(step, names[step.segment]))
  return { keys, schema: resolved.schema }
}

function applyValues(node: any, target: any, schema: any, astNode?: any): void {
  const params = node?.ParameterValues
  if (params && typeof params === 'object') {
    for (const entries of Object.values(params)) {
      for (const entry of collectEntries(entries)) {
        const def = String(entry?.DefinitionRef || '')
        const name = def.split('/').filter(Boolean).pop() || ''
        if (!name) continue
        const propSchema = schema?.properties?.[name]
        const raw = entry?.Value
        const value = convertValue(raw, propSchema)
        if (propSchema?.type === 'array') {
          if (!Array.isArray(target[name])) target[name] = []
          target[name].push(value)
        } else {
          target[name] = value
        }
      }
    }
  }
  const refs = node?.ReferenceValues
  if (refs && typeof refs === 'object') {
    for (const [category, entries] of Object.entries(refs)) {
      const queues = astNode ? referenceAstQueues(astNode, category) : {}
      const seen: Record<string, number> = {}
      for (const entry of collectEntries(entries)) {
        const def = String(entry?.DefinitionRef || '')
        const name = def.split('/').filter(Boolean).pop() || ''
        if (!name) continue
        const propSchema = schema?.properties?.[name]
        const refSchema = propSchema?.type === 'array' ? propSchema.items : propSchema
        const isInstanceRef = category === 'EcucInstanceReferenceValue'
          || entry?.ValueIref !== undefined
        let value: any
        if (isInstanceRef) {
          const meta = instanceRefMeta(refSchema)
          const queue = queues[name] || []
          const entryAst = queue[seen[name] || 0]
          seen[name] = (seen[name] || 0) + 1
          value = entryAst
            ? (extractInstanceRefFromAst(entryAst, entry?.ValueIref, meta) ?? wrapInstanceRefValue(entry?.ValueIref, meta))
            : wrapInstanceRefValue(entry?.ValueIref, meta)
        } else {
          value = category === 'EcucReferenceValue'
            ? entry?.ValueRef
            : (entry?.ValueRef ?? entry?.Value)
        }
        if (propSchema?.type === 'array' || (Array.isArray(value) && propSchema?.type !== 'object')) {
          if (!Array.isArray(target[name])) target[name] = []
          if (Array.isArray(value)) target[name].push(...value)
          else target[name].push(value)
        } else {
          target[name] = value
        }
      }
    }
  }
}

/** Build ConfigUI data for one module from an already parsed ECUC YAML. */
export function yamlModuleToConfigUIData(
  parsed: ParsedEcucYaml,
  moduleName: string,
  schemaRoot: any
): Record<string, any> {
  const data: Record<string, any> = {}
  const moduleConfig = parsed.modules[moduleName]
  if (!moduleConfig) return data

  const configSetAst = astValue(parsed.root, parsed.configSetName)
  const moduleAst = astValue(configSetAst, moduleName)
  const containersAst = astValue(moduleAst, 'Containers')

  const visit = (node: any, shortName: string, ancestors: Record<string, string>, astNode?: any) => {
    const info = containerSchemaInfo(moduleName, { node, shortName, ancestorShortNames: ancestors }, schemaRoot)
    if (!info.keys.length) return
    let item: Record<string, any> | undefined
    if (info.variantTitle) {
      // Choice variant containers share the host container's data path.
      const host = readAtPath(data, info.keys)
      if (!host || typeof host !== 'object') return
      host.__variant = info.variantTitle
      item = host
    } else {
      item = { shortName }
      writeAtPath(data, info.keys, item)
    }
    applyValues(node, item, info.schema, astNode)

    const nextAncestors = {
      ...ancestors,
      [definitionSegments(node?.DefinitionRef, moduleName).slice(-1)[0] || '']: shortName,
    }
    const subAst = astValue(astNode, 'SubContainers')
    for (const [childName, child] of Object.entries(node?.SubContainers || {})) {
      visit(child, childName, nextAncestors, astValue(subAst, childName))
    }
  }

  for (const [shortName, node] of Object.entries(moduleConfig.Containers || {})) {
    visit(node, shortName, {}, astValue(containersAst, shortName))
  }
  return data
}

/* ------------------------------------------------------------------ */
/* ConfigUI data -> ECUC YAML AST                                      */
/* ------------------------------------------------------------------ */

function astPair(node: any, key: string): any {
  if (!node || node.kind !== 'mapping' || !Array.isArray(node.items)) return undefined
  return node.items.find((p: any) => p?.key?.value === key)
}

function astValue(node: any, key: string): any {
  return astPair(node, key)?.value
}

function astScalar(value: any): any {
  if (!value || value.kind !== 'scalar') return undefined
  return value
}

function setScalar(target: any, value: any): void {
  if (!target || target.kind !== 'scalar') return
  const originalTag = String(target.tag || '')
  const isBoolTag = originalTag.endsWith(':bool')
  const isIntTag = originalTag.endsWith(':int')
  const isFloatTag = originalTag.endsWith(':float')
  const isStrTag = originalTag.endsWith(':str')

  let text = value === undefined || value === null ? '' : String(value)
  if (isBoolTag) {
    text = typeof value === 'boolean' ? String(value) : (value ? 'true' : 'false')
    target.tag = 'tag:yaml.org,2002:bool'
  } else if (isIntTag || isFloatTag) {
    const num = Number(text)
    if (!Number.isNaN(num)) {
      text = isIntTag ? String(Math.trunc(num)) : String(num)
      target.tag = isIntTag ? 'tag:yaml.org,2002:int' : 'tag:yaml.org,2002:float'
    } else {
      target.tag = 'tag:yaml.org,2002:str'
    }
  } else if (isStrTag) {
    target.tag = 'tag:yaml.org,2002:str'
  } else if (typeof value === 'number' || /^-?\d+(\.\d+)?$/.test(text)) {
    target.tag = Number.isInteger(Number(text)) ? 'tag:yaml.org,2002:int' : 'tag:yaml.org,2002:float'
  } else if (typeof value === 'boolean') {
    target.tag = 'tag:yaml.org,2002:bool'
  } else {
    target.tag = 'tag:yaml.org,2002:str'
  }
  target.value = text
}

function scalarString(node: any): string {
  const s = astScalar(node)
  return s ? String(s.value ?? '') : ''
}

/** js-yaml AST represents sequences as nodes, not JS arrays. */
function astList(node: any): any[] {
  if (Array.isArray(node)) return node
  if (node && node.kind === 'sequence' && Array.isArray(node.items)) return node.items
  return node ? [node] : []
}

function lastSegment(ref: string): string {
  return String(ref || '').split('/').filter(Boolean).pop() || ''
}

function setMappingChild(mappingNode: any, key: string, valueNode: any): void {
  if (!mappingNode || mappingNode.kind !== 'mapping') return
  if (!Array.isArray(mappingNode.items)) mappingNode.items = []
  const pair = mappingNode.items.find((p: any) => p?.key?.value === key)
  if (pair) {
    pair.value = valueNode
  } else {
    mappingNode.items.push({ key: makeScalarNode(key), value: valueNode })
  }
}

function updateAnchoredScalar(node: any, entry: InstanceRefEntry): void {
  if (!node || node.kind !== 'scalar') return
  if (String(node.value ?? '') !== String(entry.ref ?? '')) setScalar(node, entry.ref)
  if (entry.type && node.anchor !== entry.type) node.anchor = entry.type
}

function patchInstanceReference(entryAst: any, value: any): void {
  const valueIrefAst = astValue(entryAst, 'ValueIref')
  if (!valueIrefAst || valueIrefAst.kind !== 'mapping') return
  const normalized = normalizeInstanceRefValue(value)

  const ctxEntries = normalized.ContextElementRef
  const ctxAst = astValue(valueIrefAst, 'ContextElementRef')
  const existingCtx = astList(ctxAst)
  if (ctxAst?.kind === 'sequence') {
    const nextItems = ctxEntries.map((entry, index) => {
      const existing = astScalar(existingCtx[index])
      if (existing) {
        updateAnchoredScalar(existing, entry)
        return existing
      }
      return makeScalarNode(entry.ref, entry.type)
    })
    ctxAst.items = nextItems
  } else if (ctxAst && ctxAst.kind === 'scalar') {
    if (ctxEntries.length === 1) {
      updateAnchoredScalar(ctxAst, ctxEntries[0])
    } else if (ctxEntries.length > 1) {
      setMappingChild(valueIrefAst, 'ContextElementRef', {
        kind: 'sequence',
        items: ctxEntries.map((entry) => makeScalarNode(entry.ref, entry.type)),
      })
    }
  } else if (!ctxAst && ctxEntries.length > 0) {
    setMappingChild(valueIrefAst, 'ContextElementRef', ctxEntries.length === 1
      ? makeScalarNode(ctxEntries[0].ref, ctxEntries[0].type)
      : { kind: 'sequence', items: ctxEntries.map((entry) => makeScalarNode(entry.ref, entry.type)) })
  }

  const targetEntry = normalized.TargetRef
  const targetAst = astValue(valueIrefAst, 'TargetRef')
  if (targetAst && targetAst.kind === 'scalar') {
    updateAnchoredScalar(targetAst, targetEntry)
  } else if (targetEntry.ref) {
    setMappingChild(valueIrefAst, 'TargetRef', makeScalarNode(targetEntry.ref, targetEntry.type))
  }
}

function collectDefinitionRefScalars(node: any, out: Array<{ node: any; parent: any }> = [], parent: any = null): Array<{ node: any; parent: any }> {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const item of node) collectDefinitionRefScalars(item, out, parent)
    return out
  }
  if (node.kind === 'mapping') {
    for (const pair of node.items || []) {
      if (pair?.key?.value === 'DefinitionRef' && pair.value?.kind === 'scalar') {
        out.push({ node: pair.value, parent: node })
      } else {
        collectDefinitionRefScalars(pair?.value, out, node)
      }
    }
    return out
  }
  if (node.kind === 'sequence') {
    for (const item of node.items || []) collectDefinitionRefScalars(item, out, parent)
    return out
  }
  return out
}

function renameVariantContainerAst(
  subAst: any,
  childAst: any,
  oldTitle: string,
  newTitle: string,
  selectedSchema: any,
  item: any,
): void {
  const pair = (subAst?.items || []).find((p: any) => p?.key?.value === oldTitle)
  if (pair?.key) pair.key.value = newTitle

  const propKeys = Object.keys(selectedSchema?.properties || {})
  const newRefName = propKeys.find((key) => item && item[key] !== undefined) || propKeys[0] || ''
  for (const { node, parent } of collectDefinitionRefScalars(childAst)) {
    let path = String(node.value || '')
    const segments = path.split('/')
    const idx = segments.lastIndexOf(oldTitle)
    if (idx < 0) continue
    segments[idx] = newTitle
    const parentHasRefValue = parent?.items?.some((p: any) =>
      p?.key?.value === 'ValueIref' || p?.key?.value === 'ValueRef')
    if (parentHasRefValue && newRefName && segments.length > idx + 1) {
      const last = segments[segments.length - 1]
      if (!propKeys.includes(last)) segments[segments.length - 1] = newRefName
    }
    node.value = segments.join('/')
  }
}

function replaceDefSegment(plain: any, oldSeg: string, newSeg: string): any {
  if (!plain || typeof plain !== 'object') return plain
  if (Array.isArray(plain)) return plain.map((item) => replaceDefSegment(item, oldSeg, newSeg))
  const copy: Record<string, any> = { ...plain }
  if (typeof copy.DefinitionRef === 'string' && copy.DefinitionRef.split('/').includes(oldSeg)) {
    copy.DefinitionRef = copy.DefinitionRef.split('/').map((seg: string) => seg === oldSeg ? newSeg : seg).join('/')
  }
  if (copy.SubContainers && typeof copy.SubContainers === 'object') {
    const subs: Record<string, any> = {}
    for (const [k, v] of Object.entries(copy.SubContainers)) {
      subs[k] = replaceDefSegment(v, oldSeg, newSeg)
    }
    copy.SubContainers = subs
  }
  return copy
}

function patchValues(node: any, item: any, schema: any): void {
  const params = astValue(node, 'ParameterValues')
  if (params && Array.isArray(params.items)) {
    for (const pair of params.items) {
      const entries = pair?.value
      const list = astList(entries)
      const seen: Record<string, number> = {}
      for (const entry of list) {
        const name = lastSegment(scalarString(astValue(entry, 'DefinitionRef')))
        if (!name) continue
        let value = item?.[name]
        if (Array.isArray(value)) {
          const idx = seen[name] || 0
          seen[name] = idx + 1
          value = value[idx]
        }
        if (value === undefined) continue
        if (schema?.properties?.[name]?.type === 'boolean') value = value ? 1 : 0
        const valueNode = astValue(entry, 'Value')
        if (valueNode) {
          if (typeof value === 'object') {
            // Instance references and other structured values are left intact.
            continue
          }
          setScalar(valueNode, value)
        }
      }
    }
  }
  const refs = astValue(node, 'ReferenceValues')
  if (refs && Array.isArray(refs.items)) {
    for (const pair of refs.items) {
      const category = String(pair?.key?.value || '')
      const entries = pair?.value
      const list = astList(entries)
      const seen: Record<string, number> = {}
      for (const entry of list) {
        const name = lastSegment(scalarString(astValue(entry, 'DefinitionRef')))
        if (!name) continue
        let value = item?.[name]
        if (Array.isArray(value)) {
          const idx = seen[name] || 0
          seen[name] = idx + 1
          value = value[idx]
        }
        if (category === 'EcucInstanceReferenceValue' || (value && typeof value === 'object')) {
          if (value && typeof value === 'object') patchInstanceReference(entry, value)
          continue
        }
        if (typeof value !== 'string') continue
        const valueNode = astValue(entry, 'ValueRef')
        if (valueNode) setScalar(valueNode, value)
      }
    }
  }
}

/** Apply changed ConfigUI data onto the parsed YAML AST. */
export function patchEcucAst(parsed: ParsedEcucYaml, moduleData: Record<string, Record<string, any>>, schemas: Record<string, any>): void {
  if (!parsed.root) return
  const configSet = astValue(parsed.root, parsed.configSetName)
  if (!configSet) return

  for (const [moduleName, moduleConfig] of Object.entries(parsed.modules)) {
    const moduleAst = astValue(configSet, moduleName)
    const containersAst = astValue(moduleAst, 'Containers')
    const schemaRoot = schemas[moduleName]
    const data = moduleData[moduleName]
    if (!containersAst || !schemaRoot || !data) continue

    const patchContainer = (astNode: any, plainNode: any, shortName: string, ancestors: Record<string, string>) => {
      const info = containerSchemaInfo(moduleName, { node: plainNode, shortName, ancestorShortNames: ancestors }, schemaRoot)
      if (!info.keys.length) return
      const item = readAtPath(data, info.keys)
      if (item && typeof item === 'object') patchValues(astNode, item, info.schema)

      const nextAncestors = {
        ...ancestors,
        [definitionSegments(plainNode?.DefinitionRef, moduleName).slice(-1)[0] || '']: shortName,
      }
      const subAst = astValue(astNode, 'SubContainers')
      const childEntries = Object.entries(plainNode?.SubContainers || {})
      const variants = choiceVariants(info.rawSchema)
      let handledVariant = false
      const choiceVariantNames = new Set(variants.map((v) => v.title))

      for (const [childName, childPlain] of childEntries) {
        const childAst = astValue(subAst, childName)
        if (!childAst) continue
        if (variants.length && choiceVariantNames.has(childName)) {
          if (handledVariant) continue
          handledVariant = true
          const selectedTitle = typeof item?.__variant === 'string' && choiceVariantNames.has(item.__variant)
            ? item.__variant
            : childName
          if (selectedTitle !== childName) {
            const selectedSchema = variants.find((v) => v.title === selectedTitle)?.schema
            renameVariantContainerAst(subAst, childAst, childName, selectedTitle, selectedSchema, item)
            const renamedPlain = replaceDefSegment(childPlain, childName, selectedTitle)
            patchContainer(childAst, renamedPlain, selectedTitle, nextAncestors)
          } else {
            patchContainer(childAst, childPlain, selectedTitle, nextAncestors)
          }
          continue
        }
        patchContainer(childAst, childPlain, childName, nextAncestors)
      }

      // A choice container may have no variant child in the YAML template yet
      // (for example it was configured in ConfigUI). Nothing to patch in AST
      // here; callers still retain the template.
      if (variants.length && !handledVariant && item?.__variant) {
        // no existing variant AST — leave untouched
      }
    }

    for (const [shortName, plainNode] of Object.entries(moduleConfig.Containers || {})) {
      const astNode = astValue(containersAst, shortName)
      if (astNode) patchContainer(astNode, plainNode, shortName, {})
    }
  }
}

/** Serialize a patched AST back to YAML text. */
export function stringifyEcucAst(parsed: ParsedEcucYaml): string {
  let text: string
  try {
    text = yaml.dump({}, {
      schema: VALUE_SCHEMA,
      indent: 2,
      lineWidth: -1,
      noRefs: true,
      transform: (documents: any[]) => {
        if (documents[0] && parsed.documents[0]) {
          documents[0].contents = parsed.documents[0].contents
        }
      },
    })
  } catch {
    return parsed.text
  }
  return `${parsed.commentPrefix}${text}`
}

/* ------------------------------------------------------------------ */
/* Reference option helpers (shared with ConfigUI)                     */
/* ------------------------------------------------------------------ */

export interface DataRefOption { label: string; value: string }

/**
 * Resolve a `$data` reference path such as
 * `/VSTAR/EcucDefs/Dem/DemConfigSet/DemDTCAttributes` into selectable
 * container instances. The option value is the full ECUC configuration path
 * (`/ConfigSet/Dem/DemConfigSet/<shortName>`) used by `ValueRef`.
 */
export function resolveDataReference(options: {
  refPath: string
  moduleName: string
  schemaRoot: any
  dataRoot: any
  basePath?: string
}): DataRefOption[] {
  const { refPath, moduleName, schemaRoot, dataRoot } = options
  const parts = String(refPath || '').split('/').filter(Boolean)
  const ecucIndex = parts.indexOf('EcucDefs')
  const targetModule = ecucIndex >= 0 ? parts[ecucIndex + 1] : moduleName
  const relative = ecucIndex >= 0 ? parts.slice(ecucIndex + 2) : parts
  if (!relative.length) return []

  const { steps } = resolveSchemaSteps(schemaRoot, relative)
  if (!steps.length) return []

  const out: DataRefOption[] = []
  const seen = new Set<string>()
  const base = options.basePath || '/'

  const collect = (node: any, acc: string[], schema: any, index: number, appendedInstance = false) => {
    if (index >= steps.length) {
      const items = Array.isArray(node) ? node : [node]
      for (const item of items) {
        if (item == null || typeof item !== 'object') continue
        const name = String(item.shortName || acc[acc.length - 1] || '')
        if (!name) continue
        const parts = appendedInstance ? acc : acc.concat(name)
        const path = `${base.replace(/\/$/, '')}/${parts.join('/')}`
        if (seen.has(path)) continue
        seen.add(path)
        out.push({ label: name, value: path })
      }
      return
    }
    const step = steps[index]
    if (step.variant) {
      collect(node, acc, step.schema, index + 1, appendedInstance)
      return
    }
    if (step.repeat) {
      const arr = node?.[step.segment]
      if (Array.isArray(arr)) {
        for (const item of arr) {
          if (!item || typeof item !== 'object') continue
          collect(item, acc.concat(String(item.shortName || '')), step.schema, index + 1, true)
        }
      }
    } else {
      collect(node?.[step.segment], acc.concat(step.segment), step.schema, index + 1, false)
    }
  }

  collect(dataRoot, [], schemaRoot, 0)
  return out
}
