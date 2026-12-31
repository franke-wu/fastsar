import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { STORAGE_KEYS, createDebouncedLocalStorage } from './browser-storage'

/**
 * One AUTOSAR / ConfigUI component together with its configuration. Every
 * field is cached in the browser's localStorage; nothing is stored server-side.
 */
export interface ComponentNode {
  id: string
  name: string
  /** Config UI JSON schema loaded from the local AUTOSAR library or imported. */
  configUI?: Record<string, any>
  /** Values entered for `configUI`. */
  configUIData?: Record<string, any>
  /** Original ECUC value YAML kept as the template for value export. */
  configUIValueYaml?: string
  /** ConfigSet name of the imported ECUC value YAML. */
  configUIValueConfigSetName?: string
  isAutosar?: boolean
}

// Recursively drop empty `enum: []` nodes so generated forms fall back to the
// base type instead of failing validation on an empty option list.
const sanitizeSchema = <T,>(node: T): T => {
  if (!node || typeof node !== 'object') return node
  if (Array.isArray(node)) return node.map((v) => sanitizeSchema(v)) as unknown as T
  const out: Record<string, any> = {}
  for (const [k, v] of Object.entries(node as Record<string, any>)) {
    if (k === 'enum' && Array.isArray(v) && v.length === 0) continue
    out[k] = sanitizeSchema(v)
  }
  return out as T
}

/** Components + selection remembered for an AUTOSAR version that is not active. */
interface AutosarVersionSnapshot {
  components: ComponentNode[]
  selectedComponentId: string | null
}

interface EditorState {
  components: ComponentNode[]
  selectedComponentId: string | null
  /** AUTOSAR version currently shown in Config UI (persisted across reloads). */
  autosarVersion: string
  /**
   * Configured components of other AUTOSAR versions, so switching versions
   * (or switching tools) never discards entered configuration values.
   */
  autosarWorkspaces: Record<string, AutosarVersionSnapshot>

  selectComponent: (id: string) => void
  deleteComponent: (id: string) => void
  /**
   * Switch the active AUTOSAR version: archive the current version's
   * components, restore the target version's saved components (or create its
   * module list when unseen). Non-AUTOSAR imported components are kept.
   */
  switchAutosarVersion: (version: string, names: string[]) => void
  /** Attach a fetched configuration schema and its defaults to a component atomically. */
  loadComponentConfig: (id: string, configUI: Record<string, any>, configUIData: Record<string, any>) => void
  clearProject: () => void

  updateComponentConfigUI: (id: string, configUI: Record<string, any>) => void
  updateComponentConfigUIData: (id: string, configUIData: Record<string, any>) => void
  /** Attach the ECUC value YAML template used by ConfigUI YAML export. */
  updateComponentValueYaml: (id: string, text: string, configSetName: string) => void
}

export const useEditorStore = create<EditorState>()(
  persist(
    (set) => ({
      // Start empty — components/configs are loaded on demand via AUTOSAR or Import.
      components: [],
      selectedComponentId: null,
      autosarVersion: '',
      autosarWorkspaces: {},

      selectComponent: (id) => set({ selectedComponentId: id }),

      deleteComponent: (id) => set((s) => {
        const components = s.components.filter((c) => c.id !== id)
        return {
          components,
          selectedComponentId: s.selectedComponentId === id
            ? (components[0]?.id ?? null)
            : s.selectedComponentId,
        }
      }),

      switchAutosarVersion: (version, names) => set((s) => {
        const makeComponent = (name: string): ComponentNode => ({
          id: `${version}::${name}`,
          name,
          isAutosar: true,
        })
        const previous = s.autosarVersion
        const workspaces: Record<string, AutosarVersionSnapshot> = { ...s.autosarWorkspaces }
        const nonAutosar = s.components.filter((c) => !c.isAutosar)
        const currentAutosar = s.components.filter((c) => c.isAutosar)
        // Remember the outgoing version (unless re-selecting the same one).
        if (previous && previous !== version) {
          workspaces[previous] = {
            components: currentAutosar,
            selectedComponentId: s.selectedComponentId,
          }
        }
        const saved = previous === version
          ? { components: currentAutosar, selectedComponentId: s.selectedComponentId }
          : workspaces[version]
        delete workspaces[version]

        let moduleComponents: ComponentNode[]
        if (saved) {
          // Keep configured instances; add newly available modules; drop nothing
          // so previously configured modules stay reachable.
          const byName = new Map(saved.components.map((c) => [c.name, c]))
          moduleComponents = []
          for (const name of names) {
            const existing = byName.get(name)
            moduleComponents.push(existing ?? makeComponent(name))
            byName.delete(name)
          }
          for (const leftover of byName.values()) moduleComponents.push(leftover)
        } else {
          moduleComponents = names.map(makeComponent)
        }

        const components = [...nonAutosar, ...moduleComponents]
        const savedSelection = saved?.selectedComponentId ?? null
        const selectedComponentId = savedSelection && components.some((c) => c.id === savedSelection)
          ? savedSelection
          : (moduleComponents[0]?.id ?? nonAutosar[0]?.id ?? null)
        return {
          autosarVersion: version,
          autosarWorkspaces: workspaces,
          components,
          selectedComponentId,
        }
      }),

      loadComponentConfig: (id, configUI, configUIData) => set((s) => ({
        components: s.components.map((c) => (c.id === id ? { ...c, configUI: sanitizeSchema(configUI), configUIData } : c)),
      })),

      clearProject: () => set({
        components: [], selectedComponentId: null,
        autosarVersion: '', autosarWorkspaces: {},
      }),

      updateComponentConfigUI: (id, configUI) => set((s) => ({
        components: s.components.map((c) => (c.id === id ? { ...c, configUI: sanitizeSchema(configUI) } : c)),
      })),
      updateComponentConfigUIData: (id, configUIData) => set((s) => ({
        components: s.components.map((c) => (c.id === id ? { ...c, configUIData } : c)),
      })),
      updateComponentValueYaml: (id, text, configSetName) => set((s) => ({
        components: s.components.map((c) => (c.id === id
          ? { ...c, configUIValueYaml: text, configUIValueConfigSetName: configSetName }
          : c)),
      })),
    }),
    {
      name: STORAGE_KEYS.configUi,
      version: 1,
      // Hydration is triggered by the Config UI workbench after mount so the
      // server-rendered shell and the restored client state never disagree.
      skipHydration: true,
      storage: createJSONStorage(() => createDebouncedLocalStorage(300)),
      partialize: (state) => ({
        components: state.components,
        selectedComponentId: state.selectedComponentId,
        autosarVersion: state.autosarVersion,
        autosarWorkspaces: state.autosarWorkspaces,
      }),
    },
  ),
)
