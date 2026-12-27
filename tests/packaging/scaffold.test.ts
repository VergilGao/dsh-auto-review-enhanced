import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'

interface PackageManifest {
  name: string
  version: string
  private?: boolean
  type?: string
  license?: string
  engines?: Record<string, string>
  exports?: Record<string, string>
  files?: string[]
  publishConfig?: { access?: string; provenance?: boolean }
  scripts?: Record<string, string>
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  repository?: { type?: string; url?: string }
  bugs?: { url?: string }
  homepage?: string
  author?: string
  dsh?: unknown
}

interface ModuleRegistration {
  id: string
  factory: (require: (specifier: string) => unknown) => unknown
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const manifest = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as PackageManifest

const hostEntry = path.join(repoRoot, 'dist', 'host', 'index.js')
const clientEntry = path.join(repoRoot, 'dist', 'client', 'index.js')

describe('private development workspace manifest', () => {
  it('declares private workspace identity, toolchain scripts and no package-root export surface', () => {
    expect(manifest.name).toBe('@vergilgao/dsh-auto-review-enhanced')
    expect(manifest.version).toBe('0.1.0')
    expect(manifest.private).toBe(true)
    expect(manifest.type).toBe('module')
    expect(manifest.license).toBe('MIT')
    expect(manifest.engines?.dsh).toBe('>=0.3.0-rc.1 <0.5.0 || >=0.4.0-0 <0.5.0')
    expect(manifest.engines?.node).toBe('^24.22.3 || >=26.13.1')
    expect(manifest.repository).toEqual({
      type: 'git',
      url: 'https://github.com/VergilGao/dsh-auto-review-enhanced',
    })
    expect(manifest.bugs).toEqual({ url: 'https://github.com/VergilGao/dsh-auto-review-enhanced/issues' })
    expect(manifest.homepage).toBe('https://github.com/VergilGao/dsh-auto-review-enhanced#readme')
    expect(manifest.author).toBe('VergilGao')
    expect(manifest.exports).toBeUndefined()
    expect(manifest.files).toBeUndefined()
    expect(manifest.publishConfig).toBeUndefined()
    expect(manifest.dsh).toBeUndefined()
    for (const script of ['typecheck', 'lint', 'test', 'build', 'check', 'pack:check']) {
      expect(manifest.scripts?.[script]).toBeTruthy()
    }
    expect(manifest.scripts?.prepack).toBeUndefined()
    // 测试所需构建产物必须在 Vitest 启动前生成，不能靠测试进程内重建 dist。
    expect(manifest.scripts?.pretest).toContain('build')
    expect(manifest.scripts?.lint).toContain('eslint')
    expect(manifest.scripts?.lint).toContain('depcruise')
  })

  it('declares only zod as a runtime dependency and Schemastery as a host peer', () => {
    expect(manifest.dependencies).toEqual({ zod: '4.6.6' })
    expect(manifest.optionalDependencies ?? {}).toEqual({})
    expect(manifest.peerDependencies).toEqual({
      '@deepseek-ai/schemastery': '~3.20.1 || ~3.21.0',
    })
    const devDependencies = manifest.devDependencies ?? {}
    for (const name of [
      'typescript',
      'esbuild',
      'vitest',
      'jsdom',
      '@testing-library/react',
      'eslint',
      'dependency-cruiser',
      'react',
      'react-dom',
      '@deepseek-ai/schemastery',
    ]) {
      expect(devDependencies[name], `devDependencies.${name}`).toBeTruthy()
    }
    expect(devDependencies['@deepseek-ai/schemastery']).toBe('3.21.0')
    expect(devDependencies.react).toMatch(/^19\./)
    expect(devDependencies['react-dom']).toMatch(/^19\./)
    expect(devDependencies).not.toHaveProperty('zod')
  })
})

describe('license', () => {
  it('ships the MIT text with the copyright line', () => {
    const license = readFileSync(path.join(repoRoot, 'LICENSE'), 'utf8')
    expect(license).toContain('MIT License')
    expect(license).toContain('Copyright (c) 2026 VergilGao')
    expect(license).toContain('Permission is hereby granted, free of charge')
    expect(license).toContain('THE SOFTWARE IS PROVIDED "AS IS"')
  })
})

describe('build output', () => {
  // 构建产物由 `npm test` 的 pretest（npm run build）在 Vitest 启动前一次性生成。
  // 测试只读取 dist，不在测试进程内删除或重建它，避免与其他打包测试并发竞争。
  it('emits non-empty host and client entry files', () => {
    expect(existsSync(hostEntry), 'dist/host/index.js (run npm run build first)').toBe(true)
    expect(existsSync(clientEntry), 'dist/client/index.js (run npm run build first)').toBe(true)
    expect(statSync(hostEntry).size).toBeGreaterThan(0)
    expect(statSync(clientEntry).size).toBeGreaterThan(0)
  })

  it('emits the host entry as loadable ESM', async () => {
    const hostSource = readFileSync(hostEntry, 'utf8')
    expect(hostSource).toMatch(/\bexport\s/)
    // Host 直接导入声明的依赖；无需伪造 DSH 安装目录或改写环境变量。
    const hostModule = (await import(hostEntry)) as Record<string, unknown>
    expect(hostModule).toBeTypeOf('object')
    expect(hostModule.name).toBe('workspace-auto-review')
    expect(hostModule.inject).toEqual([
      'approval',
      'permissionPresets',
      'llm',
      'tools',
      'workingDirectory',
    ])
    expect(hostModule.Config).toBeDefined()
    expect(hostModule.apply).toBeTypeOf('function')
  })

  it('emits a browser script that registers with the DSH module loader and externalizes React', () => {
    const clientSource = readFileSync(clientEntry, 'utf8')
    expect(clientSource).toMatch(
      /window\.__ModuleLoader__\.load\(\s*\{\s*id:\s*['"]@vergilgao\/dsh-auto-review-enhanced['"],\s*factory\(require\)\s*\{/,
    )
    expect(clientSource).not.toContain('__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED')
    expect(clientSource).not.toContain('__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE')
    expect(clientSource).not.toContain('react.transitional.element')
    expect(clientSource).not.toContain('ReactDOMSharedInternals')

    const requested: string[] = []
    let registration: ModuleRegistration | undefined
    const fakeWindow = {
      __ModuleLoader__: {
        load(value: ModuleRegistration) {
          registration = value
        },
      },
    }
    runInNewContext(clientSource, { window: fakeWindow })
    if (registration === undefined) throw new Error('client bundle did not call window.__ModuleLoader__.load')
    expect(registration.id).toBe('@vergilgao/dsh-auto-review-enhanced')

    const reactStub = {
      createContext: () => ({ Provider: () => null }),
      createElement: () => ({}),
      forwardRef: (render: unknown) => render,
      Fragment: Symbol('react.fragment'),
    }
    const jsxRuntimeStub = { jsx: () => ({}), jsxs: () => ({}), Fragment: Symbol('react.fragment') }
    const loaded = registration.factory((specifier: string) => {
      requested.push(specifier)
      if (specifier === 'react') return reactStub
      if (specifier === 'react/jsx-runtime') return jsxRuntimeStub
      if (specifier === 'react-dom') return { createPortal: () => ({}) }
      if (specifier === 'react-dom/client') return { createRoot: () => ({ render() {}, unmount() {} }) }
      throw new Error(`unexpected loader require: ${specifier}`)
    })

    expect(requested.length).toBeGreaterThan(0)
    expect(requested.every((specifier) => ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client'].includes(specifier))).toBe(true)
    expect(loaded).toBeTypeOf('object')
    expect(loaded).not.toBeNull()
  })
})
