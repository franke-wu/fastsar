/**
 * Index model for the custom ECUC value YAML dialect used by Mentor-style
 * configuration files (see D:/40_AUTOSAR/07_Mentor/demo/Dem_VSTAR_example.yaml).
 *
 *   Dem: !EcucModuleConfigurationValues
 *     Containers:
 *       DemGeneral: !EcucContainerValue
 *   ValueRef: &EcucContainerValue /Dem_VSTAR_ExampleConfiguration_001/Dem/DemGeneral/DID_11
 *
 * The `!Tag` declares the node type, the `&Tag` on a reference declares the
 * expected type of the target, and the leading `/` path addresses a node.
 * This module builds the addressable-object index and resolves such paths.
 */

import * as yaml from 'js-yaml'

export interface EditorSource {
  id: string
  name: string
  path?: string
  text: string
  kind: 'yaml' | 'json' | 'other'
}

export interface IndexEntry {
  path: string
  tag: string
  label: string
  fileId: string
  fileName: string
  filePath: string
  source: 'yaml' | 'json'
}

/** Compact class metadata loaded on demand from generated JSON. */
export interface ClassMeta {
  dest: string
  classDesc: string
  attributes: Record<string, string>
}

export type ClassMetaMap = Record<string, ClassMeta>

export interface YamlIndex {
  entries: IndexEntry[]
  byTag: Map<string, IndexEntry[]>
  exact: Map<string, IndexEntry[]>
  attributesByTag: Map<string, string[]>
  tags: string[]
  anchors: string[]
  fileCount: number
  classMeta: ClassMetaMap
}

export interface RefSpan {
  from: number
  to: number
  tag: string
  path: string
  pathFrom: number
  pathTo: number
  resolved: boolean
  /** Reference into an external ARXML/system file, not an indexable local path. */
  external: boolean
}

const EXTERNAL_TAGS = new Set([
  'System', 'BswImplementation', 'EcucModuleDef',
  'SwComponentPrototype', 'RootSwCompositionPrototype', 'PPortPrototype',
  'VariableDataPrototype', 'ApplicationRecordElement', 'ApplicationArrayElement',
])

export function isExternalRef(tag: string, path: string): boolean {
  return EXTERNAL_TAGS.has(tag) || /^\/(VSTAR\/BswMd|System)(\/|$)/.test(path)
}

/** Tags used as value-node types in the ECUC YAML dialect. */
export const VALUE_TAGS = [
  'EcucValueCollection',
  'EcucModuleConfigurationValues',
  'EcucContainerValue',
  'EcucNumericalParamValue',
  'EcucTextualParamValue',
  'EcucBooleanParamValue',
  'EcucStringParamValue',
  'EcucReferenceValue',
  'EcucInstanceReferenceValue',
]

/** Tags used as `&Tag` type markers on references. */
export const REFERENCE_TAGS = [
  'EcucModuleDef',
  'EcucParamConfContainerDef',
  'EcucChoiceContainerDef',
  'EcucIntegerParamDef',
  'EcucBooleanParamDef',
  'EcucFloatParamDef',
  'EcucEnumerationParamDef',
  'EcucTextualParamDef',
  'EcucFunctionNameDef',
  'EcucReferenceDef',
  'EcucChoiceReferenceDef',
  'EcucInstanceReferenceDef',
  'EcucContainerValue',
  'EcucModuleConfigurationValues',
  'EcucValueCollection',
  'BswImplementation',
  'System',
  'SwComponentPrototype',
  'RootSwCompositionPrototype',
  'PPortPrototype',
  'VariableDataPrototype',
  'ApplicationRecordElement',
  'ApplicationArrayElement',
]

const HIDDEN_ATTRIBUTES = new Set(['ShortName'])

