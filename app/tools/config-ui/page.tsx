import type { Metadata } from 'next'
import { ConfigUIWorkbench } from '@/components/tools/config-ui-workbench'

export const metadata: Metadata = {
  title: 'Config UI Editor',
  description: 'Configure AUTOSAR component interfaces with a generated tree, Hex/Dec fields, references and Assign Scripts. For learning AUTOSAR methodology only; commercial product use is prohibited.',
}

export default function ConfigUIPage() {
  return <ConfigUIWorkbench />
}
