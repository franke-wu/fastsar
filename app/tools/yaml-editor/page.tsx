import type { Metadata } from 'next'
import { YamlEditorTool } from '@/components/tools/yaml-editor-tool'

export const metadata: Metadata = {
  title: 'SWC Editor',
  description:
    'Edit tagged AUTOSAR SWC YAML with a file browser, tag-aware attribute completion and path-based reference selection. For learning AUTOSAR methodology only; commercial product use is prohibited.',
}

export default function YamlEditorPage() {
  return <YamlEditorTool />
}
