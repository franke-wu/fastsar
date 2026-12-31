import path from 'path'
import { fileURLToPath } from 'url'
const __dirname = path.dirname(fileURLToPath(import.meta.url))

/** @type {import('next').NextConfig} */
const nextConfig = {
  typescript: {
    ignoreBuildErrors: true,
  },
  images: {
    unoptimized: true,
  },
  reactStrictMode: false,
  // @fragno-dev/jsonforms-shadcn-renderers imports host app UI primitives via
  // the "@/…" alias from inside node_modules. Explicit aliases keep those
  // imports resolving to this project's components.
  webpack: (config) => {
    config.resolve.alias['@/components/ui/field'] = path.join(__dirname, 'components/ui/field.tsx')
    config.resolve.alias['@/components/ui'] = path.join(__dirname, 'components/ui')
    config.resolve.alias['@'] = __dirname
    return config
  },
}

export default nextConfig
