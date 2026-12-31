import type { StateStorage } from 'zustand/middleware'

export const STORAGE_KEYS = {
  swcSession: 'fastsar.swc-editor.session.v1',
  swcTreeWidth: 'fastsar.swc-editor.tree-width.v1',
  configUi: 'fastsar.config-ui.workspace.v1',
} as const

export const STORAGE_ERROR_EVENT = 'fastsar:storage-error'

function notifyStorageError(key: string) {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent(STORAGE_ERROR_EVENT, { detail: { key } }))
}

/** Read and parse a localStorage entry, returning null when missing or invalid. */
export function readLocalJson<T>(key: string): T | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : null
  } catch {
    return null
  }
}

/** Persist a JSON value to localStorage. Returns false on quota / access errors. */
export function writeLocalJson(key: string, value: unknown): boolean {
  if (typeof window === 'undefined') return false
  try {
    window.localStorage.setItem(key, JSON.stringify(value))
    return true
  } catch {
    notifyStorageError(key)
    return false
  }
}

/**
 * localStorage-backed zustand StateStorage that batches writes. Editor
 * keystrokes can generate many store updates, so writes are coalesced over
 * `delay` ms and flushed when the tab is hidden or closed.
 */
export function createDebouncedLocalStorage(delay = 300): StateStorage {
  let timer: ReturnType<typeof setTimeout> | null = null
  let pending: { name: string; value: string } | null = null
  let listenersBound = false

  const flush = () => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    if (!pending) return
    const { name, value } = pending
    pending = null
    try {
      window.localStorage.setItem(name, value)
    } catch {
      notifyStorageError(name)
    }
  }

  const bindFlush = () => {
    if (listenersBound || typeof window === 'undefined') return
    listenersBound = true
    window.addEventListener('pagehide', flush)
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flush()
    })
  }

  return {
    getItem: (name) => {
      if (typeof window === 'undefined') return null
      if (pending && pending.name === name) return pending.value
      try {
        return window.localStorage.getItem(name)
      } catch {
        return null
      }
    },
    setItem: (name, value) => {
      if (typeof window === 'undefined') return
      pending = { name, value }
      bindFlush()
      if (timer) clearTimeout(timer)
      timer = setTimeout(flush, delay)
    },
    removeItem: (name) => {
      if (typeof window === 'undefined') return
      if (pending && pending.name === name) pending = null
      try {
        window.localStorage.removeItem(name)
      } catch {
        /* ignore */
      }
    },
  }
}