/*
 * Reference paths are built from outside to inside with two phases:
 *   1. Before the first `!Tag` definition: untagged container keys are the
 *      ArPackage hierarchy and each contributes a path segment, e.g.
 *      `ACDR_Code_pkg` / `ACDR_Code_dt` / `SwBaseTypes`.
 *   2. At and after a `!Tag` definition: the `!Tag` mapping key (ShortName)
 *      contributes a path segment and registers an addressable object; inside
 *      it, plain attributes and aggregation containers (SwDataDefProps,
 *      SubElements, ShortName, Category, ...) are transparent — only nested
 *      `!Tag` mappings extend the path further.
 * Scalar values and `!Tag`-annotated reference scalars (`&SwBaseType /path`)
 * never contribute path segments.
 *
 * Example:
 *   ACDR_Code_pkg:
 *     ACDR_Code_dt:
 *       rt_Array_Boolean_2: !ImplementationDataType
 *         Category: ARRAY
 *   => /ACDR_Code_pkg/ACDR_Code_dt/rt_Array_Boolean_2
 */

const AST_SCHEMA = new yaml.Schema([...yaml.CORE_SCHEMA.tags])

interface BuildCtx {
  entries: IndexEntry[]
  byTag: Map<string, IndexEntry[]>
  exact: Map<string, IndexEntry[]>
  attributesByTag: Map<string, string[]>
  tags: Set<string>
  anchors: Set<string>
  seen: Set<string>
}

function register(ctx: BuildCtx, entry: IndexEntry): void {
  // Deduplicate per file so identically named objects in different components
  // or projects remain individually addressable in the cross-component index.
  const seenKey = `${entry.fileId}|${entry.tag}|${entry.path}`
  if (ctx.seen.has(seenKey)) return
  ctx.seen.add(seenKey)
  ctx.entries.push(entry)
  const tagged = ctx.byTag.get(entry.tag) ?? []
  tagged.push(entry)
  ctx.byTag.set(entry.tag, tagged)
  const exactKey = `${entry.tag}|${entry.path}`
  const exact = ctx.exact.get(exactKey) ?? []
  exact.push(entry)
  ctx.exact.set(exactKey, exact)
}

/** A `!Tag` whose value is empty (no child lines), e.g. `INIT: !ModeDeclaration`. */
function isEmptyTaggedScalar(node: any): boolean {
  return !!node
    && node.kind === 'scalar'
    && typeof node.tag === 'string'
    && node.tag.startsWith('!')
    && !String(node.value ?? '').trim()
}

function isTaggedDefinitionNode(node: any): boolean {
  return !!node
    && typeof node.tag === 'string'
    && node.tag.startsWith('!')
    && (node.kind === 'mapping' || isEmptyTaggedScalar(node))
}

function walkAst(
  node: any,
  path: string[],
  file: EditorSource,
  ctx: BuildCtx,
  inDefinition = false,
): void {
  if (!node || typeof node !== 'object') return
  const tag = typeof node.tag === 'string' && node.tag.startsWith('!') ? node.tag.slice(1) : ''
  const isDefinitionNode = isTaggedDefinitionNode(node)
  const activeDefinition = inDefinition || isDefinitionNode
  if (tag) {
    ctx.tags.add(tag)
    if (node.kind === 'mapping') {
      const attrs = new Set(ctx.attributesByTag.get(tag) ?? [])
      for (const pair of node.items ?? []) {
        const key = String(pair?.key?.value ?? '')
        if (key && !HIDDEN_ATTRIBUTES.has(key)) attrs.add(key)
      }
      ctx.attributesByTag.set(tag, [...attrs])
    }
    // Only a `!Tag` definition introduced by a ShortName key is an addressable
    // object. A `!Tag` on a scalar attribute (e.g. `TypeRef: !SwClass /path`)
    // is a typed reference, not a definition, and never enters the index.
    // `INIT: !ModeDeclaration` has no children; js-yaml yields an empty tagged
    // scalar for it, which still denotes an empty object definition.
    if (path.length && isDefinitionNode && activeDefinition) {
      register(ctx, {
        path: `/${path.join('/')}`,
        tag,
        label: path[path.length - 1],
        fileId: file.id,
        fileName: file.name,
        filePath: file.path ?? '',
        source: 'yaml',
      })
    }
  }
  if (node.kind === 'mapping') {
    for (const pair of node.items ?? []) {
      const key = String(pair?.key?.value ?? '')
      if (!key) continue
      const value = pair.value
      const valueTagged = isTaggedDefinitionNode(value)
      const isContainer = value?.kind === 'mapping' || value?.kind === 'sequence'
      // Before the first `!Tag`: untagged containers are ArPackage levels and
      // add segments. Inside a `!Tag`: only nested `!Tag` mappings add segments.
      const addsSegment = valueTagged || (!activeDefinition && isContainer)
      const childPath = addsSegment ? [...path, key] : path
      walkAst(value, childPath, file, ctx, activeDefinition || valueTagged)
    }
    return
  }
  if (node.kind === 'sequence') {
    // Sequence items never contribute a path segment: a `ShortName` inside an
    // object is an attribute, not an indexable definition key.
    for (const item of node.items ?? []) {
      walkAst(item, path, file, ctx, activeDefinition)
    }
  }
}

