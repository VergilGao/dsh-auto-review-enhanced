import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

interface RootManifest {
  name: string
  version: string
  private?: boolean
  description: string
  type: string
  license: string
  author: string
  homepage: string
  repository: unknown
  bugs: unknown
  keywords: string[]
  engines: Record<string, string>
}

interface BundleManifest {
  name: string
  version: string
  private?: boolean
  description: string
  type: string
  license: string
  author: string
  homepage: string
  repository: unknown
  bugs: unknown
  keywords: string[]
  engines: Record<string, string>
  exports: Record<string, string>
  files: string[]
  publishConfig: unknown
  dsh: unknown
  scripts?: unknown
  dependencies?: unknown
  optionalDependencies?: unknown
  peerDependencies?: unknown
  devDependencies?: unknown
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const distRoot = path.join(repoRoot, 'dist')
const rootManifest = JSON.parse(
  readFileSync(path.join(repoRoot, 'package.json'), 'utf8'),
) as RootManifest
const bundleManifest = JSON.parse(
  readFileSync(path.join(distRoot, 'package.json'), 'utf8'),
) as BundleManifest

const resources = [
  'cordis.patch.yml',
  'locale/en.json',
  'locale/zh.json',
  'icon.svg',
  'docs/DETAIL.md',
  'docs/DETAIL.en.md',
  'README.md',
  'LICENSE',
]

function filesBelow(dir: string, prefix = ''): string[] {
  const files: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const relative = prefix.length > 0 ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) files.push(...filesBelow(path.join(dir, entry.name), relative))
    else files.push(relative)
  }
  return files.sort()
}

