import path from 'node:path'
import type { NextConfig } from 'next'

const nextConfig: NextConfig = {
  devIndicators: false,
  transpilePackages: ['@koharu/bridge', '@koharu/ui'],
  output: 'export',
  images: {
    unoptimized: true,
  },
  turbopack: {
    root: path.resolve(import.meta.dirname, '../..'),
  },
}

export default nextConfig