function unwrapSchema(schema: any): any {
  if (!schema || typeof schema !== 'object') return schema
  if (Array.isArray(schema.items)) return unwrapSchema(schema.items[0])
  if (schema.items) return unwrapSchema(schema.items)
  return schema
}

function mergedSchema(schema: any): any {
  const base = unwrapSchema(schema)
  if (!base || typeof base !== 'object') return base
  const variants = (base.oneOf ?? base.anyOf) as any[] | undefined
  if (!variants?.length) return base
  const properties: Record<string, any> = { ...(base.properties ?? {}) }
  for (const variant of variants) {
    const inner = mergedSchema(variant)
    if (inner?.properties) Object.assign(properties, inner.properties)
  }
  return { ...base, properties }
}

function inferDefTag(outer: any, key: string, schema: any): string | null {
  if (!schema || typeof schema !== 'object') return null
  const choice = Boolean(outer?.oneOf || outer?.anyOf || schema.oneOf || schema.anyOf)
  if (schema.$data || schema.$configRef) {
    return choice ? 'EcucChoiceReferenceDef' : 'EcucReferenceDef'
  }
  if (schema.enum?.length) return 'EcucEnumerationParamDef'
  switch (schema.type) {
    case 'boolean': return 'EcucBooleanParamDef'
    case 'integer': return 'EcucIntegerParamDef'
    case 'number': return 'EcucFloatParamDef'
    case 'object':
    case 'array':
      return choice ? 'EcucChoiceContainerDef' : 'EcucParamConfContainerDef'
    case 'string':
      return /Function|Fnc|Name|Symbol/i.test(key) ? 'EcucFunctionNameDef' : 'EcucTextualParamDef'
    default:
      return schema.properties
        ? (choice ? 'EcucChoiceContainerDef' : 'EcucParamConfContainerDef')
        : null
  }
}

function walkJsonSchema(
  schema: any,
  path: string[],
  moduleName: string,
  file: EditorSource,
  ctx: BuildCtx,
  visited: Set<any>,
): void {
  if (!schema || typeof schema !== 'object' || visited.has(schema)) return
  visited.add(schema)
  const merged = mergedSchema(schema)
  for (const [key, def] of Object.entries(merged?.properties ?? {})) {
    const segments = [...path, key]
    const tag = inferDefTag(def, key, unwrapSchema(mergedSchema(def)))
    if (tag) {
      ctx.tags.add(tag)
      register(ctx, {
        path: `/VSTAR/EcucDefs/${moduleName}/${segments.join('/')}`,
        tag,
        label: key,
        fileId: file.id,
        fileName: file.name,
        filePath: file.path ?? '',
        source: 'json',
      })
    }
    walkJsonSchema(def, segments, moduleName, file, ctx, visited)
  }
  for (const variant of (merged?.oneOf ?? merged?.anyOf) ?? []) {
    walkJsonSchema(variant, path, moduleName, file, ctx, visited)
  }
}