describe('dist release and local bundle directory', () => {
  it('writes the complete public manifest with exports rooted at dist and no development scripts', () => {
    expect(rootManifest.private).toBe(true)
    expect(bundleManifest.private).not.toBe(true)
    expect(bundleManifest.name).toBe(rootManifest.name)
    expect(bundleManifest.version).toBe(rootManifest.version)
    expect(bundleManifest.description).toBe(rootManifest.description)
    expect(bundleManifest.type).toBe('module')
    expect(bundleManifest.license).toBe(rootManifest.license)
    expect(bundleManifest.author).toBe(rootManifest.author)
    expect(bundleManifest.homepage).toBe(rootManifest.homepage)
    expect(bundleManifest.repository).toEqual(rootManifest.repository)
    expect(bundleManifest.bugs).toEqual(rootManifest.bugs)
    expect(bundleManifest.keywords).toEqual(rootManifest.keywords)
    expect(bundleManifest.engines).toEqual({
      node: '>=22.12.0',
      dsh: rootManifest.engines.dsh,
    })
    expect(bundleManifest.publishConfig).toEqual({ access: 'public', provenance: true })
    expect(bundleManifest.dsh).toEqual({
      bundle: { patch: './cordis.patch.yml' },
      client: {
        platform: 'web',
        immediately: true,
        inject: [
          '@deepseek-ai/dsh-client-ui-permission-presets',
          '@deepseek-ai/dsh-client-ui-settings',
          '@deepseek-ai/dsh-client-ui-plugin-manager',
          '@deepseek-ai/dsh-client-ui-conversation',
        ],
      },
    })
    expect(bundleManifest.exports).toEqual({
      '.': './host/index.js',
      './client': './client/index.js',
      './cordis.patch.yml': './cordis.patch.yml',
      './locale/*.json': './locale/*.json',
      './icon': './icon.svg',
    })
    expect(bundleManifest.files).toEqual([
      'host',
      'client',
      'core',
      'shared',
      'cordis.patch.yml',
      'locale/*.json',
      'icon.svg',
      'docs/DETAIL.md',
      'docs/DETAIL.en.md',
      'README.md',
      'LICENSE',
    ])
    expect(bundleManifest.scripts).toBeUndefined()
    expect(bundleManifest.dependencies).toEqual({ zod: '4.6.6' })
    expect(bundleManifest.optionalDependencies).toBeUndefined()
    expect(bundleManifest.peerDependencies).toEqual({
      '@deepseek-ai/schemastery': '~3.20.1 || ~3.21.0',
    })
    expect(bundleManifest.devDependencies).toBeUndefined()
  })

  it('contains every runtime entry and byte-identical resources required by the bundle manifest', () => {
    for (const [key, target] of Object.entries(bundleManifest.exports)) {
      if (target.includes('*')) continue
      expect(existsSync(path.join(distRoot, target)), `exports${key} -> ${target}`).toBe(true)
    }
    for (const relative of resources) {
      const bundled = path.join(distRoot, relative)
      const source = path.join(repoRoot, relative)
      expect(existsSync(bundled), relative).toBe(true)
      if (existsSync(bundled)) {
        expect(statSync(bundled).size).toBeGreaterThan(0)
        expect(readFileSync(bundled).equals(readFileSync(source)), relative).toBe(true)
      }
    }
    expect(existsSync(path.join(distRoot, 'host', 'index.js'))).toBe(true)
    expect(existsSync(path.join(distRoot, 'client', 'index.js'))).toBe(true)
    expect(existsSync(path.join(distRoot, 'host', 'app', 'create-host.js'))).toBe(true)
    expect(existsSync(path.join(distRoot, 'core', 'review', 'reviewer.js'))).toBe(true)
    expect(existsSync(path.join(distRoot, 'shared', 'identity.js'))).toBe(true)
  })

  it('keeps the standalone manifest paths free of nested dist prefixes', () => {
    for (const target of Object.values(bundleManifest.exports)) {
      expect(target.startsWith('./dist/')).toBe(false)
    }
    const patch = bundleManifest.dsh as { bundle?: { patch?: string } }
    expect(patch.bundle?.patch).toBe('./cordis.patch.yml')
    expect(existsSync(path.join(distRoot, patch.bundle?.patch ?? ''))).toBe(true)
    const generated = JSON.stringify(bundleManifest)
    expect(generated).not.toContain('./dist/')
    expect(generated).not.toContain('scripts/build.mjs')
  })

  it('imports Schemastery and zod as packages without probing DSH installation paths', () => {
    const config = readFileSync(path.join(distRoot, 'host', 'adapters', 'dsh', 'config.js'), 'utf8')
    const history = readFileSync(path.join(distRoot, 'host', 'adapters', 'dsh', 'history.js'), 'utf8')
    const hostIndex = readFileSync(path.join(distRoot, 'host', 'index.js'), 'utf8')

    expect(config).toMatch(/from ['"]@deepseek-ai\/schemastery['"]/)
    expect(history).toMatch(/from ['"]zod['"]/)
    expect(hostIndex).not.toContain('loadHostLibraries')

    const hostFiles = filesBelow(path.join(distRoot, 'host'))
    expect(hostFiles.length).toBeGreaterThan(0)
    for (const relative of hostFiles) {
      const source = readFileSync(path.join(distRoot, 'host', relative), 'utf8')
      for (const forbidden of [
        'DSH_INSTALL_DIR',
        'DSH_PROFILE_DIR',
        'process.resourcesPath',
        'findPackageJSON',
        'loadHostLibraries',
      ]) {
        expect(source, `${relative} contains ${forbidden}`).not.toContain(forbidden)
      }
    }
  })

  it('contains only runtime build trees and resources covered by the bundle manifest', () => {
    expect(readdirSync(distRoot).sort()).toEqual([
      'LICENSE',
      'README.md',
      'client',
      'cordis.patch.yml',
      'core',
      'docs',
      'host',
      'icon.svg',
      'locale',
      'package.json',
      'shared',
    ])
    const allFiles = filesBelow(distRoot).filter((file) => file !== 'package.json')
    const covered = (file: string): boolean =>
      bundleManifest.files.some((pattern) => {
        if (!pattern.includes('*')) return file === pattern || file.startsWith(`${pattern}/`)
        const escaped = pattern
          .split('*')
          .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
          .join('[^/]+')
        return new RegExp(`^${escaped}$`).test(file)
      })
    expect(allFiles.filter((file) => !covered(file))).toEqual([])
    expect(allFiles.filter((file) => !/\.js$/.test(file)).sort()).toEqual([...resources].sort())
  })
})
