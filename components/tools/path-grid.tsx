'use client'

import { useMemo, useState } from 'react'
import {
  DataEditor, GridCellKind,
  type GridCell, type GridColumn, type Item, type Theme,
} from '@glideapps/glide-data-grid'
import '@glideapps/glide-data-grid/dist/index.css'
import { classColor, type IndexEntry } from '@/lib/yaml-editor-index'

const columns: GridColumn[] = [
  { title: 'ShortName', id: 'shortName', width: 200 },
  { title: 'Class', id: 'class', width: 200 },
  { title: 'Path', id: 'path', width: 360, grow: 1 },
]

const gridTheme: Partial<Theme> = {
  bgCell: '#ffffff',
  bgCellMedium: '#f8fafc',
  bgHeader: '#f1f5f9',
  bgHeaderHasFocus: '#e2e8f0',
  bgHeaderHovered: '#e2e8f0',
  textHeader: '#475569',
  textHeaderSelected: '#0f172a',
  textDark: '#0f172a',
  borderColor: '#e2e8f0',
  horizontalBorderColor: '#f1f5f9',
  accentColor: '#2563eb',
  accentLight: '#eff6ff',
  fontFamily: 'IBM Plex Mono, Menlo, Consolas, monospace',
  baseFontStyle: '12px',
  headerFontStyle: '600 11px',
  cellHorizontalPadding: 10,
}

export interface PathGridProps {
  entries: IndexEntry[]
  scope?: string
  /** Invoked on click to jump to the object definition. */
  onSelect: (entry: IndexEntry) => void
}

export default function PathGrid({
  entries, scope, onSelect,
}: PathGridProps) {
  const [query, setQuery] = useState('')
  const [underscoreOnly, setUnderscoreOnly] = useState(false)
  const [gridColumns, setGridColumns] = useState<GridColumn[]>(columns)

  // Only `!Tag` definitions from YAML files are addressable by ShortName path.
  const yamlEntries = useMemo(() => entries.filter((entry) => entry.source === 'yaml'), [entries])

  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return yamlEntries.filter((entry) => {
      if (underscoreOnly && !entry.path.includes('_')) return false
      if (!needle) return true
      return entry.label.toLowerCase().includes(needle)
        || entry.tag.toLowerCase().includes(needle)
        || entry.path.toLowerCase().includes(needle)
    })
  }, [yamlEntries, query, underscoreOnly])

  const getCellContent = (cell: Item): GridCell => {
    const [col, row] = cell
    const entry = rows[row]
    const value = !entry
      ? ''
      : col === 0 ? entry.label : col === 1 ? entry.tag : entry.path
    return {
      kind: GridCellKind.Text,
      data: value,
      displayData: value,
      allowOverlay: false,
      themeOverride: entry ? { textDark: classColor(entry.tag) } : undefined,
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b px-3 py-2">
        <div className="font-mono text-[11px] text-muted-foreground">
          Path · {rows.length} / {yamlEntries.length} objects{scope ? ` · ${scope}` : ''}
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setUnderscoreOnly((v) => !v)}
            className={`h-7 rounded-md border px-2 font-mono text-[10.5px] transition-colors ${
              underscoreOnly
                ? 'border-primary bg-primary/10 text-primary'
                : 'text-muted-foreground hover:bg-accent'
            }`}
          >
            Contains "_"
          </button>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter ShortName / Class / Path"
            className="h-7 w-56 rounded-md border bg-background px-2 font-mono text-[11px] outline-none focus:border-primary"
          />
        </div>
      </div>
      <div className="min-h-0 flex-1">
        <DataEditor
          columns={gridColumns}
          rows={rows.length}
          getCellContent={getCellContent}
          onColumnResize={(_column, newSize, colIndex) => {
            setGridColumns((prev) => prev.map((col, index) =>
              index === colIndex ? { ...col, width: newSize } : col,
            ))
          }}
          onCellClicked={([, row]) => {
            const entry = rows[row]
            if (entry) onSelect(entry)
          }}
          cellActivationBehavior="double-click"
          minColumnWidth={80}
          maxColumnWidth={2000}
          theme={gridTheme}
          rowHeight={28}
          headerHeight={32}
          rowMarkers="none"
          rangeSelect="none"
          rowSelect="none"
          smoothScrollX
          smoothScrollY
        />
      </div>
    </div>
  )
}