/** Build a combined index from all files in the editor's file browser. */
export function buildYamlIndex(sources: EditorSource[], classMeta: ClassMetaMap = {}): YamlIndex {
  const ctx: BuildCtx = {
    entries: [], byTag: new Map(), exact: new Map(),
    attributesByTag: new Map(), tags: new Set(), anchors: new Set(), seen: new Set(),
  }
  for (const tag of [...VALUE_TAGS, ...REFERENCE_TAGS]) ctx.tags.add(tag)
  // Every class declared in the generated metadata (ECUC and SWC families)
  // is a valid `!Tag`, so expose its attribute set and ClassDesc in the editor.
  for (const tag of Object.keys(classMeta)) ctx.tags.add(tag)

  for (const file of sources) {
    try {
      if (file.kind === 'json') {
        const parsed = JSON.parse(file.text)
        const moduleName = file.name.replace(/\.json$/i, '')
        walkJsonSchema(parsed, [], moduleName, file, ctx, new Set())
      } else if (file.kind === 'yaml') {
        const documents = yaml.eventsToAst(yaml.parseEvents(file.text, {}), {
          source: file.text,
          schema: AST_SCHEMA,
        })
        for (const doc of documents) walkAst(doc.contents, [], file, ctx)
        for (const match of file.text.matchAll(/&([A-Za-z0-9_-]+)\s+\//g)) {
          ctx.anchors.add(match[1])
        }
      }
    } catch {
      // A broken file must not break editing of the other files.
    }
  }

  // Definition attributes win over attributes merely observed in a file, so
  // every !Tag lists the full property set declared by generated class metadata.
  for (const tag of ctx.tags) {
    const declared = classMeta[tag]?.attributes
    if (!declared) continue
    const observed = ctx.attributesByTag.get(tag) ?? []
    const declaredKeys = Object.keys(declared).filter((key) => !HIDDEN_ATTRIBUTES.has(key))
    ctx.attributesByTag.set(tag, [
      ...declaredKeys,
      ...observed.filter((key) => !HIDDEN_ATTRIBUTES.has(key)
        && !Object.prototype.hasOwnProperty.call(declared, key)),
    ])
  }

  return {
    entries: ctx.entries,
    byTag: ctx.byTag,
    exact: ctx.exact,
    attributesByTag: ctx.attributesByTag,
    tags: [...ctx.tags].sort(),
    anchors: [...ctx.anchors].sort(),
    fileCount: sources.length,
    classMeta,
  }
}

/**
 * Locate the source line of an indexed definition inside its YAML file.
 * Mirrors the two-phase path rules of walkAst (ArPackage levels before the
 * first `!Tag`, then only `!Tag` definition keys; attributes are transparent).
 */
export function findDefinitionOffset(
  text: string,
  entry: { path: string; tag: string },
): number {
  const targetPath = entry.path.startsWith('/') ? entry.path : `/${entry.path}`
  const lines = text.split('\n')
  interface Frame { keyIndent: number; path: string[]; inDefinition: boolean }
  const stack: Frame[] = [{ keyIndent: -1, path: [], inDefinition: false }]
  let lineStart = 0
  const nextContentLine = (from: number): { indent: number; trimmed: string } | null => {
    for (let j = from; j < lines.length; j += 1) {
      const line = lines[j]
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('#')) continue
      return { indent: line.match(/^\s*/)?.[0].length ?? 0, trimmed }
    }
    return null
  }

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i]
    const start = lineStart
    lineStart += raw.length + 1
    const trimmed = raw.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const indent = raw.match(/^\s*/)?.[0].length ?? 0
    const content = raw.slice(indent)

    while (stack.length > 1 && indent <= stack[stack.length - 1].keyIndent) stack.pop()

    if (content.startsWith('-')) {
      const after = content.replace(/^-\s*/, '')
      if (after.startsWith('!')) {
        const parent = stack[stack.length - 1]
        stack.push({ keyIndent: indent, path: parent.path, inDefinition: true })
      }
      continue
    }

    const match = content.match(/^([A-Za-z0-9_][A-Za-z0-9_-]*):(?:[ \t]*(.*))?$/)
    if (!match) continue
    const key = match[1]
    const rest = (match[2] ?? '').trim()
    const isTagged = rest.startsWith('!')
    const tagName = isTagged ? rest.slice(1).split(/[\s#]/)[0] : ''
    const afterTag = isTagged ? rest.slice(1 + tagName.length).trim() : ''
    const next = nextContentLine(i + 1)
    const hasChildren = Boolean(next && next.indent > indent)
    // `TypeRef: !Class /path` is a typed reference scalar, not a definition.
    const taggedRefScalar = isTagged && !hasChildren && afterTag.length > 0
    const valueKind = isTagged
      ? (taggedRefScalar ? 'scalar' : 'mapping')
      : hasChildren
        ? (next!.trimmed.startsWith('-') ? 'sequence' : 'mapping')
        : 'scalar'
    const parent = stack[stack.length - 1]
    // Mirror walkAst: ArPackage levels add segments before the first `!Tag`;
    // inside a `!Tag` only nested `!Tag` mappings add segments.
    const isDefinition = isTagged && valueKind === 'mapping'
    const addsSegment = isDefinition || (!parent.inDefinition && valueKind !== 'scalar')
    const childPath = addsSegment ? [...parent.path, key] : parent.path
    const nextInDefinition = parent.inDefinition || isDefinition

    if (isDefinition) {
      const nodePath = `/${childPath.join('/')}`
      if (nodePath === targetPath && tagName === entry.tag) return start + indent
      if (hasChildren) stack.push({ keyIndent: indent, path: childPath, inDefinition: nextInDefinition })
    } else if (hasChildren) {
      stack.push({ keyIndent: indent, path: childPath, inDefinition: nextInDefinition })
    }
  }
  return -1
}

