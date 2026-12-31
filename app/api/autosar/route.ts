import { NextRequest, NextResponse } from 'next/server'
import { promises as fs } from 'node:fs'
import path from 'node:path'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/**
 * Backend browser for the on-disk AUTOSAR configuration library.
 *
 *   GET /api/autosar                       -> { versions: string[] }
 *   GET /api/autosar?version=4.0.3         -> { version, components: string[] }
 *   GET /api/autosar?version=4.0.3&component=Can
 *                                          -> { version, component, schema }
 *
 * Layout on disk: autosar/<version>/EcuConfig/<Module>/<Module>.json
 * Wrapping folders such as EcuConfig are transparent to the module listing.
 */

function autosarRoot() {
  return process.env.AUTOSAR_ROOT || path.join(process.cwd(), 'autosar')
}

function safeSegment(value: string | null) {
  if (!value) return null
  if (!/^[A-Za-z0-9._-]+$/.test(value) || value === '.' || value === '..') return null
  return value
}

async function isDirectory(p: string) {
  try {
    return (await fs.stat(p)).isDirectory()
  } catch {
    return false
  }
}

async function listDirs(p: string): Promise<string[]> {
  try {
    const entries = await fs.readdir(p, { withFileTypes: true })
    return entries.filter((e) => e.isDirectory()).map((e) => e.name).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  } catch {
    return []
  }
}

/** Find every directory (at any depth under `dir`) that contains a JSON file. */
async function findModuleDirs(dir: string, base: string, found: Set<string>, depth = 0) {
  if (depth > 4) return
  let entries
  try {
    entries = await fs.readdir(dir, { withFileTypes: true })
  } catch {
    return
  }
  const hasJson = entries.some((e) => e.isFile() && e.name.toLowerCase().endsWith('.json'))
  if (hasJson) {
    found.add(path.basename(dir))
    return
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      await findModuleDirs(path.join(dir, entry.name), base, found, depth + 1)
    }
  }
}

async function findConfigFile(versionDir: string, component: string): Promise<string | null> {
  const candidates = [
    path.join(versionDir, 'EcuConfig', component, `${component}.json`),
    path.join(versionDir, component, `${component}.json`),
  ]
  for (const candidate of candidates) {
    try {
      const stat = await fs.stat(candidate)
      if (stat.isFile()) return candidate
    } catch {
      // try the next candidate
    }
  }
  // Fall back to a recursive lookup of a folder named after the component.
  async function walk(dir: string, depth: number): Promise<string | null> {
    if (depth > 5) return null
    let entries
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      return null
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      if (entry.name === component) {
        const folder = path.join(dir, entry.name)
        const preferred = path.join(folder, `${component}.json`)
        try {
          const stat = await fs.stat(preferred)
          if (stat.isFile()) return preferred
        } catch {
          // pick the first JSON file in that folder
        }
        const files = (await fs.readdir(folder)).filter((f) => f.toLowerCase().endsWith('.json')).sort()
        if (files.length) return path.join(folder, files[0])
      }
      const hit = await walk(path.join(dir, entry.name), depth + 1)
      if (hit) return hit
    }
    return null
  }
  return walk(versionDir, 0)
}

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams
  const version = safeSegment(params.get('version'))
  const component = safeSegment(params.get('component'))
  const rawVersion = params.get('version')
  const rawComponent = params.get('component')

  if (rawVersion && !version) {
    return NextResponse.json({ error: 'Invalid version' }, { status: 400 })
  }
  if (rawComponent && !component) {
    return NextResponse.json({ error: 'Invalid component' }, { status: 400 })
  }

  const root = autosarRoot()

  if (version && component) {
    const versionDir = path.join(root, version)
    if (!(await isDirectory(versionDir))) {
      return NextResponse.json({ error: `Unknown version: ${version}` }, { status: 404 })
    }
    const file = await findConfigFile(versionDir, component)
    if (!file) {
      return NextResponse.json({ error: `No configuration for ${component}` }, { status: 404 })
    }
    try {
      const text = await fs.readFile(file, 'utf8')
      const schema = JSON.parse(text)
      return NextResponse.json(
        { version, component, schema },
        { headers: { 'Cache-Control': 'no-store' } }
      )
    } catch {
      return NextResponse.json({ error: `Invalid configuration file for ${component}` }, { status: 500 })
    }
  }

  if (version) {
    const versionDir = path.join(root, version)
    if (!(await isDirectory(versionDir))) {
      return NextResponse.json({ error: `Unknown version: ${version}` }, { status: 404 })
    }
    const found = new Set<string>()
    await findModuleDirs(versionDir, versionDir, found)
    const components = [...found].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    return NextResponse.json(
      { version, components },
      { headers: { 'Cache-Control': 'no-store' } }
    )
  }

  const versions = (await listDirs(root)).filter((name) => /^\d/.test(name))
  return NextResponse.json({ versions }, { headers: { 'Cache-Control': 'no-store' } })
}
