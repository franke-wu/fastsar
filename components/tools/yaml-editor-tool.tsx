'use client'

import dynamic from 'next/dynamic'
import {
  forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState,
} from 'react'
import { EditorState, RangeSetBuilder, StateEffect } from '@codemirror/state'
import {
  Decoration, EditorView, drawSelection, dropCursor, highlightActiveLine,
  highlightActiveLineGutter, hoverTooltip, keymap, lineNumbers, ViewPlugin,
  type DecorationSet, type ViewUpdate,
} from '@codemirror/view'
import {
  autocompletion, closeBrackets, closeBracketsKeymap, closeCompletion, completionKeymap,
  startCompletion, type CompletionContext, type CompletionResult,
} from '@codemirror/autocomplete'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import {
  bracketMatching, foldGutter, foldKeymap, HighlightStyle, indentOnInput, syntaxHighlighting,
} from '@codemirror/language'
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search'
import { yaml } from '@codemirror/lang-yaml'
import { tags as hlTags } from '@lezer/highlight'
import { XMLBuilder, XMLParser } from 'fast-xml-parser'
import {
  ChevronDown, ChevronRight, Download, FileJson2, FilePlus2, FileText,
  Folder, FolderOpen, FolderPlus, Package, Pencil, Table2, Trash2, Upload, X,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { SwcEditorLogo } from '@/components/brand/tool-logos'
import { cn } from '@/lib/utils'
import { arxml2yaml, yaml2arxml, yamlFilesToArxml } from '@/lib/arxml-yaml-codec'
import { createZip } from '@/lib/zip'
import { readLocalJson, writeLocalJson, STORAGE_KEYS } from '@/lib/browser-storage'
import { YamlSearchPanel } from './yaml-search-panel'
import {
  REFERENCE_TAGS, VALUE_TAGS, applyPathRewrites, attributeDescription, buildYamlIndex,
  candidatesFor, classDescription, contentOfEntry, detectShortNameRenames,
  findDefinitionOffset, keysAtOffset, matchingTagsByAttribute, planReferenceRewrite,
  resolveReference, scanReferences, tagAtOffset,
  type ClassMetaMap, type EditorSource, type IndexEntry, type PathRewrite, type RefSpan,
  type ShortNameRename, type YamlIndex,
} from '@/lib/yaml-editor-index'

const PathGrid = dynamic(() => import('./path-grid'), { ssr: false })

/** Load the generated AUTOSAR class metadata on demand, once per session. */
let classMetaPromise: Promise<ClassMetaMap> | null = null
function loadClassMeta(): Promise<ClassMetaMap> {
  if (!classMetaPromise) {
    classMetaPromise = fetch('/data/autosar-class-meta.json')
      .then((response) => response.ok ? response.json() : Promise.reject(new Error('metadata')))
      .then((raw: ClassMetaMap) => {
        const meta: ClassMetaMap = {}
        for (const [tag, entry] of Object.entries(raw)) {
          const attributes = { ...entry.attributes }
          delete attributes.ShortName
          meta[tag] = { ...entry, attributes }
        }
        return meta
      })
      .catch((error) => {
        classMetaPromise = null
        throw error
      })
  }
  return classMetaPromise
}

interface EditorFile extends EditorSource {
  path: string
}

interface Project {
  id: string
  name: string
}

interface TreeNode {
  name: string
  path: string
  children: Map<string, TreeNode>
  file?: EditorFile
  isProject?: boolean
}

interface Runtime {
  index: YamlIndex
  spans: RefSpan[]
  files: EditorFile[]
  activeId: string
  texts: Map<string, string>
  classMeta: ClassMetaMap
}

interface Stats {
  resolved: number
  missing: number
  external: number
  objects: number
}

/** Editor workspace cached in localStorage so files survive a reload. */
interface PersistedSwcSession {
  version: 1
  files: EditorFile[]
  projects: Project[]
  folders: string[]
  activeProjectId: string
  selectedFolder: string
  activeId: string
}

function isPersistedFile(value: unknown): value is EditorFile {
  const file = value as Partial<EditorFile> | null
  return !!file
    && typeof file.id === 'string'
    && typeof file.name === 'string'
    && typeof file.path === 'string'
    && typeof file.text === 'string'
    && (file.kind === 'yaml' || file.kind === 'json' || file.kind === 'other')
}

function isPersistedProject(value: unknown): value is Project {
  const project = value as Partial<Project> | null
  return !!project && typeof project.id === 'string' && typeof project.name === 'string'
}

/** A file pushed into the editor from an outside workbench (already converted to YAML). */
export interface EditorInputFile {
  name: string
  path: string
  text: string
}

/** One indexed definition the outside workbench can ask us to jump to. */
export interface EditorLocateTarget {
  shortName: string
  tag?: string
}

/** A lightweight document descriptor shared with a host workbench. */
export interface EditorFileInfo {
  name: string
  path: string
  kind: EditorSource['kind']
}

export interface YamlEditorHandle {
  /** All currently open documents with their latest in-editor text. */
  getAllFiles(): Array<EditorInputFile & { kind: EditorSource['kind'] }>
  /** Replace the open file set with the given files (yaml text only). */
  loadFiles(files: EditorInputFile[]): void
  /** Add/replace files incrementally, keeping the rest of the open file set. */
  mergeFiles(files: EditorInputFile[]): void
  /** Jump to a definition by ShortName; returns true if a match was found. */
  locate(target: EditorLocateTarget): boolean
  /** Path of the currently active document. */
  getActiveFilePath(): string | null
  /** Make the document with the given path active; returns true if found. */
  setActiveFile(path: string): boolean
  /** Replace the text of an open document by path (used by ARXML overwrite import). */
  updateFileText(path: string, text: string): boolean
  /** Rename an open YAML document (name/path); returns true on success. */
  renameFile(path: string, newName: string): boolean
  /** Export the active YAML file as one ARXML (downloads the file). */
  exportSingleArxml(): void
  /** Export all open YAML files merged into one ARXML (downloads the file). */
  exportAllArxml(): void
  /** Re-measure the editor after a hidden tab becomes visible. */
  refresh(): void
  /** Number of indexed definition objects currently available. */
  definitionCount(): number
  /** List of short names currently indexed (for tree cross-referencing). */
  definitionNames(): string[]
}

interface YamlEditorToolProps {
  embedded?: boolean
  /** Notified when the cursor moves onto a definition, so the host tree can sync. */
  onActiveDefinition?: (name: string | null) => void
  /** Notified after a definition ShortName was renamed in the editor. */
  onShortNameRenamed?: (renames: ShortNameRename[]) => void
  /** Notified when the open document list (names/paths/kinds) changes. */
  onFilesChanged?: (files: EditorFileInfo[]) => void
}

const xmlBuilder = new XMLBuilder({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  format: true,
  indentBy: '  ',
  suppressEmptyNode: false,
})

const refreshEffect = StateEffect.define<null>()
const NEW_FILE_TEXT = '# AUTOSAR: 4.2.2\n'
const HIDDEN_ATTRIBUTES = new Set(['ShortName'])

function attributeTemplate(
  attributes: string[],
  tag: string,
  indent: number,
  conditionalAttributes: string[] = [],
): string[] {
  const pad = ' '.repeat(indent)
  const lines: string[] = []
  const seen = new Set<string>()
  const appendConditional = (variantsIndent: number) => {
    lines.push(`${' '.repeat(variantsIndent)}SwDataDefPropsVariants:`)
    lines.push(`${' '.repeat(variantsIndent + 2)}- !SwDataDefPropsConditional`)
    for (const attr of [...conditionalAttributes].reverse()) {
      if (!attr || HIDDEN_ATTRIBUTES.has(attr)) continue
      lines.push(`${' '.repeat(variantsIndent + 4)}${attr}:`)
    }
  }
  for (const key of [...attributes].reverse()) {
    if (!key || HIDDEN_ATTRIBUTES.has(key) || seen.has(key)) continue
    seen.add(key)
    if (tag === 'SwDataDefProps' && key === 'SwDataDefPropsVariants') {
      appendConditional(indent)
      continue
    }
    if (key === 'SwDataDefProps') {
      lines.push(`${pad}SwDataDefProps:`)
      appendConditional(indent + 2)
      continue
    }
    lines.push(`${pad}${key}:`)
  }
  return lines
}

function fileKind(name: string): EditorSource['kind'] {
  if (/\.ya?ml$/i.test(name)) return 'yaml'
  if (/\.json$/i.test(name)) return 'json'
  return 'other'
}

function joinPath(dir: string, name: string): string {
  return dir ? `${dir}/${name}` : name
}

function dirOf(path: string): string {
  const index = path.lastIndexOf('/')
  return index < 0 ? '' : path.slice(0, index)
}

function baseOf(path: string): string {
  const index = path.lastIndexOf('/')
  return index < 0 ? path : path.slice(index + 1)
}

function commonAncestors(path: string): string[] {
  const segments = path.split('/').filter(Boolean)
  const out: string[] = []
  for (let i = 1; i <= segments.length; i += 1) out.push(segments.slice(0, i).join('/'))
  return out
}

/** True when `path` is `prefix` itself or lives underneath it. */
function isUnderPath(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`)
}

function buildTree(files: EditorFile[], folders: string[], projects: Project[]): TreeNode {
  const root: TreeNode = { name: '', path: '', children: new Map() }
  const ensure = (path: string): TreeNode => {
    const segments = path.split('/').filter(Boolean)
    let node = root
    segments.forEach((segment, index) => {
      const currentPath = segments.slice(0, index + 1).join('/')
      let next = node.children.get(segment)
      if (!next) {
        next = { name: segment, path: currentPath, children: new Map() }
        node.children.set(segment, next)
      }
      node = next
    })
    return node
  }
  for (const project of projects) {
    const node = ensure(project.name)
    node.isProject = true
  }
  for (const folder of folders) ensure(folder)
  for (const file of files) {
    const node = ensure(file.path)
    node.file = file
  }
  return root
}

function shortDoc(text: string, max = 90): string {
  const flat = (text || '').replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max)}…` : flat
}

function collectStats(index: YamlIndex, spans: RefSpan[]): Stats {
  let resolved = 0
  let missing = 0
  let external = 0
  for (const span of spans) {
    if (span.resolved) resolved += 1
    else if (span.external) external += 1
    else missing += 1
  }
  return { resolved, missing, external, objects: index.entries.length }
}

const highlightStyle = HighlightStyle.define([
  { tag: hlTags.comment, color: '#94a3b8', fontStyle: 'italic' },
  { tag: [hlTags.propertyName, hlTags.definition(hlTags.propertyName)], color: '#1d4ed8' },
  { tag: [hlTags.string, hlTags.special(hlTags.string)], color: '#0f766e' },
  { tag: [hlTags.number, hlTags.bool, hlTags.null], color: '#b45309' },
  { tag: [hlTags.punctuation, hlTags.separator], color: '#64748b' },
  { tag: hlTags.tagName, color: '#15803d', fontWeight: '600' },
])

const editorTheme = EditorView.theme({
  '&': { height: '100%', fontSize: '12.5px', backgroundColor: '#ffffff' },
  '.cm-scroller': { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', lineHeight: '1.6' },
  '.cm-content': { padding: '12px 0 60px', caretColor: '#2563eb' },
  '.cm-line': { padding: '0 14px 0 8px' },
  '.cm-gutters': { backgroundColor: '#f8fafc', color: '#94a3b8', borderRight: '1px solid #e2e8f0' },
  '.cm-foldGutter .cm-gutterElement': { padding: '0 4px', color: '#94a3b8', cursor: 'pointer', fontSize: '11px', lineHeight: '1.6' },
  '.cm-foldGutter .cm-gutterElement:hover': { color: '#334155' },
  '.cm-foldPlaceholder': { backgroundColor: '#eef2f7', border: '1px solid #cbd5e1', color: '#64748b', padding: '0 4px', margin: '0 2px', borderRadius: '3px' },
  '.cm-activeLine': { backgroundColor: '#f1f5f9aa' },
  '.cm-activeLineGutter': { backgroundColor: '#eef2ff', color: '#4338ca' },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground': { backgroundColor: '#dbeafe' },
  '.cm-tooltip': { border: '1px solid #cbd5e1', borderRadius: '8px', backgroundColor: '#ffffff', boxShadow: '0 12px 32px rgba(15,23,42,.14)' },
  '.cm-tooltip-autocomplete > ul': { fontFamily: 'ui-monospace, Menlo, Consolas, monospace', fontSize: '12px', maxHeight: '280px' },
  '.cm-tooltip-autocomplete > ul > li[aria-selected]': { backgroundColor: '#e0e7ff', color: '#1e1b4b' },
})

export const YamlEditorTool = forwardRef<YamlEditorHandle, YamlEditorToolProps>(
function YamlEditorTool({ embedded = false, onActiveDefinition, onShortNameRenamed, onFilesChanged }, ref) {
  const [files, setFiles] = useState<EditorFile[]>([])
  const [projects, setProjects] = useState<Project[]>([])
  const [folders, setFolders] = useState<string[]>([])
  const [activeProjectId, setActiveProjectId] = useState('')
  const [selectedFolder, setSelectedFolder] = useState('')
  const [renamingPath, setRenamingPath] = useState<string | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [activeId, setActiveId] = useState('')
  const [stats, setStats] = useState<Stats>({ resolved: 0, missing: 0, external: 0, objects: 0 })
  const [cursor, setCursor] = useState({ line: 1, col: 1 })
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [notice, setNotice] = useState('')
  const [pathPanelOpen, setPathPanelOpen] = useState(false)
  const [pathPanelWidth, setPathPanelWidth] = useState(760)
  const [treeWidth, setTreeWidth] = useState(220)
  const [storageReady, setStorageReady] = useState(false)

  const hostRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  const reindexTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingJump = useRef<{ fileId: string; offset: number } | null>(null)
  const jumpToEntryRef = useRef<((entry: IndexEntry) => void) | null>(null)
  const activeDefinitionCb = useRef<((name: string | null) => void) | undefined>(undefined)
  activeDefinitionCb.current = onActiveDefinition
  const renamedCb = useRef<((renames: ShortNameRename[]) => void) | undefined>(undefined)
  renamedCb.current = onShortNameRenamed
  const filesChangedCb = useRef<((files: EditorFileInfo[]) => void) | undefined>(undefined)
  filesChangedCb.current = onFilesChanged
  // Only user typing can legitimately rename a definition. Importing files
  // replaces whole index snapshots and must never be mistaken for a rename.
  const userEditedRef = useRef(false)
  const programmaticEditRef = useRef(false)
  const runtime = useRef<Runtime>({
    index: buildYamlIndex([]), spans: [], files: [], activeId: '', texts: new Map(), classMeta: {},
  })
  const persistTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const storageWarnedRef = useRef(false)
  const storageReadyRef = useRef(false)
  const projectsRef = useRef<Project[]>(projects)
  const foldersRef = useRef<string[]>(folders)
  const activeProjectIdRef = useRef('')
  const selectedFolderRef = useRef('')

  projectsRef.current = projects
  foldersRef.current = folders
  activeProjectIdRef.current = activeProjectId
  selectedFolderRef.current = selectedFolder

  const activeFile = useMemo(() => files.find((f) => f.id === activeId), [files, activeId])
  const activeProject = useMemo(
    () => projects.find((p) => p.id === activeProjectId),
    [projects, activeProjectId],
  )
  const tree = useMemo(
    () => buildTree(files, folders, projects),
    [files, folders, projects],
  )
  // Rebuilt on every reindex (stats is a fresh object each time).
  // Cross-component: aggregate every indexed object across all open files.
  const pathScope = useMemo(
    () => ({ entries: runtime.current.index.entries, scope: 'All projects' }),
    [stats],
  )

  const updateStats = useCallback(() => {
    setStats(collectStats(runtime.current.index, runtime.current.spans))
  }, [])

  const reindex = useCallback(() => {
    const state = runtime.current
    const sources = state.files.map((file) => ({
      ...file,
      text: state.texts.get(file.id) ?? file.text,
    }))
    const previous = state.index
    const nextIndex = buildYamlIndex(sources, state.classMeta)
    const userEdited = userEditedRef.current
    userEditedRef.current = false
    const renames = userEdited ? detectShortNameRenames(previous, nextIndex) : []

    if (renames.length) {
      // A definition ShortName changed in the YAML source. Rewrite every
      // `&Tag /path` reference pointing at the old name (including references
      // to its descendants) across all open documents so the tree label and
      // the reference paths stay in sync.
      const view = viewRef.current
      const activeChanges: PathRewrite[] = []
      for (const file of state.files) {
        const text = state.texts.get(file.id) ?? file.text
        const changes = planReferenceRewrite(text, renames)
        if (!changes) continue
        state.texts.set(file.id, applyPathRewrites(text, changes))
        if (file.id === state.activeId && view) activeChanges.push(...changes)
      }
      if (view && activeChanges.length) {
        programmaticEditRef.current = true
        view.dispatch({ changes: activeChanges })
        programmaticEditRef.current = false
      }
      // Rebuild against the rewritten text so references resolve again.
      state.index = buildYamlIndex(state.files.map((file) => ({
        ...file,
        text: state.texts.get(file.id) ?? file.text,
      })), state.classMeta)
      renamedCb.current?.(renames)
    } else {
      state.index = nextIndex
    }

    state.spans = scanReferences(
      viewRef.current?.state.doc.toString() ?? '',
      state.index,
    )
    updateStats()
    viewRef.current?.dispatch({ effects: refreshEffect.of(null) })
    filesChangedCb.current?.(state.files.map((f) => ({
      name: f.name, path: f.path, kind: f.kind,
    })))
  }, [updateStats])

  const scheduleReindex = useCallback(() => {
    if (reindexTimer.current) clearTimeout(reindexTimer.current)
    reindexTimer.current = setTimeout(() => {
      reindexTimer.current = null
      reindex()
    }, 260)
  }, [reindex])

  /* ---------------- LocalStorage session cache ---------------- */
  const persistSession = useCallback(() => {
    if (embedded || typeof window === 'undefined') return
    const state = runtime.current
    const payload: PersistedSwcSession = {
      version: 1,
      files: state.files.map((file) => ({
        ...file,
        text: state.texts.get(file.id) ?? file.text,
      })),
      projects: projectsRef.current,
      folders: foldersRef.current,
      activeProjectId: activeProjectIdRef.current,
      selectedFolder: selectedFolderRef.current,
      activeId: state.activeId,
    }
    if (!writeLocalJson(STORAGE_KEYS.swcSession, payload) && !storageWarnedRef.current) {
      storageWarnedRef.current = true
      setNotice('Local storage is full — workspace changes are no longer cached')
    }
  }, [embedded])

  const schedulePersist = useCallback(() => {
    if (embedded || typeof window === 'undefined') return
    if (persistTimer.current) clearTimeout(persistTimer.current)
    persistTimer.current = setTimeout(() => {
      persistTimer.current = null
      persistSession()
    }, 300)
  }, [embedded, persistSession])

  // Restore the cached workspace before CodeMirror is created so the editor
  // opens directly on the last active file.
  useEffect(() => {
    if (embedded) {
      storageReadyRef.current = true
      setStorageReady(true)
      return
    }
    const cachedTreeWidth = readLocalJson<number>(STORAGE_KEYS.swcTreeWidth)
    if (typeof cachedTreeWidth === 'number' && Number.isFinite(cachedTreeWidth)) {
      setTreeWidth(Math.max(160, Math.min(640, cachedTreeWidth)))
    }
    const saved = readLocalJson<PersistedSwcSession>(STORAGE_KEYS.swcSession)
    if (saved && saved.version === 1 && Array.isArray(saved.files)) {
      const restoredFiles = saved.files.filter(isPersistedFile)
      const restoredProjects = (Array.isArray(saved.projects) ? saved.projects : []).filter(isPersistedProject)
      const restoredFolders = (Array.isArray(saved.folders) ? saved.folders : [])
        .filter((folder): folder is string => typeof folder === 'string')
      if (restoredFiles.length || restoredProjects.length) {
        const active = restoredFiles.some((file) => file.id === saved.activeId)
          ? saved.activeId
          : (restoredFiles[0]?.id ?? '')
        runtime.current.files = restoredFiles
        runtime.current.texts = new Map(restoredFiles.map((file) => [file.id, file.text]))
        runtime.current.activeId = active
        setFiles(restoredFiles)
        setProjects(restoredProjects)
        setFolders(restoredFolders)
        setActiveProjectId(
          restoredProjects.some((project) => project.id === saved.activeProjectId)
            ? saved.activeProjectId
            : (restoredProjects[0]?.id ?? ''),
        )
        setSelectedFolder(typeof saved.selectedFolder === 'string' ? saved.selectedFolder : '')
        setActiveId(active)
        if (restoredFiles.length) {
          setNotice(`Restored ${restoredFiles.length} cached file${restoredFiles.length === 1 ? '' : 's'} from this browser`)
        }
      }
    }
    storageReadyRef.current = true
    setStorageReady(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [embedded])

  // Save the workspace whenever files, projects or the active file change.
  useEffect(() => {
    if (!storageReadyRef.current || !storageReady) return
    schedulePersist()
  }, [files, projects, folders, activeProjectId, selectedFolder, activeId, storageReady, schedulePersist])

  /* ---------------- CodeMirror setup ---------------- */
  useEffect(() => {
    const host = hostRef.current
    if (!host) return

    const completionSource = (context: CompletionContext): CompletionResult | null => {
      const line = context.state.doc.lineAt(context.pos)
      const before = line.text.slice(0, context.pos - line.from)

      // 1. `&Tag /path` — complete paths of objects defined with the `&Tag` class.
      const refMatch = before.match(/&([A-Za-z0-9_-]+)[ \t]*(\/[^\s'"#]*)$/)
      if (refMatch) {
        const [, tag, typed] = refMatch
        const candidates = candidatesFor(runtime.current.index, tag, typed, 100)
        if (!candidates.length) return null
        return {
          from: context.pos - typed.length,
          to: context.pos,
          validFor: /^\/[^\s'"#]*$/,
          options: candidates.map((entry) => ({
            label: entry.path,
            detail: `${entry.label} · ${entry.tag} · ${entry.fileName}`,
            info: `&${tag} → ${entry.tag}\n${entry.path}\n${entry.fileName}`,
            type: entry.source === 'json' ? 'constant' : 'property',
            boost: entry.path.toLowerCase().startsWith(typed.toLowerCase()) ? 1 : 0,
            apply: (view, _completion, from, to) => {
              const lineStart = view.state.doc.lineAt(from).from
              const prefix = view.state.doc.sliceString(lineStart, from)
              const insert = /[ \t]$/.test(prefix) ? entry.path : ` ${entry.path}`
              view.dispatch({
                changes: { from, to, insert },
                selection: { anchor: from + insert.length },
              })
            },
          })),
        }
      }

      // 2. `!Tag` — complete known value tags; also reverse-lookup classes by attribute name.
      const tagMatch = before.match(/!([A-Za-z0-9_-]*)$/)
      if (tagMatch) {
        const typed = tagMatch[1]
        const partial = typed.toLowerCase()
        const known = [...new Set([...VALUE_TAGS, ...runtime.current.index.tags])]
        const byName = known.filter((tag) => tag.toLowerCase().startsWith(partial))
        const byAttribute = partial ? matchingTagsByAttribute(runtime.current.index, typed) : []
        const attrMatches = new Map(byAttribute.map((entry) => [entry.tag, entry.attributes]))
        const choices = [...new Set([...byName, ...byAttribute.map((entry) => entry.tag)])]
        if (!choices.length) return null
        const toOption = (tag: string) => {
          const desc = classDescription(runtime.current.index, tag)
          const dest = runtime.current.index.classMeta[tag]?.dest
          const matchedAttrs = attrMatches.get(tag)
          const nameMatched = tag.toLowerCase().startsWith(partial)
          const attrLabel = matchedAttrs?.length
            ? `含属性 ${matchedAttrs.slice(0, 2).join(', ')}${matchedAttrs.length > 2 ? ` +${matchedAttrs.length - 2}` : ''}`
            : ''
          const detail = nameMatched
            ? (dest || shortDoc(desc, 60))
            : [attrLabel, dest].filter(Boolean).join(' · ')
          const infoParts = [desc]
          if (!nameMatched && matchedAttrs?.length) {
            for (const key of matchedAttrs.slice(0, 3)) {
              const attrDesc = attributeDescription(runtime.current.index, tag, key)
              if (attrDesc) infoParts.push(`${key}: ${shortDoc(attrDesc, 180)}`)
            }
          }
          return {
            label: tag,
            type: 'type' as const,
            boost: nameMatched ? 2 : 1,
            apply: (view: EditorView, _completion: unknown, from: number, to: number) => {
              const line = view.state.doc.lineAt(from)
              const indent = line.text.match(/^\s*/)?.[0].length ?? 0
              const attrs = (runtime.current.index.attributesByTag.get(tag) ?? [])
                .filter((key) => key && !HIDDEN_ATTRIBUTES.has(key))
              const conditional = runtime.current.index.attributesByTag.get('SwDataDefPropsConditional') ?? []
              const props = attributeTemplate(attrs, tag, indent + 2, conditional)
              const insert = props.length ? `${tag}\n${props.join('\n')}` : tag
              view.dispatch({
                changes: { from, to, insert },
                selection: { anchor: from + tag.length },
              })
            },
            detail: detail || (nameMatched ? undefined : attrLabel),
            info: infoParts.filter(Boolean).join('\n\n') || undefined,
          }
        }
        return {
          from: context.pos - typed.length,
          to: context.pos,
          options: choices.map(toOption),
        }
      }

      // 3. `&Tag` — complete the type marker itself.
      const anchorMatch = before.match(/&([A-Za-z0-9_-]*)$/)
      if (anchorMatch) {
        const partial = anchorMatch[1].toLowerCase()
        const choices = [...new Set([...REFERENCE_TAGS, ...runtime.current.index.anchors, ...Object.keys(runtime.current.index.classMeta)])]
          .filter((tag) => tag.toLowerCase().startsWith(partial))
        if (!choices.length) return null
        return {
          from: context.pos - partial.length,
          to: context.pos,
          options: choices.map((tag) => {
            const desc = classDescription(runtime.current.index, tag)
            const dest = runtime.current.index.classMeta[tag]?.dest
            return {
              label: tag,
              type: 'type',
              apply: (view: EditorView, _completion: unknown, from: number, to: number) => {
                view.dispatch({
                  changes: { from, to, insert: `${tag} /` },
                  selection: { anchor: from + tag.length + 2 },
                })
                startCompletion(view)
              },
              detail: dest || shortDoc(desc, 60),
              info: desc || undefined,
            }
          }),
        }
      }

      // 4. Attributes of the enclosing `!Tag` node.
      if (/^\s*[A-Za-z0-9_-]*$/.test(before)) {
        const text = context.state.doc.toString()
        const contextTag = tagAtOffset(text, context.pos)
        if (contextTag) {
          const existing = keysAtOffset(text, context.pos, contextTag.indent + 2)
          const attrs = runtime.current.index.attributesByTag.get(contextTag.tag) ?? []
          const choices = attrs.filter((key) => key && !HIDDEN_ATTRIBUTES.has(key) && !existing.has(key))
          if (!choices.length) return null
          return {
            from: line.from + (before.match(/^\s*/)?.[0].length ?? 0),
            to: context.pos,
            options: choices.map((key) => {
              const desc = attributeDescription(runtime.current.index, contextTag.tag, key)
              return {
                label: key,
                type: 'property',
                detail: shortDoc(desc, 80) || `!${contextTag.tag}`,
                info: desc || `No Desc declared for !${contextTag.tag}.${key}`,
                apply: key === 'SwDataDefProps'
                  ? (view, _completion, from, to) => {
                    const currentLine = view.state.doc.lineAt(from)
                    const indent = currentLine.text.match(/^\s*/)?.[0].length ?? 0
                    const conditional = runtime.current.index.attributesByTag.get('SwDataDefPropsConditional') ?? []
                    const insert = [
                      'SwDataDefProps:',
                      `${' '.repeat(indent + 2)}SwDataDefPropsVariants:`,
                      `${' '.repeat(indent + 4)}- !SwDataDefPropsConditional`,
                      ...[...conditional]
                        .reverse()
                        .filter((key) => key && !HIDDEN_ATTRIBUTES.has(key))
                        .map((key) => `${' '.repeat(indent + 6)}${key}:`),
                    ].join('\n')
                    view.dispatch({
                      changes: { from, to, insert },
                      selection: { anchor: from + 'SwDataDefProps:'.length },
                    })
                  }
                  : `${key}: `,
              }
            }),
          }
        }
      }
      return null
    }

    const buildDecorations = (view: EditorView): DecorationSet => {
      const text = view.state.doc.toString()
      runtime.current.spans = scanReferences(text, runtime.current.index)
      const marks: { from: number; to: number; decoration: Decoration }[] = []
      const add = (from: number, to: number, decoration: Decoration) => {
        if (from < to) marks.push({ from, to, decoration })
      }
      for (const match of text.matchAll(/!([A-Za-z0-9_-]+)/g)) {
        add(match.index, match.index + match[0].length, Decoration.mark({ class: 'cm-ecuc-tag' }))
      }
      for (const match of text.matchAll(/&([A-Za-z0-9_-]+)/g)) {
        add(match.index, match.index + match[0].length, Decoration.mark({ class: 'cm-ecuc-anchor' }))
      }
      // ShortName of a tagged node: `DemGeneral: !EcucContainerValue`.
      for (const match of text.matchAll(/^([ \t]*)([A-Za-z0-9_][A-Za-z0-9_-]*):[ \t]*![A-Za-z0-9_-]+/gm)) {
        const from = match.index + match[1].length
        add(from, from + match[2].length, Decoration.mark({ class: 'cm-ecuc-shortname' }))
      }
      for (const span of runtime.current.spans) {
        const base = span.resolved
          ? 'cm-ecuc-ref-ok'
          : span.external ? '' : 'cm-ecuc-ref-missing'
        if (!base) continue
        // The last path segment is the target object's ShortName.
        const lastSlash = span.path.lastIndexOf('/')
        const shortFrom = lastSlash >= 0 ? span.pathFrom + lastSlash + 1 : span.pathFrom
        if (shortFrom > span.pathFrom) {
          add(span.pathFrom, shortFrom, Decoration.mark({ class: base }))
        }
        add(shortFrom, span.pathTo, Decoration.mark({ class: `${base} cm-ecuc-shortname` }))
      }
      marks.sort((a, b) => a.from - b.from || a.to - b.to)
      const builder = new RangeSetBuilder<Decoration>()
      let lastEnd = -1
      for (const mark of marks) {
        if (mark.from < lastEnd) continue
        builder.add(mark.from, mark.to, mark.decoration)
        lastEnd = mark.to
      }
      return builder.finish()
    }

    const decorationPlugin = ViewPlugin.fromClass(class {
      decorations: DecorationSet
      constructor(view: EditorView) { this.decorations = buildDecorations(view) }
      update(update: ViewUpdate) {
        const forced = update.transactions.some((tr) => tr.effects.some((e) => e.is(refreshEffect)))
        if (update.docChanged || update.viewportChanged || forced) {
          this.decorations = buildDecorations(update.view)
          if (forced) updateStats()
        }
      }
    }, { decorations: (plugin) => plugin.decorations })

    const buildIndentGuides = (view: EditorView): DecorationSet => {
      const builder = new RangeSetBuilder<Decoration>()
      for (const { from, to } of view.visibleRanges) {
        let pos = from
        while (pos <= to) {
          const line = view.state.doc.lineAt(pos)
          const indentText = line.text.match(/^[ \t]*/)?.[0] ?? ''
          if (line.text.slice(indentText.length).trim()) {
            let cols = 0
            for (const ch of indentText) cols += ch === '\t' ? 2 : 1
            const levels = Math.floor(cols / 2)
            if (levels > 0) {
              const images: string[] = []
              const positions: string[] = []
              const sizes: string[] = []
              for (let level = 0; level < levels; level += 1) {
                images.push('linear-gradient(to bottom, #cbd5e1 0 4px, transparent 4px 8px)')
                positions.push(`calc(8px + ${level * 2}ch) 0`)
                sizes.push('1px 8px')
              }
              builder.add(line.from, line.from, Decoration.line({
                class: 'cm-indent-guides',
                attributes: {
                  style: `background-image:${images.join(',')};background-position:${positions.join(',')};background-size:${sizes.join(',')};background-repeat:repeat-y;`,
                },
              }))
            }
          }
          pos = line.to + 1
        }
      }
      return builder.finish()
    }

    const indentGuidesPlugin = ViewPlugin.fromClass(class {
      decorations: DecorationSet
      constructor(view: EditorView) { this.decorations = buildIndentGuides(view) }
      update(update: ViewUpdate) {
        const forced = update.transactions.some((tr) => tr.effects.some((e) => e.is(refreshEffect)))
        if (update.docChanged || update.viewportChanged || update.geometryChanged || forced) {
          this.decorations = buildIndentGuides(update.view)
        }
      }
    }, { decorations: (plugin) => plugin.decorations })

    const docDom = (title: string, desc: string): HTMLElement => {
      const dom = document.createElement('div')
      dom.className = 'cm-ecuc-tooltip cm-ecuc-doc'
      const header = document.createElement('div')
      header.className = 'cm-ecuc-tooltip-head'
      header.textContent = title
      dom.appendChild(header)
      const body = document.createElement('div')
      body.className = 'cm-ecuc-doc-desc'
      body.textContent = desc || 'No description available.'
      dom.appendChild(body)
      return dom
    }

    const infoTooltip = hoverTooltip((view, pos) => {
      const text = view.state.doc.toString()
      const line = view.state.doc.lineAt(pos)
      const relative = pos - line.from

      // 1. `!Tag` — ClassDesc + every declared attribute with its Desc.
      for (const match of line.text.matchAll(/!([A-Za-z0-9_-]+)/g)) {
        const start = match.index ?? 0
        if (relative < start || relative > start + match[0].length) continue
        const tag = match[1]
        const meta = runtime.current.index.classMeta[tag]
        if (!meta) return null
        const dom = docDom(
          `!${tag}${meta.dest ? ` · ${meta.dest}` : ''}`,
          meta.classDesc,
        )
        const list = document.createElement('div')
        list.className = 'cm-ecuc-doc-attrs'
        for (const [key, desc] of Object.entries(meta.attributes)) {
          const row = document.createElement('div')
          row.className = 'cm-ecuc-doc-attr'
          const name = document.createElement('span')
          name.className = 'cm-ecuc-doc-key'
          name.textContent = key
          const info = document.createElement('span')
          info.className = 'cm-ecuc-doc-text'
          info.textContent = shortDoc(desc, 180)
          row.appendChild(name)
          row.appendChild(info)
          list.appendChild(row)
        }
        dom.appendChild(list)
        return {
          pos: line.from + start,
          end: line.from + start + match[0].length,
          above: false,
          create: () => ({ dom }),
        }
      }

      // 2. Attribute key — the Desc declared by generated class metadata.
      const keyMatch = line.text.match(/^(\s*)([A-Za-z0-9_-]+)(?=\s*:)/)
      if (keyMatch) {
        const start = keyMatch[1].length
        const end = start + keyMatch[2].length
        if (relative >= start && relative <= end) {
          const contextTag = tagAtOffset(text, pos)
          const desc = contextTag
            ? attributeDescription(runtime.current.index, contextTag.tag, keyMatch[2])
            : ''
          if (desc) {
            return {
              pos: line.from + start,
              end: line.from + end,
              above: false,
              create: () => ({ dom: docDom(`${keyMatch[2]} · !${contextTag?.tag}`, desc) }),
            }
          }
        }
      }

      // 3. `&Tag /path` — target path picker.
      const span = runtime.current.spans.find((s) => pos >= s.pathFrom && pos <= s.pathTo)
      if (!span) return null
      const candidates = candidatesFor(runtime.current.index, span.tag, span.path, 8)
      return {
        pos: span.pathFrom,
        end: span.pathTo,
        above: false,
        create: () => {
          const dom = document.createElement('div')
          dom.className = 'cm-ecuc-tooltip'
          const header = document.createElement('div')
          header.className = 'cm-ecuc-tooltip-head'
          header.textContent = span.resolved
            ? `&${span.tag} · resolved`
            : span.external ? `&${span.tag} · external` : `&${span.tag} · no local match`
          dom.appendChild(header)
          const resolved = resolveReference(runtime.current.index, span.tag, span.path)[0]
          if (resolved) {
            // Show the actual object content behind this path, not the
            // attribute descriptions from the class metadata.
            const content = contentOfEntry(
              runtime.current.texts.get(resolved.fileId) ?? '',
              resolved,
            )
            const section = document.createElement('div')
            section.className = 'cm-ecuc-doc-content-wrap'
            const title = document.createElement('div')
            title.className = 'cm-ecuc-tooltip-hint'
            title.textContent = `${resolved.tag} · ${resolved.path}`
            section.appendChild(title)
            if (content) {
              const pre = document.createElement('pre')
              pre.className = 'cm-ecuc-doc-content'
              pre.textContent = content
              section.appendChild(pre)
            }
            dom.appendChild(section)
          }
          if (candidates.length) {
            const hint = document.createElement('div')
            hint.className = 'cm-ecuc-tooltip-hint'
            hint.textContent = 'Click to select a target path'
            dom.appendChild(hint)
            for (const entry of candidates as IndexEntry[]) {
              const button = document.createElement('button')
              button.type = 'button'
              button.textContent = entry.path
              button.title = `${entry.tag} · ${entry.fileName}`
              button.addEventListener('click', () => {
                view.dispatch({
                  changes: { from: span.pathFrom, to: span.pathTo, insert: entry.path },
                  selection: { anchor: span.pathFrom + entry.path.length },
                })
                view.focus()
              })
              dom.appendChild(button)
            }
          }
          return { dom }
        },
      }
    })

    const jumpToEntry = (entry: IndexEntry) => {
      const view = viewRef.current
      if (!view) return
      const targetFile = runtime.current.files.find((f) => f.id === entry.fileId)
      if (!targetFile) {
        setNotice(`Definition file not found: ${entry.fileName}`)
        return
      }
      const text = runtime.current.texts.get(entry.fileId) ?? targetFile.text
      const found = findDefinitionOffset(text, entry)
      const offset = found >= 0 ? found : 0
      closeCompletion(view)
      if (entry.fileId === runtime.current.activeId) {
        view.dispatch({
          selection: { anchor: offset },
          effects: EditorView.scrollIntoView(offset, { y: 'center' }),
        })
        view.focus()
        if (found < 0) setNotice(`Definition line not found for ${entry.path}`)
        return
      }
      pendingJump.current = { fileId: entry.fileId, offset }
      runtime.current.activeId = entry.fileId
      setActiveId(entry.fileId)
      setNotice(found >= 0
        ? `Jumped to ${entry.fileName} · ${entry.path}`
        : `Opened ${entry.fileName} (definition line not found for ${entry.path})`)
    }
    jumpToEntryRef.current = jumpToEntry

    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: runtime.current.texts.get(runtime.current.activeId) ?? '',
        extensions: [
          lineNumbers(), foldGutter({ openText: '⌄', closedText: '›' }), highlightActiveLineGutter(), highlightActiveLine(),
          history(), drawSelection(), dropCursor(), indentOnInput(), bracketMatching(),
          closeBrackets(), highlightSelectionMatches(),
          search({ top: true, createPanel: (view) => new YamlSearchPanel(view) }),
          yaml(),
          syntaxHighlighting(highlightStyle),
          editorTheme,
          EditorView.lineWrapping,
          autocompletion({
            override: [completionSource],
            activateOnTyping: true,
            maxRenderedOptions: 40,
            icons: false,
          }),
          decorationPlugin,
          indentGuidesPlugin,
          infoTooltip,
          EditorView.domEventHandlers({
            mousedown: (event, target) => {
              const pos = target.posAtCoords({ x: event.clientX, y: event.clientY })
              if (pos == null) return false
              const span = runtime.current.spans.find((s) => pos >= s.pathFrom && pos <= s.pathTo)
              if (!span) return false
              if (event.detail >= 2) {
                event.preventDefault()
                const entry = resolveReference(runtime.current.index, span.tag, span.path)[0]
                if (entry) jumpToEntry(entry)
                else if (!span.external) setNotice(`No local definition for ${span.path}`)
                return true
              }
              target.dispatch({ selection: { anchor: span.pathFrom, head: span.pathTo } })
              window.setTimeout(() => startCompletion(target), 0)
              return true
            },
          }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged && runtime.current.activeId) {
              if (programmaticEditRef.current) programmaticEditRef.current = false
              else userEditedRef.current = true
              runtime.current.texts.set(runtime.current.activeId, update.state.doc.toString())
              schedulePersist()
              scheduleReindex()
            }
            if (update.selectionSet || update.docChanged) {
              const head = update.state.selection.main.head
              const line = update.state.doc.lineAt(head)
              setCursor({ line: line.number, col: head - line.from + 1 })
              // Report the definition under the cursor to a host workbench so
              // its model tree can highlight the matching element.
              if (activeDefinitionCb.current) {
                const text = update.state.doc.toString()
                const cursorLine = update.state.doc.lineAt(head)
                // Directly on a `Name: !Tag` line.
                let name = cursorLine.text.match(/^\s*([A-Za-z0-9_-]+):\s*!/)?.[1] ?? null
                // On a child line: find the enclosing tagged definition line.
                if (!name) {
                  const tagged = tagAtOffset(text, head)
                  if (tagged) {
                    name = update.state.doc.lineAt(tagged.lineStart).text.match(/^\s*([A-Za-z0-9_-]+):/)?.[1] ?? null
                  }
                }
                activeDefinitionCb.current(name)
              }
            }
          }),
          keymap.of([
            ...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap,
            ...historyKeymap, ...completionKeymap, ...foldKeymap, indentWithTab,
          ]),
        ],
      }),
    })
    viewRef.current = view
    return () => {
      if (reindexTimer.current) clearTimeout(reindexTimer.current)
      if (persistTimer.current) {
        clearTimeout(persistTimer.current)
        persistTimer.current = null
        persistSession()
      }
      view.destroy()
      viewRef.current = null
    }
  }, [reindex, scheduleReindex, schedulePersist, persistSession, updateStats])

  /* ---------------- Tag class metadata (ClassDesc + Desc), loaded on demand ---------------- */
  useEffect(() => {
    let cancelled = false
    loadClassMeta()
      .then((meta) => {
        if (cancelled) return
        runtime.current.classMeta = meta
        reindex()
      })
      .catch(() => {
        // Fallback: attributes observed in the open files are still available.
      })
    return () => { cancelled = true }
  }, [reindex])

  /* ---------------- File switching ---------------- */
  useEffect(() => {
    const view = viewRef.current
    if (!view || !activeId) return
    runtime.current.activeId = activeId
    const text = runtime.current.texts.get(activeId) ?? ''
    if (view.state.doc.toString() !== text) {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: text },
        selection: { anchor: activeId.startsWith('scratch:') ? text.length : 0 },
      })
      requestAnimationFrame(() => reindex())
    }
    const jump = pendingJump.current
    if (jump && jump.fileId === activeId) {
      pendingJump.current = null
      const offset = Math.max(0, Math.min(jump.offset, text.length))
      view.dispatch({
        selection: { anchor: offset },
        effects: EditorView.scrollIntoView(offset, { y: 'center' }),
      })
      view.focus()
    }
  }, [activeId, reindex])

  const addFiles = useCallback(async (picked: File[]) => {
    const drafts: Array<{
      relativePath: string
      kind: EditorSource['kind']
      text: string
      stamp: number
    }> = []
    let convertedArxml = 0
    const errors: string[] = []
    for (const file of picked) {
      const rawPath = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name
      const rawText = await file.text()
      const isArxml = /\.arxml$/i.test(file.name) || /<AUTOSAR[\s>]/i.test(rawText.slice(0, 4096))
      if (isArxml) {
        try {
          const parsedXml = new XMLParser({
            ignoreAttributes: false,
            attributeNamePrefix: '@_',
            parseAttributeValue: false,
          }).parse(rawText)
          const yamlText = arxml2yaml(parsedXml)
          drafts.push({
            relativePath: rawPath.replace(/\.(?:arxml|xml)$/i, '') + '.yaml',
            kind: 'yaml',
            text: yamlText,
            stamp: file.lastModified,
          })
          convertedArxml += 1
        } catch (err: any) {
          errors.push(`${file.name}: ${err?.message || String(err)}`)
        }
        continue
      }
      drafts.push({
        relativePath: rawPath,
        kind: fileKind(file.name),
        text: rawText,
        stamp: file.lastModified,
      })
    }
    if (!drafts.length) {
      if (errors.length) setNotice(`ARXML import failed — ${errors.join('; ')}`)
      return
    }

    // Imported files always land under a project; create the first project
    // automatically when the workspace does not have one yet.
    let project = activeProject
    if (!project) {
      const top = new Set<string>([
        ...projects.map((p) => p.name),
        ...folders.filter((f) => !f.includes('/')),
        ...runtime.current.files
          .filter((f) => !f.path.includes('/'))
          .map((f) => baseOf(f.path)),
      ])
      let index = 1
      while (top.has(`Project${index}`)) index += 1
      project = {
        id: `project:${Date.now()}:${Math.random().toString(36).slice(2, 7)}`,
        name: `Project${index}`,
      }
      const created = project
      setProjects((prev) => [...prev, created])
      setActiveProjectId(created.id)
      setSelectedFolder(created.name)
    }
    const projectName = project.name
    const loaded: EditorFile[] = drafts.map((draft) => {
      const fullPath = isUnderPath(draft.relativePath, projectName)
        ? draft.relativePath
        : joinPath(projectName, draft.relativePath)
      return {
        id: `local:${fullPath}:${draft.stamp}`,
        name: baseOf(fullPath),
        path: fullPath,
        kind: draft.kind,
        text: draft.text,
      }
    })

    // Incremental import: keep previously imported/opened files, replace only
    // same path, append new ones; all files stay in the global index.
    const pending = new Map(loaded.map((file) => [file.path, file]))
    const consumed = new Set<string>()
    const next: EditorFile[] = []
    for (const existing of runtime.current.files) {
      const replacement = pending.get(existing.path)
      if (replacement) {
        next.push(replacement)
        consumed.add(existing.path)
        if (replacement.id !== existing.id) runtime.current.texts.delete(existing.id)
      } else {
        next.push(existing)
      }
    }
    let added = 0
    for (const [path, file] of pending) {
      if (consumed.has(path)) continue
      next.push(file)
      added += 1
    }
    runtime.current.files = next
    for (const file of loaded) runtime.current.texts.set(file.id, file.text)
    setFiles(next)
    expandFolders([projectName, ...loaded.map((file) => file.path)])
    const currentStillOpen = next.some((f) => f.id === runtime.current.activeId)
    if (!currentStillOpen) {
      const firstYaml = loaded.find((f) => f.kind === 'yaml') ?? loaded[0]
      runtime.current.activeId = firstYaml.id
      setActiveId(firstYaml.id)
    }
    const replaced = pending.size - added
    const parts = [`Imported ${loaded.length} file${loaded.length === 1 ? '' : 's'} (${added} added${replaced ? `, ${replaced} updated` : ''}) into ${projectName} · ${next.length} open`]
    if (convertedArxml) parts.push(`${convertedArxml} ARXML converted to YAML`)
    if (errors.length) parts.push(`${errors.length} failed: ${errors.join('; ')}`)
    setNotice(parts.join(' · '))
    requestAnimationFrame(() => reindex())
  }, [reindex, activeProject, projects, folders])

  const saveBlob = (blob: Blob, filename: string) => {
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = filename
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
    setTimeout(() => URL.revokeObjectURL(url), 2000)
  }

  const saveText = (text: string, filename: string, mime: string) => {
    saveBlob(new Blob([text], { type: mime }), filename)
  }

  const expandFolders = (paths: string[]) => {
    const remove = new Set<string>()
    for (const path of paths) {
      for (const prefix of commonAncestors(path)) remove.add(prefix)
    }
    setCollapsed((prev) => {
      let changed = false
      const next = new Set(prev)
      for (const prefix of remove) {
        if (next.delete(prefix)) changed = true
      }
      return changed ? next : prev
    })
  }

  const makeProject = (): Project => {
    const top = new Set<string>([
      ...projects.map((p) => p.name),
      ...folders.filter((f) => !f.includes('/')),
      ...runtime.current.files
        .filter((f) => !f.path.includes('/'))
        .map((f) => baseOf(f.path)),
    ])
    let index = 1
    while (top.has(`Project${index}`)) index += 1
    return {
      id: `project:${Date.now()}:${Math.random().toString(36).slice(2, 7)}`,
      name: `Project${index}`,
    }
  }

  /** Ensure there is a current project; auto-create the first one when needed. */
  const ensureProject = (): Project => {
    if (activeProject) return activeProject
    const project = makeProject()
    const nextProjects = [...projects, project]
    setProjects(nextProjects)
    setActiveProjectId(project.id)
    setSelectedFolder(project.name)
    expandFolders([project.name])
    return project
  }

  const targetParent = (project: Project): string => {
    if (selectedFolder && isUnderPath(selectedFolder, project.name)) return selectedFolder
    return project.name
  }

  const newProject = () => {
    const project = makeProject()
    setProjects([...projects, project])
    setActiveProjectId(project.id)
    setSelectedFolder(project.name)
    expandFolders([project.name])
    setRenamingPath(project.name)
    setRenameValue(project.name)
    setNotice(`Created project ${project.name}`)
  }

  const newFile = () => {
    const project = ensureProject()
    const parent = targetParent(project)
    const siblings = new Set<string>()
    for (const file of runtime.current.files) {
      if (dirOf(file.path) === parent) siblings.add(baseOf(file.path))
    }
    for (const folder of folders) {
      if (dirOf(folder) === parent) siblings.add(baseOf(folder))
    }
    let index = 1
    let name = `untitled-${index}.yaml`
    while (siblings.has(name)) {
      index += 1
      name = `untitled-${index}.yaml`
    }
    const path = joinPath(parent, name)
    const file: EditorFile = {
      id: `scratch:${Date.now()}:${Math.random().toString(36).slice(2, 7)}`,
      name,
      path,
      kind: 'yaml',
      text: NEW_FILE_TEXT,
    }
    const next = [...runtime.current.files, file]
    runtime.current.files = next
    runtime.current.texts.set(file.id, file.text)
    setFiles(next)
    runtime.current.activeId = file.id
    setActiveId(file.id)
    expandFolders([parent])
    setSelectedFolder(parent)
    setRenamingPath(path)
    setRenameValue(name)
    setNotice(`Created ${name} in ${parent}`)
    requestAnimationFrame(() => reindex())
  }

  const newFolder = () => {
    const project = ensureProject()
    const parent = targetParent(project)
    const siblings = new Set<string>()
    for (const folder of folders) {
      if (dirOf(folder) === parent) siblings.add(baseOf(folder))
    }
    for (const file of runtime.current.files) {
      if (dirOf(file.path) === parent) siblings.add(baseOf(file.path))
    }
    let index = 1
    let name = `NewFolder${index}`
    while (siblings.has(name)) {
      index += 1
      name = `NewFolder${index}`
    }
    const path = joinPath(parent, name)
    setFolders([...folders, path])
    expandFolders([parent, path])
    setSelectedFolder(path)
    setRenamingPath(path)
    setRenameValue(name)
    setNotice(`Created folder ${path}`)
  }

  const startRename = (path: string, name: string) => {
    setRenamingPath(path)
    setRenameValue(name)
  }

  const commitRename = () => {
    const oldPath = renamingPath
    if (!oldPath) return
    const value = renameValue.trim()
    setRenamingPath(null)
    setRenameValue('')
    if (!value || value === baseOf(oldPath)) return
    if (/[/\\]/.test(value) || value === '.' || value === '..') {
      setNotice('Name cannot contain / or \\ or be . / ..')
      return
    }
    const parent = dirOf(oldPath)
    const newPath = joinPath(parent, value)
    if (newPath === oldPath) return

    const occupied = new Set<string>([
      ...projects.map((p) => p.name),
      ...folders,
      ...runtime.current.files.map((f) => f.path),
    ])
    if (occupied.has(newPath)) {
      setNotice(`"${newPath}" already exists`)
      return
    }

    const file = runtime.current.files.find((f) => f.path === oldPath)
    if (file) {
      const next = runtime.current.files.map((f) =>
        f.path === oldPath ? { ...f, name: value, path: newPath } : f,
      )
      runtime.current.files = next
      setFiles(next)
      setNotice(`Renamed ${oldPath} to ${value}`)
      requestAnimationFrame(() => reindex())
      return
    }

    const project = projects.find((p) => p.name === oldPath)
    const isFolder = !!project || folders.includes(oldPath)
    if (!isFolder) return
    const nextProjects = project
      ? projects.map((p) => p.id === project.id ? { ...p, name: newPath } : p)
      : projects
    const nextFolders = folders.map((folder) =>
      isUnderPath(folder, oldPath) ? newPath + folder.slice(oldPath.length) : folder,
    )
    const nextFiles = runtime.current.files.map((f) =>
      isUnderPath(f.path, oldPath) ? { ...f, path: newPath + f.path.slice(oldPath.length) } : f,
    )
    setProjects(nextProjects)
    setFolders(nextFolders)
    runtime.current.files = nextFiles
    setFiles(nextFiles)
    setSelectedFolder((prev) =>
      prev && isUnderPath(prev, oldPath) ? newPath + prev.slice(oldPath.length) : prev,
    )
    setCollapsed((prev) => new Set([...prev].map((path) =>
      isUnderPath(path, oldPath) ? newPath + path.slice(oldPath.length) : path,
    )))
    setNotice(`Renamed ${oldPath} to ${newPath}`)
    requestAnimationFrame(() => reindex())
  }

  const exportProject = () => {
    if (!activeProject) {
      setNotice('No project selected — create or select a project first.')
      return
    }
    const project = activeProject
    const prefix = `${project.name}/`
    const entries: Array<{ path: string; data?: Uint8Array | string }> = [
      { path: `${project.name}/` },
    ]
    for (const folder of folders) {
      if (folder !== project.name && folder.startsWith(prefix)) {
        entries.push({ path: `${folder}/` })
      }
    }
    const projectFiles = runtime.current.files.filter((file) => file.path.startsWith(prefix))
    for (const file of projectFiles) {
      entries.push({
        path: file.path,
        data: runtime.current.texts.get(file.id) ?? file.text,
      })
    }
    const blob = createZip(entries)
    saveBlob(blob, `${project.name}.zip`)
    setNotice(`Exported ${project.name}.zip (${projectFiles.length} file${projectFiles.length === 1 ? '' : 's'})`)
  }

  const selectFile = (file: EditorFile) => {
    setActiveId(file.id)
    const owner = projects.find((p) => isUnderPath(file.path, p.name))
    if (owner) {
      setActiveProjectId(owner.id)
      setSelectedFolder(dirOf(file.path) || owner.name)
    }
  }

  const deleteFile = (target: EditorFile) => {
    const next = runtime.current.files.filter((file) => file.id !== target.id)
    runtime.current.files = next
    runtime.current.texts.delete(target.id)
    setFiles(next)
    if (renamingPath === target.path) {
      setRenamingPath(null)
      setRenameValue('')
    }
    if (runtime.current.activeId === target.id) {
      const fallback = next.find((file) => file.kind === 'yaml') ?? next[0]
      runtime.current.activeId = fallback?.id ?? ''
      setActiveId(fallback?.id ?? '')
      if (!fallback) {
        const view = viewRef.current
        if (view) {
          view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: '' } })
        }
      }
    }
    setNotice(`Deleted ${target.name}`)
    requestAnimationFrame(() => reindex())
  }

  const selectFolder = (path: string) => {
    const owner = projects.find((p) => isUnderPath(path, p.name))
    if (owner) setActiveProjectId(owner.id)
    setSelectedFolder(path)
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  const exportArxml = () => {
    const view = viewRef.current
    if (!view) return
    const text = view.state.doc.toString()
    if (!text.trim()) {
      setNotice('Nothing to export — the editor is empty.')
      return
    }
    try {
      const parsed = yaml2arxml(text)
      const xml = xmlBuilder.build(parsed)
      const base = (activeFile?.name ?? 'model').replace(/\.ya?ml$/i, '')
      saveText(xml, `${base}.arxml`, 'application/xml;charset=utf-8')
      setNotice(`Exported ${base}.arxml`)
    } catch (err: any) {
      setNotice(`ARXML export failed: ${err?.message || String(err)}`)
    }
  }

  const exportAllArxml = () => {
    const yamlFiles = runtime.current.files.filter((file) => file.kind === 'yaml')
    const texts = yamlFiles
      .map((file) => runtime.current.texts.get(file.id) ?? file.text)
      .filter((text) => text.trim())
    if (!texts.length) {
      setNotice('Nothing to export — no YAML content in open files.')
      return
    }
    try {
      const parsed = yamlFilesToArxml(texts)
      const xml = xmlBuilder.build(parsed)
      saveText(xml, 'AUTOSAR_Merged.arxml', 'application/xml;charset=utf-8')
      setNotice(`Exported AUTOSAR_Merged.arxml (${texts.length} YAML file${texts.length === 1 ? '' : 's'})`)
    } catch (err: any) {
      setNotice(`ARXML export failed: ${err?.message || String(err)}`)
    }
  }

  /* ---------------- Imperative API for the host workbench ---------------- */
  const applyInputFiles = useCallback((inputs: EditorInputFile[], replace: boolean) => {
    userEditedRef.current = false
    const loaded: EditorFile[] = inputs.map((input, index) => ({
      id: `host:${input.path}:${Date.now()}:${index}`,
      name: input.name,
      path: input.path,
      kind: fileKind(input.name),
      text: input.text,
    }))
    const pending = new Map(loaded.map((file) => [file.path, file]))
    let next: EditorFile[]
    if (replace) {
      next = loaded
      runtime.current.texts.clear()
    } else {
      const consumed = new Set<string>()
      next = []
      for (const existing of runtime.current.files) {
        const found = pending.get(existing.path)
        if (found) {
          next.push(found)
          consumed.add(existing.path)
        } else {
          next.push(existing)
        }
      }
      for (const [path, file] of pending) {
        if (!consumed.has(path)) next.push(file)
      }
    }
    runtime.current.files = next
    for (const file of loaded) runtime.current.texts.set(file.id, file.text)
    setFiles(next)
    const stillOpen = next.some((f) => f.id === runtime.current.activeId)
    if (!stillOpen || replace) {
      const first = loaded.find((f) => f.kind === 'yaml') ?? loaded[0]
      if (first) {
        runtime.current.activeId = first.id
        setActiveId(first.id)
      } else {
        // Nothing left: blank the editor so a cleared project shows no stale text.
        runtime.current.activeId = ''
        setActiveId('')
        viewRef.current?.dispatch({
          changes: { from: 0, to: viewRef.current.state.doc.length, insert: '' },
        })
      }
    }
    expandFolders(next.map((f) => f.path))
    requestAnimationFrame(() => reindex())
  }, [reindex])

  /** Replace an open document's text (and the live view when it is active). */
  const updateFileText = useCallback((path: string, text: string): boolean => {
    const file = runtime.current.files.find((f) => f.path === path)
    if (!file) return false
    runtime.current.texts.set(file.id, text)
    const next = runtime.current.files.map((f) =>
      f.id === file.id ? { ...f, text } : f,
    )
    runtime.current.files = next
    setFiles(next)
    userEditedRef.current = false
    if (file.id === runtime.current.activeId && viewRef.current) {
      const view = viewRef.current
      programmaticEditRef.current = true
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } })
      programmaticEditRef.current = false
    }
    requestAnimationFrame(() => reindex())
    return true
  }, [reindex])

  /** Rename an open YAML document without touching folder/project structure. */
  const renameOpenFile = useCallback((path: string, newName: string): boolean => {
    const file = runtime.current.files.find((f) => f.path === path)
    if (!file) return false
    const value = newName.trim()
    if (!value || /[/\\]/.test(value) || value === '.' || value === '..') return false
    const parent = dirOf(path)
    const newPath = joinPath(parent, value)
    if (newPath === path) return true
    const occupied = new Set<string>([
      ...projects.map((p) => p.name),
      ...folders,
      ...runtime.current.files.map((f) => f.path),
    ])
    if (occupied.has(newPath)) return false
    const next = runtime.current.files.map((f) =>
      f.path === path ? { ...f, name: value, path: newPath } : f,
    )
    runtime.current.files = next
    setFiles(next)
    if (file.id === runtime.current.activeId) setActiveId(file.id)
    requestAnimationFrame(() => reindex())
    return true
  }, [folders, projects, reindex])

  useImperativeHandle(ref, () => ({
    getAllFiles: () => runtime.current.files.map((file) => ({
      name: file.name,
      path: file.path,
      kind: file.kind,
      text: runtime.current.texts.get(file.id) ?? file.text,
    })),
    loadFiles: (inputs) => applyInputFiles(inputs, true),
    mergeFiles: (inputs) => applyInputFiles(inputs, false),
    locate: (target) => {
      const entries = runtime.current.index.entries
      const name = target.shortName.toLowerCase()
      const match = entries.find((e) => e.label.toLowerCase() === name
        && (!target.tag || e.tag === target.tag))
        ?? entries.find((e) => e.label.toLowerCase() === name)
      if (!match) return false
      jumpToEntryRef.current?.(match)
      return true
    },
    getActiveFilePath: () =>
      runtime.current.files.find((f) => f.id === runtime.current.activeId)?.path ?? null,
    setActiveFile: (path) => {
      const file = runtime.current.files.find((f) => f.path === path)
      if (!file) return false
      runtime.current.activeId = file.id
      setActiveId(file.id)
      const owner = projects.find((p) => isUnderPath(file.path, p.name))
      if (owner) {
        setActiveProjectId(owner.id)
        setSelectedFolder(dirOf(file.path) || owner.name)
      }
      return true
    },
    updateFileText,
    renameFile: renameOpenFile,
    exportSingleArxml: exportArxml,
    exportAllArxml,
    refresh: () => viewRef.current?.requestMeasure(),
    definitionCount: () => runtime.current.index.entries.length,
    definitionNames: () => runtime.current.index.entries.map((e) => e.label),
  }), [applyInputFiles, exportAllArxml, exportArxml, renameOpenFile, updateFileText])

  const renameInput = (
    <input
      value={renameValue}
      autoFocus
      onChange={(e) => setRenameValue(e.target.value)}
      onFocus={(e) => e.currentTarget.select()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onBlur={(e) => {
        if (e.currentTarget.dataset.cancel === '1') {
          setRenamingPath(null)
          setRenameValue('')
          return
        }
        commitRename()
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          e.currentTarget.blur()
        } else if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          e.currentTarget.dataset.cancel = '1'
          e.currentTarget.blur()
        }
      }}
      className="h-5 min-w-0 flex-1 rounded border border-input bg-background px-1 text-[11px] font-mono text-foreground outline-none focus:border-primary"
    />
  )

  const renderNode = (node: TreeNode, depth: number): React.ReactNode => {
    const nodes = [...node.children.values()].sort((a, b) => {
      const aFolder = a.file ? 1 : 0
      const bFolder = b.file ? 1 : 0
      return aFolder - bFolder || a.name.localeCompare(b.name)
    })
    return nodes.map((child) => {
      const isRenaming = renamingPath === child.path
      if (child.file) {
        const isActive = child.file.id === activeId
        return (
          <div
            key={child.path}
            className={cn(
              'group flex w-full items-center gap-1 rounded px-1 py-1 text-[11.5px] transition-colors',
              isActive ? 'bg-primary/10 text-primary' : 'text-foreground/80 hover:bg-muted',
            )}
            style={{ paddingLeft: 8 + depth * 12 }}
          >
            {child.file.kind === 'json'
              ? <FileJson2 className="h-3.5 w-3.5 shrink-0" />
              : <FileText className="h-3.5 w-3.5 shrink-0" />}
            {isRenaming ? renameInput : (
              <>
                <button
                  type="button"
                  onClick={() => selectFile(child.file!)}
                  className="min-w-0 flex-1 truncate text-left"
                  title={child.file.path}
                >
                  {child.name}
                </button>
                <button
                  type="button"
                  title="Rename"
                  onClick={(e) => {
                    e.stopPropagation()
                    startRename(child.path, child.name)
                  }}
                  className="shrink-0 rounded p-0.5 text-muted-foreground opacity-0 transition-opacity hover:bg-muted-foreground/10 hover:text-foreground group-hover:opacity-100"
                >
                  <Pencil className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  title="Delete"
                  onClick={(e) => {
                    e.stopPropagation()
                    deleteFile(child.file!)
                  }}
                  className="shrink-0 rounded p-0.5 text-muted-foreground opacity-0 transition-opacity hover:bg-red-50 hover:text-red-600 group-hover:opacity-100"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </>
            )}
          </div>
        )
      }
      const isCollapsed = collapsed.has(child.path)
      const isSelected = selectedFolder === child.path
      return (
        <div key={child.path}>
          <div
            role="button"
            tabIndex={0}
            onClick={() => selectFolder(child.path)}
            onKeyDown={(e) => {
              if (e.target !== e.currentTarget) return
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                selectFolder(child.path)
              }
            }}
            className={cn(
              'group flex w-full cursor-pointer items-center gap-1 rounded px-1 py-1 text-left text-[11.5px] transition-colors',
              isSelected ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-muted',
            )}
            style={{ paddingLeft: 4 + depth * 12 }}
          >
            {isCollapsed
              ? <ChevronRight className="h-3 w-3 shrink-0" />
              : <ChevronDown className="h-3 w-3 shrink-0" />}
            {isCollapsed ? <Folder className="h-3.5 w-3.5 shrink-0" /> : <FolderOpen className="h-3.5 w-3.5 shrink-0" />}
            {isRenaming ? renameInput : (
              <>
                <span
                  className="min-w-0 flex-1 truncate"
                  onDoubleClick={(e) => {
                    e.stopPropagation()
                    startRename(child.path, child.name)
                  }}
                >
                  {child.name}
                </span>
                {child.isProject && (
                  <span className="shrink-0 rounded bg-primary/10 px-1 text-[8.5px] font-mono uppercase tracking-wide text-primary/70">
                    project
                  </span>
                )}
                <button
                  type="button"
                  title="Rename"
                  onClick={(e) => {
                    e.stopPropagation()
                    startRename(child.path, child.name)
                  }}
                  className="shrink-0 rounded p-0.5 opacity-0 transition-opacity hover:bg-muted-foreground/10 hover:text-foreground group-hover:opacity-100"
                >
                  <Pencil className="h-3 w-3" />
                </button>
              </>
            )}
          </div>
          {!isCollapsed && renderNode(child, depth + 1)}
        </div>
      )
    })
  }

  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-background">
      <style>{`
        .cm-content .cm-line .cm-ecuc-tag,
        .cm-content .cm-line .cm-ecuc-tag *,
        .cm-content .cm-line .cm-ecuc-anchor,
        .cm-content .cm-line .cm-ecuc-anchor * { color:#15803d !important; font-weight:600; }
        .cm-content .cm-line .cm-ecuc-shortname,
        .cm-content .cm-line .cm-ecuc-shortname * { color:#ca8a04 !important; font-weight:700; }
        .cm-ecuc-ref-ok { text-decoration:underline dotted #2563eb; text-underline-offset:3px; cursor:pointer; }
        .cm-ecuc-ref-missing { text-decoration:underline wavy #dc2626; text-underline-offset:3px; }
        .cm-ecuc-tooltip { max-width:430px; padding:6px; font-family:ui-monospace,Menlo,Consolas,monospace; font-size:11px; }
        .cm-ecuc-tooltip-head { padding:2px 6px 5px; font-weight:600; color:#1e293b; }
        .cm-ecuc-tooltip-hint { padding:0 6px 5px; color:#64748b; }
        .cm-ecuc-tooltip button { display:block; width:100%; overflow:hidden; padding:3px 6px; border-radius:4px; text-align:left; white-space:nowrap; text-overflow:ellipsis; color:#1d4ed8; }
        .cm-ecuc-tooltip button:hover { background:#eef2ff; }
        .cm-ecuc-doc { max-width:520px; }
        .cm-ecuc-doc-desc { padding:0 6px 6px; color:#475569; line-height:1.5; white-space:normal; max-height:140px; overflow:auto; }
        .cm-ecuc-doc-attrs { max-height:220px; overflow:auto; border-top:1px solid #e2e8f0; padding-top:4px; }
        .cm-ecuc-doc-attr { display:flex; gap:8px; padding:2px 6px; }
        .cm-ecuc-doc-key { min-width:140px; color:#ca8a04; font-weight:600; }
        .cm-ecuc-doc-text { color:#475569; white-space:normal; }
        .cm-ecuc-doc-content-wrap { border-top:1px solid #e2e8f0; padding-top:4px; }
        .cm-ecuc-doc-content { max-height:260px; overflow:auto; margin:0; padding:4px 6px; border-radius:4px; background:#f8fafc; color:#334155; line-height:1.5; white-space:pre; font-family:ui-monospace,Menlo,Consolas,monospace; font-size:10.5px; }
        .cm-editor .cm-panels { background:#f8fafc; color:#334155; }
        .cm-editor .cm-panel.yaml-search {
          display:flex; flex-direction:column; gap:6px;
          margin:0; padding:8px 10px;
          background:linear-gradient(180deg,#f8fafc 0%,#f1f5f9 100%);
          border-bottom:1px solid #e2e8f0;
          font-family:ui-monospace,Menlo,Consolas,monospace;
        }
        .yaml-search-row { display:flex; flex-wrap:wrap; align-items:center; gap:6px; }
        .yaml-search-input {
          height:30px; min-width:90px; padding:0 9px;
          border:1px solid #cbd5e1; border-radius:6px; background:#ffffff; color:#0f172a;
          font-family:inherit; font-size:12px; outline:none;
          box-shadow:0 1px 2px rgba(15,23,42,.04);
          transition:border-color .15s, box-shadow .15s;
        }
        .yaml-search-input::placeholder { color:#94a3b8; }
        .yaml-search-input:focus { border-color:#2563eb; box-shadow:0 0 0 3px rgba(37,99,235,.12); }
        .yaml-search-input[name=search] { flex:1 1 170px; }
        .yaml-search-input[name=replace] { flex:1 1 120px; }
        .yaml-search-btn {
          height:28px; padding:0 10px;
          border:1px solid #cbd5e1; border-radius:6px;
          background:#ffffff; color:#334155;
          font-family:inherit; font-size:11px; font-weight:500; cursor:pointer;
          white-space:nowrap;
          transition:border-color .15s, background-color .15s, color .15s;
        }
        .yaml-search-btn:hover { border-color:#93c5fd; background:#eff6ff; color:#1d4ed8; }
        .yaml-search-btn:active { transform:translateY(1px); }
        .yaml-search-btn[name=replace],
        .yaml-search-btn[name=replaceAll] { border-color:#bfdbfe; color:#1d4ed8; }
        .yaml-search-toggle {
          display:inline-flex; align-items:center; gap:4px;
          height:28px; padding:0 7px;
          border:1px solid #e2e8f0; border-radius:6px; background:#ffffff;
          color:#475569; font-size:10.5px; cursor:pointer; user-select:none; white-space:nowrap;
          transition:border-color .15s, color .15s;
        }
        .yaml-search-toggle:hover { border-color:#93c5fd; color:#1d4ed8; }
        .yaml-search-toggle input[type=checkbox] { margin:0; accent-color:#2563eb; }
        .yaml-search-close {
          width:28px; height:28px; margin-left:auto; padding:0;
          border:1px solid transparent; border-radius:6px; background:transparent;
          color:#64748b; font-size:17px; line-height:1; cursor:pointer;
        }
        .yaml-search-close:hover { background:#fee2e2; border-color:#fecaca; color:#dc2626; }
        .cm-editor .cm-searchMatch { background:#fde68a; border-radius:2px; }
        .cm-editor .cm-searchMatch.cm-searchMatch-selected { background:#fb923c; color:#fff; }
      `}</style>

      <div className="relative flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-200/80 bg-[linear-gradient(180deg,#ffffff_0%,#f5f8fc_100%)] px-3 py-2 sm:px-4">
        <div className="flex min-w-0 items-center gap-2.5 text-[12px]">
          {!embedded && <SwcEditorLogo className="h-7 w-7 drop-shadow-[0_6px_10px_rgba(37,99,235,0.22)]" />}
          {!embedded && (
            <span className="text-[13.5px] font-semibold tracking-tight text-slate-900">SWC Editor</span>
          )}
          {!embedded && <span className="mx-0.5 h-5 w-px bg-slate-200" />}
          <span className="inline-flex max-w-[240px] items-center truncate rounded-md bg-white px-2 py-1 font-mono text-[11px] font-medium text-slate-700 shadow-[0_1px_2px_rgba(15,23,42,0.04)] ring-1 ring-inset ring-slate-200/80">
            {activeFile?.name ?? 'No file open'}
          </span>
          {activeFile && (
            <span className="hidden truncate font-mono text-[10.5px] text-slate-400 sm:inline">{activeFile.path}</span>
          )}
        </div>
        {!embedded && (
        <div className="flex items-center gap-1.5">
          <Button
            size="sm"
            variant="outline"
            className={cn(
              'h-8 gap-1.5 rounded-lg border-slate-200 bg-white text-[11.5px] font-medium text-slate-600 shadow-[0_1px_2px_rgba(15,23,42,0.04)] hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900',
              pathPanelOpen && 'border-sky-300 bg-sky-50 text-sky-700 hover:border-sky-300 hover:bg-sky-50 hover:text-sky-800',
            )}
            onClick={() => setPathPanelOpen(!pathPanelOpen)}
          >
            <Table2 className="h-3.5 w-3.5" /> Path
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="h-8 gap-1.5 rounded-lg border-slate-200 bg-white text-[11.5px] font-medium text-slate-600 shadow-[0_1px_2px_rgba(15,23,42,0.04)] hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900"
            onClick={newFile}
          >
            <FilePlus2 className="h-3.5 w-3.5" /> New
          </Button>
          <label className="cursor-pointer">
            <input
              type="file"
              multiple
              className="hidden"
              accept=".yaml,.yml,.json,.arxml,.xml,.txt"
              onChange={(e) => { void addFiles(Array.from(e.target.files ?? [])); e.target.value = '' }}
            />
            <span className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 text-[11.5px] font-medium text-slate-600 shadow-[0_1px_2px_rgba(15,23,42,0.04)] transition-colors hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900">
              <Upload className="h-3.5 w-3.5" /> Import
            </span>
          </label>
          <span className="mx-0.5 h-5 w-px bg-slate-200" />
          <Button
            size="sm"
            variant="outline"
            className="h-8 gap-1.5 rounded-lg border-slate-200 bg-white text-[11.5px] font-medium text-slate-600 shadow-[0_1px_2px_rgba(15,23,42,0.04)] hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900"
            onClick={exportArxml}
          >
            <Download className="h-3.5 w-3.5" /> Export Single ARXML
          </Button>
          <Button
            size="sm"
            className="h-8 gap-1.5 rounded-lg bg-[linear-gradient(180deg,#2f7df6_0%,#1d4ed8_100%)] text-[11.5px] font-medium text-white shadow-[0_8px_18px_-10px_rgba(37,99,235,0.9)] ring-1 ring-inset ring-white/20 hover:brightness-110"
            onClick={exportAllArxml}
          >
            <Download className="h-3.5 w-3.5" /> All Export One ARXML
          </Button>
        </div>
        )}
      </div>

      <div className="flex min-h-0 flex-1">
        <aside
          className={cn(
            'relative flex min-h-0 shrink-0 flex-col border-r bg-muted/10 max-md:hidden',
            embedded && 'hidden',
          )}
          style={{ width: treeWidth }}
        >
          <div className="flex shrink-0 items-center justify-between border-b border-slate-200/70 px-3 py-2">
            <span className="font-mono text-[10px] font-medium uppercase tracking-[0.14em] text-slate-500">
              Files
            </span>
            <span className="rounded-full bg-slate-100 px-1.5 py-0.5 font-mono text-[9.5px] font-medium text-slate-500 ring-1 ring-inset ring-slate-200/70">
              {files.length}
            </span>
          </div>
          <div className="min-h-0 flex-1 overflow-auto p-1.5">
            {renderNode(tree, 0)}
          </div>
          <div className="shrink-0 border-t border-slate-200/70 px-3 py-2 text-[10.5px] leading-relaxed text-slate-400">
            {stats.objects} addressable objects indexed from all open files.
          </div>
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Drag to resize file tree"
            title="Drag to resize file tree"
            onPointerDown={(e) => {
              e.preventDefault()
              const startX = e.clientX
              const startWidth = treeWidth
              const maxWidth = Math.max(220, Math.min(640, window.innerWidth - 320))
              const onMove = (event: PointerEvent) => {
                setTreeWidth(Math.max(160, Math.min(maxWidth, startWidth + event.clientX - startX)))
              }
              const onUp = (event: PointerEvent) => {
                window.removeEventListener('pointermove', onMove)
                window.removeEventListener('pointerup', onUp)
                const width = Math.max(160, Math.min(maxWidth, startWidth + event.clientX - startX))
                writeLocalJson(STORAGE_KEYS.swcTreeWidth, width)
              }
              window.addEventListener('pointermove', onMove)
              window.addEventListener('pointerup', onUp)
            }}
            className="absolute -right-1 top-0 z-30 h-full w-2 cursor-col-resize hover:bg-primary/30"
          />
        </aside>

        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="relative min-h-0 flex-1">
            <div ref={hostRef} className="h-full w-full overflow-hidden" />
            {notice && (
              <div className="pointer-events-none absolute bottom-2 left-3 z-20 max-w-[calc(100%-24px)] truncate rounded-full border border-sky-200/80 bg-white/95 px-3 py-1 text-[11px] text-slate-600 shadow-[0_8px_20px_-12px_rgba(15,23,42,0.35)] backdrop-blur">
                {notice}
              </div>
            )}
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-slate-200/80 bg-[linear-gradient(180deg,#f8fafc_0%,#f1f5f9_100%)] px-3 py-1.5 font-mono text-[10.5px] text-slate-500">
            <span className="mr-1 inline-flex h-6 items-center gap-1.5 rounded-md bg-white px-2 text-slate-600 ring-1 ring-inset ring-slate-200/80">
              Ln {cursor.line}, Col {cursor.col}
            </span>
            <span
              className={cn(
                'inline-flex h-6 items-center gap-1.5 rounded-full px-2 ring-1 ring-inset',
                stats.resolved > 0
                  ? 'bg-emerald-50 text-emerald-700 ring-emerald-200/70'
                  : 'bg-white text-slate-500 ring-slate-200/80',
              )}
            >
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
              {stats.resolved} resolved
            </span>
            <span
              className={cn(
                'inline-flex h-6 items-center gap-1.5 rounded-full px-2 ring-1 ring-inset',
                stats.missing > 0
                  ? 'bg-rose-50 text-rose-700 ring-rose-200/70'
                  : 'bg-white text-slate-500 ring-slate-200/80',
              )}
            >
              <span className="h-1.5 w-1.5 rounded-full bg-rose-500" />
              {stats.missing} unresolved
            </span>
            <span className="inline-flex h-6 items-center gap-1.5 rounded-full bg-white px-2 text-slate-500 ring-1 ring-inset ring-slate-200/80">
              <span className="h-1.5 w-1.5 rounded-full bg-slate-400" />
              {stats.external} external
            </span>
            <span className="ml-auto hidden items-center gap-1.5 text-slate-400 sm:inline-flex">
              {stats.objects} objects
            </span>
          </div>
        </div>

        {pathPanelOpen && (
          <div
            className="relative flex min-h-0 shrink-0 flex-col border-l bg-background"
            style={{ width: pathPanelWidth, maxWidth: `calc(100vw - ${treeWidth + 260}px)` }}
          >
            <div
              role="separator"
              aria-orientation="vertical"
              title="Drag to resize Path panel"
              onPointerDown={(e) => {
                e.preventDefault()
                const startX = e.clientX
                const startWidth = pathPanelWidth
                const maxWidth = Math.max(360, Math.min(1400, window.innerWidth - treeWidth - 260))
                const onMove = (event: PointerEvent) => {
                  setPathPanelWidth(Math.max(320, Math.min(maxWidth, startWidth + startX - event.clientX)))
                }
                const onUp = () => {
                  window.removeEventListener('pointermove', onMove)
                  window.removeEventListener('pointerup', onUp)
                }
                window.addEventListener('pointermove', onMove)
                window.addEventListener('pointerup', onUp)
              }}
              className="absolute -left-1 top-0 z-30 h-full w-2 cursor-col-resize hover:bg-primary/30"
            />
            <div className="flex shrink-0 items-center justify-between border-b border-slate-200/80 bg-white px-3 py-2">
              <span className="text-[12px] font-semibold tracking-tight text-slate-800">Path Objects</span>
              <button
                type="button"
                onClick={() => setPathPanelOpen(false)}
                aria-label="Close Path panel"
                className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="min-h-0 flex-1">
              <PathGrid
                entries={pathScope.entries}
                scope={pathScope.scope}
                onSelect={(entry) => {
                  jumpToEntryRef.current?.(entry)
                }}
              />
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
)

YamlEditorTool.displayName = 'YamlEditorTool'