/** Resolve a document offset to the index of the line containing it. */
function definitionLineIndex(text: string, offset: number): number {
  if (offset < 0) return -1
  const lines = text.split('\n')
  let consumed = 0
  for (let i = 0; i < lines.length; i += 1) {
    consumed += lines[i].length + 1
    if (consumed > offset) return i
  }
  return -1
}

/**
 * Extract the actual YAML content of the object addressed by an indexed path:
 * the `!Tag` definition line plus every nested child line, stopping as soon as
 * indentation returns to the definition level. Indentation is preserved
 * relative to the definition line, so the result reads as a standalone object.
 * This is the object itself, not the class metadata attribute descriptions.
 */
export function contentOfEntry(
  text: string,
  entry: { path: string; tag: string },
): string {
  const lineIndex = definitionLineIndex(text, findDefinitionOffset(text, entry))
  if (lineIndex < 0) return ''
  const lines = text.split('\n')
  const definitionIndent = lines[lineIndex].match(/^\s*/)?.[0].length ?? 0
  const block: string[] = [lines[lineIndex].trim()]
  for (let i = lineIndex + 1; i < lines.length; i += 1) {
    const raw = lines[i]
    const trimmed = raw.trim()
    if (!trimmed) { block.push(''); continue }
    const indent = raw.match(/^\s*/)?.[0].length ?? 0
    if (indent <= definitionIndent) break
    block.push(raw.slice(definitionIndent))
  }
  while (block.length > 1 && !block[block.length - 1].trim()) block.pop()
  return block.join('\n')
}

/** Class-level description from generated class metadata ClassDesc. */
export function classDescription(index: YamlIndex, tag: string): string {
  return index.classMeta[tag]?.classDesc ?? ''
}

/** Attribute-level description from generated class metadata AttributeDescriptions. */
export function attributeDescription(index: YamlIndex, tag: string, key: string): string {
  return index.classMeta[tag]?.attributes[key] ?? ''
}

/**
 * Dialect aliases for `&Tag` reference anchors whose target is defined under
 * a different `!Tag`:
 *   - A `ModeDeclarationGroupPrototype` living inside a `!ModeSwitchInterface`
 *     is authored as `!ModeGroup` (with `TypeTref` pointing at the
 *     `!ModeDeclarationGroup`).
 * Keys may be given as YAML class names or AUTOSAR XML tags; matching falls
 * back to the alphanumeric-normalized form.
 */
