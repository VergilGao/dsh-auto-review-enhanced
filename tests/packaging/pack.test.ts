import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'

interface ArchiveEntry {
  readonly name: string
  readonly size: number
  readonly data: Buffer
}

interface NpmInvocation {
  readonly command: string
  readonly args: readonly string[]
  readonly shell?: boolean
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const distRoot = path.join(repoRoot, 'dist')
const manifest = JSON.parse(readFileSync(path.join(distRoot, 'package.json'), 'utf8')) as {
  name: string
  version: string
}
const MAX_TARBALL_BYTES = 2 * 1024 * 1024
const ICON_MAX_BYTES = 256 * 1024

function npmInvocation(): NpmInvocation {
  const execPath = process.env.npm_execpath
  if (execPath !== undefined && execPath.length > 0 && existsSync(execPath)) {
    return { command: process.execPath, args: [execPath] }
  }
  const candidates = [
    path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.join(
      path.dirname(process.execPath),
      '..',
      'lib',
      'node_modules',
      'npm',
      'bin',
      'npm-cli.js',
    ),
  ]
  const cli = candidates.find((candidate) => existsSync(candidate))
  if (cli !== undefined) return { command: process.execPath, args: [cli] }
  if (process.platform === 'win32') return { command: 'npm.cmd', args: [], shell: true }
  return { command: 'npm', args: [] }
}

function cString(header: Buffer, start: number, length: number): string {
  const slice = header.subarray(start, start + length)
  const zero = slice.indexOf(0)
  return slice.subarray(0, zero < 0 ? slice.length : zero).toString('utf8')
}

function tarSize(header: Buffer): number {
  const value = Number.parseInt(cString(header, 124, 12).trim(), 8)
  return Number.isFinite(value) && value >= 0 ? value : 0
}

function paxPath(text: string): string | undefined {
  let index = 0
  while (index < text.length) {
    const space = text.indexOf(' ', index)
    if (space < 0) break
    const length = Number(text.slice(index, space))
    if (!Number.isSafeInteger(length) || length <= 0) break
    const record = text.slice(space + 1, index + length - 1)
    const equals = record.indexOf('=')
    if (equals > 0 && record.slice(0, equals) === 'path') return record.slice(equals + 1)
    index += length
  }
  return undefined
}

/** 读取 npm tarball 的 ustar 条目（支持 PAX path 扩展头），不依赖系统 tar。 */
function readTarGz(file: string): ArchiveEntry[] {
  const archive = gunzipSync(readFileSync(file))
  const entries: ArchiveEntry[] = []
  let offset = 0
  let nextPath: string | undefined
  while (offset + 512 <= archive.length) {
    const header = archive.subarray(offset, offset + 512)
    if (header.every((byte) => byte === 0)) break
    const rawName = cString(header, 0, 100)
    const prefix = cString(header, 345, 155)
    const size = tarSize(header)
    const type = String.fromCharCode(header[156] ?? 48)
    offset += 512
    const data = archive.subarray(offset, offset + size)
    offset += Math.ceil(size / 512) * 512
    if (type === 'x') {
      const extended = paxPath(data.toString('utf8'))
      if (extended !== undefined) nextPath = extended
      continue
    }
    if (type === 'g') continue
    if (type === '0' || type === '\0') {
      const name = nextPath ?? (prefix.length > 0 ? `${prefix}/${rawName}` : rawName)
      entries.push({ name, size, data })
      nextPath = undefined
    }
  }
  return entries
}

function filesBelow(dir: string, prefix = ''): string[] {
  const files: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const relative = prefix.length > 0 ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) files.push(...filesBelow(path.join(dir, entry.name), relative))
    else files.push(relative)
  }
  return files
}

const packedPrefix = 'dsh-auto-review-pack-check-'