export const REFERENCE_CLASS_ALIASES: Record<string, string[]> = {
  ModeDeclarationGroupPrototype: ['ModeGroup'],
}

/** Normalize a YAML `!Class` or AUTOSAR XML tag for class comparison. */
export function normalizedClassKey(value: string): string {
  return String(value || '')
    .replace(/^!/, '')
    .replace(/[^a-zA-Z0-9]/g, '')
    .toUpperCase()
}

/** Target `!Tag` classes accepted for a `&Tag` reference anchor. */
export function referenceClassAliases(tag: string): string[] {
  const out: string[] = []
  const direct = REFERENCE_CLASS_ALIASES[tag]
  if (direct) out.push(...direct)
  const key = normalizedClassKey(tag)
  for (const [source, targets] of Object.entries(REFERENCE_CLASS_ALIASES)) {
    if (source === tag || normalizedClassKey(source) !== key) continue
    out.push(...targets)
  }
  return [...new Set(out)]
}

/** Resolve a `&Tag /path` reference against the current index. */
export function resolveReference(index: YamlIndex, tag: string, path: string): IndexEntry[] {
  const exact = index.exact.get(`${tag}|${path}`)
  if (exact?.length) return exact
  for (const alias of referenceClassAliases(tag)) {
    const aliased = index.exact.get(`${alias}|${path}`)
    if (aliased?.length) return aliased
  }
  return []
}

/** Reverse lookup: tags that declare an attribute matching the typed prefix. */
export function matchingTagsByAttribute(
  index: YamlIndex,
  partial: string,
  limit = 40,
): Array<{ tag: string; attributes: string[] }> {
  const needle = partial.toLowerCase()
  if (!needle) return []
  const matches: Array<{ tag: string; attributes: string[] }> = []
  for (const tag of index.tags) {
    const attrs = index.attributesByTag.get(tag)
      ?? Object.keys(index.classMeta[tag]?.attributes ?? {})
    const matched = attrs.filter((key) =>
      key && !HIDDEN_ATTRIBUTES.has(key) && key.toLowerCase().startsWith(needle),
    )
    if (matched.length) matches.push({ tag, attributes: matched })
  }
  return matches.slice(0, limit)
}

/** Stable color palette for distinguishing AUTOSAR classes in the Path table. */
const CLASS_COLORS = [
  '#1d4ed8', '#b91c1c', '#15803d', '#a16207', '#7e22ce', '#0f766e',
  '#c2410c', '#be185d', '#4338ca', '#0e7490', '#4d7c0f', '#9f1239',
  '#0369a1', '#6d28d9', '#166534', '#b45309',
]

/** Deterministic color for a class name — the same Class always renders the same color. */
export function classColor(tag: string): string {
  let hash = 2166136261
  for (let i = 0; i < tag.length; i += 1) {
    hash ^= tag.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return CLASS_COLORS[(hash >>> 0) % CLASS_COLORS.length]
}

/** All indexed definitions belonging to a project path prefix (or all files when unscoped). */
export function entriesForProject(index: YamlIndex, projectPrefix?: string): IndexEntry[] {
  if (!projectPrefix) return index.entries
  const prefix = projectPrefix.endsWith('/') ? projectPrefix : `${projectPrefix}/`
  return index.entries.filter((entry) => entry.filePath.startsWith(prefix))
}

/** Subclasses of `tag` inferred from the inherited attribute set in generated class metadata. */
function compatibleTags(index: YamlIndex, tag: string): string[] {
  const parent = index.classMeta[tag]
  if (!parent) return []
  const parentAttrs = Object.keys(parent.attributes).filter((key) => key !== 'ShortName')
  if (!parentAttrs.length) return []
  const out: string[] = []
  for (const [candidate, meta] of Object.entries(index.classMeta)) {
    if (candidate === tag) continue
    const childAttrs = Object.keys(meta.attributes)
    if (childAttrs.length <= parentAttrs.length) continue
    if (parentAttrs.every((key) => childAttrs.includes(key))) out.push(candidate)
  }
  return out
}

/**
 * Find all indexed paths compatible with an `&Class` anchor and typed prefix.
 * Exact class definitions take precedence; when none exist, subclasses whose
 * inherited attributes contain the anchor class are used.
 */
export function candidatesFor(index: YamlIndex, tag: string, typed: string, limit = 60): IndexEntry[] {
  const exact = index.byTag.get(tag) ?? []
  const aliasEntries = referenceClassAliases(tag).flatMap((name) => index.byTag.get(name) ?? [])
  // Exact class definitions win; dialect aliases (e.g. `!ModeGroup` for a
  // `&ModeDeclarationGroupPrototype` anchor) are accepted alongside them;
  // subclasses are only a fallback when neither exists.
  const compatible = exact.length || aliasEntries.length
    ? []
    : compatibleTags(index, tag).flatMap((name) => index.byTag.get(name) ?? [])
  const pool = [...exact, ...aliasEntries, ...compatible]
  if (!pool.length) return []
  const needle = typed.replace(/\/$/, '').toLowerCase()
  const matches = pool.filter((entry) =>
    !needle
    || entry.path.toLowerCase().startsWith(needle)
    || entry.label.toLowerCase().startsWith(needle)
    || entry.path.toLowerCase().includes(needle),
  )
  matches.sort((a, b) => {
    const ap = a.path.toLowerCase().startsWith(needle) ? 0 : 1
    const bp = b.path.toLowerCase().startsWith(needle) ? 0 : 1
    return ap - bp || a.path.localeCompare(b.path)
  })
  return matches.slice(0, limit)
}

/** Scan raw text for `&Tag /path` markers with precise document offsets. */
export function scanReferences(text: string, index: YamlIndex): RefSpan[] {
  const spans: RefSpan[] = []
  const re = /&([A-Za-z0-9_-]+)[ \t]+(\/[^\s'"#]*)/g
  let match: RegExpExecArray | null
  while ((match = re.exec(text)) !== null) {
    const path = match[2]
    const pathFrom = match.index + match[0].indexOf(path)
    spans.push({
      from: match.index,
      to: pathFrom + path.length,
      tag: match[1],
      path,
      pathFrom,
      pathTo: pathFrom + path.length,
      resolved: resolveReference(index, match[1], path).length > 0,
      external: isExternalRef(match[1], path),
    })
  }
  return spans
}

/** Determine the `!Tag` node enclosing a document offset. */
export function tagAtOffset(text: string, offset: number): { tag: string; indent: number; lineStart: number } | null {
  const before = text.slice(0, offset)
  const lines = before.split('\n')
  const current = lines[lines.length - 1]
  const currentIndent = current.match(/^\s*/)?.[0].length ?? 0
  let lineStart = before.length - current.length
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]
    const found = line.match(/^(\s*)\S[^\n]*:\s*!([A-Za-z0-9_-]+)/)
    if (found && (found[1].length < currentIndent || i === lines.length - 1)) {
      return { tag: found[2], indent: found[1].length, lineStart }
    }
    lineStart -= line.length + 1
  }
  return null
}

/** Keys already declared on the tagged node, to avoid duplicate completions. */
export function keysAtOffset(text: string, offset: number, indent: number): Set<string> {
  const keys = new Set<string>()
  const lines = text.slice(0, offset).split('\n')
  for (const line of lines) {
    const found = line.match(/^(\s*)([A-Za-z0-9_-]+):/)
    if (found && found[1].length === indent) keys.add(found[2])
  }
  return keys
}

/* ------------------------------------------------------------------ *
 * ShortName rename propagation
 *
 * The model tree labels are the `label` (last path segment) of an index
 * entry. When a user renames that segment in the YAML source, every `&Tag
 * /path` reference to the old name must follow, otherwise the reference
 * becomes dangling and the tree keeps showing an element that no longer
 * exists. The helpers below diff two index snapshots and rewrite such
 * references with exact document offsets.
 * ------------------------------------------------------------------ */

export interface ShortNameRename {
  fileId: string
  oldPath: string
  newPath: string
  oldName: string
  newName: string
}

function scopeKey(fileId: string, tag: string, path: string): string {
  const cut = path.lastIndexOf('/')
  return `${fileId}|${tag}|${cut < 0 ? '' : path.slice(0, cut)}`
}

/**
 * Compare two index snapshots and detect definitions whose last path segment
 * (the ShortName shown in the model tree) changed. A rename is only reported
 * when exactly one entry disappeared and exactly one appeared in the same
 * scope (same file, tag and parent path). Nested renames whose old path is
 * covered by an outer rename are filtered out — rewriting the outer prefix
 * already fixes them.
 */
export function detectShortNameRenames(
  before: YamlIndex,
  after: YamlIndex,
): ShortNameRename[] {
  const beforeByScope = new Map<string, IndexEntry[]>()
  const afterByScope = new Map<string, IndexEntry[]>()
  const push = (map: Map<string, IndexEntry[]>, key: string, entry: IndexEntry) => {
    const list = map.get(key) ?? []
    list.push(entry)
    map.set(key, list)
  }
  for (const entry of before.entries) push(beforeByScope, scopeKey(entry.fileId, entry.tag, entry.path), entry)
  for (const entry of after.entries) push(afterByScope, scopeKey(entry.fileId, entry.tag, entry.path), entry)

  const found: ShortNameRename[] = []
  for (const [scope, afterEntries] of afterByScope) {
    const beforeEntries = beforeByScope.get(scope) ?? []
    const beforeLabels = new Set(beforeEntries.map((entry) => entry.label))
    const afterLabels = new Set(afterEntries.map((entry) => entry.label))
    const removed = beforeEntries.filter((entry) => !afterLabels.has(entry.label))
    const added = afterEntries.filter((entry) => !beforeLabels.has(entry.label))
    if (removed.length !== 1 || added.length !== 1) continue
    found.push({
      fileId: afterEntries[0].fileId,
      oldPath: removed[0].path,
      newPath: added[0].path,
      oldName: removed[0].label,
      newName: added[0].label,
    })
  }

  // Keep only the outermost renames: a rename of `/A/B` also covers `/A/B/C`.
  return found.filter((rename) => !found.some((other) =>
    other !== rename && rename.oldPath.startsWith(`${other.oldPath}/`),
  ))
}

export interface PathRewrite {
  from: number
  to: number
  insert: string
}

/**
 * Find every `&Tag /path` reference that points at a renamed definition (or
 * one of its descendants) and return a replacement for just the path span.
 * Returns `null` when nothing changes.
 */
export function planReferenceRewrite(
  text: string,
  renames: ShortNameRename[],
): PathRewrite[] | null {
  if (!renames.length) return null
  const re = /&([A-Za-z0-9_-]+)([ \t]+)(\/[^\s'"#]*)/g
  const changes: PathRewrite[] = []
  let match: RegExpExecArray | null
  while ((match = re.exec(text)) !== null) {
    const path = match[3]
    // `match[0]` = `&` + tag + whitespace + path.
    const pathFrom = match.index + match[0].indexOf(path)
    for (const rename of renames) {
      if (path !== rename.oldPath && !path.startsWith(`${rename.oldPath}/`)) continue
      changes.push({
        from: pathFrom,
        to: pathFrom + path.length,
        insert: rename.newPath + path.slice(rename.oldPath.length),
      })
      break
    }
  }
  return changes.length ? changes : null
}

/** Apply path rewrites to a plain text string. */
export function applyPathRewrites(text: string, changes: PathRewrite[]): string {
  let out = text
  for (let i = changes.length - 1; i >= 0; i -= 1) {
    const change = changes[i]
    out = out.slice(0, change.from) + change.insert + out.slice(change.to)
  }
  return out
}