describe('packed npm tarball', () => {
  it('runs the pack check script directly without npm_execpath and cleans its temp directory', () => {
    const before = readdirSync(tmpdir()).filter((name) => name.startsWith(packedPrefix)).sort()
    const result = spawnSync(process.execPath, [path.join(repoRoot, 'scripts', 'check-pack.mjs')], {
      cwd: repoRoot,
      // 直接由 node 启动脚本时（Windows 尤其）不能依赖 npm.cmd 的可执行位或 shell。
      env: { ...process.env, npm_execpath: '' },
      stdio: 'inherit',
    })
    expect(result.error).toBeUndefined()
    expect(result.status).toBe(0)
    const after = readdirSync(tmpdir()).filter((name) => name.startsWith(packedPrefix)).sort()
    expect(after).toEqual(before)
  }, 120_000)

  it('packs only the required build entries, assets and documents with no local leaks', () => {
    const invocation = npmInvocation()
    const tempDir = mkdtempSync(path.join(tmpdir(), 'dsh-auto-review-pack-test-'))
    try {
      const result = spawnSync(
        invocation.command,
        [
          ...invocation.args,
          'pack',
          '--pack-destination',
          tempDir,
          '--cache',
          path.join(tempDir, 'npm-cache'),
          '--ignore-scripts',
        ],
        {
          cwd: distRoot,
          stdio: 'inherit',
          ...(invocation.shell === undefined ? {} : { shell: invocation.shell }),
        },
      )
      expect(result.error).toBeUndefined()
      expect(result.status).toBe(0)

      const expectedArchive = `${manifest.name.replace(/^@/, '').replace('/', '-')}-${manifest.version}.tgz`
      expect(readdirSync(tempDir).filter((name) => name.endsWith('.tgz'))).toEqual([
        expectedArchive,
      ])
      const archive = path.join(tempDir, expectedArchive)
      expect(existsSync(archive)).toBe(true)
      const size = statSync(archive).size
      expect(size).toBeGreaterThan(0)
      expect(size).toBeLessThanOrEqual(MAX_TARBALL_BYTES)

      const entries = readTarGz(archive)
      const names = entries.map((entry) => entry.name).sort()
      expect(new Set(names).size).toBe(names.length)
      expect(names.every((name) => name.startsWith('package/'))).toBe(true)
      expect(names.every((name) => !name.includes('..') && !name.includes('\\'))).toBe(true)
      expect(entries.every((entry) => entry.size > 0)).toBe(true)

      const required = new Set([
        'package/package.json',
        'package/host/index.js',
        'package/client/index.js',
        'package/cordis.patch.yml',
        'package/locale/en.json',
        'package/locale/zh.json',
        'package/icon.svg',
        'package/docs/DETAIL.md',
        'package/docs/DETAIL.en.md',
        'package/README.md',
        'package/LICENSE',
        ...filesBelow(distRoot)
          .filter((file) => file.endsWith('.js'))
          .map((file) => `package/${file}`),
      ])
      expect(names).toEqual([...required].sort())

      for (const pattern of [
        /^package\/src\//,
        /^package\/tests\//,
        /^package\/scripts\//,
        /^package\/dist\//,
        /^package\/\.npm-cache\//,
        /^package\/\.git\//,
        /^package\/node_modules\//,
        /\.(?:map|tsbuildinfo|log)$/,
      ]) {
        expect(names.filter((name) => pattern.test(name)), String(pattern)).toEqual([])
      }

      const icon = entries.find((entry) => entry.name === 'package/icon.svg')
      expect(icon).toBeDefined()
      expect(icon?.size ?? 0).toBeLessThanOrEqual(ICON_MAX_BYTES)

      const localLeaks = [
        repoRoot,
        repoRoot.replaceAll('\\', '/'),
        distRoot,
        distRoot.replaceAll('\\', '/'),
        path.dirname(repoRoot),
      ]
        .filter((needle) => needle.length > 0)
      for (const entry of entries) {
        const text = entry.data.toString('utf8')
        for (const leak of localLeaks) {
          expect(text.includes(leak), `${entry.name} leaks ${leak}`).toBe(false)
        }
      }

      const packedManifest = JSON.parse(
        entries.find((entry) => entry.name === 'package/package.json')?.data.toString('utf8') ?? '',
      ) as Record<string, unknown>
      const packedManifestEntry = entries.find((entry) => entry.name === 'package/package.json')
      expect(packedManifestEntry?.data.equals(readFileSync(path.join(distRoot, 'package.json')))).toBe(
        true,
      )
      expect(packedManifest.name).toBe(manifest.name)
      expect(packedManifest.version).toBe(manifest.version)
    } finally {
      rmSync(tempDir, { recursive: true, force: true })
    }
    expect(existsSync(tempDir)).toBe(false)
  }, 120_000)
})
