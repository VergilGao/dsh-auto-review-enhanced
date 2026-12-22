import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
} from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const distRoot = path.join(root, 'dist')
const MAX_TARBALL_BYTES = 2 * 1024 * 1024
const ICON_MAX_BYTES = 256 * 1024

const REQUIRED_ARCHIVE_ENTRIES = [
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
]

const ALLOWED_ARCHIVE_ENTRIES = [
  /^package\/package\.json$/,
  /^package\/(?:host|client|core|shared)\/[A-Za-z0-9_./-]+\.js$/,
  /^package\/cordis\.patch\.yml$/,
  /^package\/locale\/[a-z]+\.json$/,
  /^package\/icon\.svg$/,
  /^package\/docs\/DETAIL(?:\.en)?\.md$/,
  /^package\/README\.md$/,
  /^package\/LICENSE$/,
]

const FORBIDDEN_ARCHIVE_ENTRIES = [
  /^package\/(?:src|tests|test|scripts|dist|node_modules|\.git|\.npm-cache)\//,
  /^package\/\.pack-check-/,
  /\.(?:map|tsbuildinfo|log)$/,
]

/**
 * 优先用当前 Node 启动 npm CLI 的 JS 入口：Windows 上直接 spawn npm.cmd 会 EINVAL，
 * 且直接 `node scripts/check-pack.mjs` 时没有 npm_execpath。
 */
function npmInvocation() {
  const execPath = process.env.npm_execpath
  if (execPath !== undefined && execPath.length > 0 && existsSync(execPath)) {
    return { command: process.execPath, args: [execPath], shell: false }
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
  if (cli !== undefined) return { command: process.execPath, args: [cli], shell: false }
  if (process.platform === 'win32') return { command: 'npm.cmd', args: [], shell: true }
  return { command: 'npm', args: [], shell: false }
}

/**
 * 默认只核对并清理临时 tarball。发布工作流传入 `--keep-dir <目录>` 时，核对通过后把
 * 同一份 tarball 逐字节复制到该目录，随后直接 `npm stage publish <tarball>`，避免再次打包。
 */
function parseKeepDir(argv) {
  if (argv.length === 0) return undefined
  if (argv.length !== 2 || argv[0] !== '--keep-dir' || argv[1] === undefined || argv[1].length === 0) {
    throw new Error('用法：node scripts/check-pack.mjs [--keep-dir <目录>]')
  }
  return path.resolve(argv[1])
}

function cString(header, start, length) {
  const slice = header.subarray(start, start + length)
  const zero = slice.indexOf(0)
  return slice.subarray(0, zero < 0 ? slice.length : zero).toString('utf8')
}

function tarSize(header) {
  const value = Number.parseInt(cString(header, 124, 12).trim(), 8)
  return Number.isFinite(value) && value >= 0 ? value : 0
}

function paxPath(text) {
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

/** 读取 npm tarball 的 ustar 条目（支持 PAX path 扩展头），不依赖系统 tar 命令。 */
function readTarGz(file) {
  const archive = gunzipSync(readFileSync(file))
  const entries = []
  let offset = 0
  let nextPath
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

function filesBelow(dir, prefix = '') {
  const files = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const relative = prefix.length > 0 ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) files.push(...filesBelow(path.join(dir, entry.name), relative))
    else files.push(relative)
  }
  return files
}

function validateArchive(entries, tarballBytes) {
  if (tarballBytes <= 0 || tarballBytes > MAX_TARBALL_BYTES) {
    throw new Error(`tarball 大小超出允许范围：${tarballBytes} bytes`)
  }
  if (entries.length === 0) throw new Error('tarball 不含任何文件')
  const names = entries.map((entry) => entry.name)
  if (new Set(names).size !== names.length) throw new Error('tarball 含重复文件')
  for (const entry of entries) {
    if (!entry.name.startsWith('package/')) throw new Error(`文件不在 package/ 下：${entry.name}`)
    if (entry.name.includes('\\') || entry.name.split('/').includes('..')) {
      throw new Error(`文件路径不安全：${entry.name}`)
    }
    if (entry.size <= 0) throw new Error(`文件为空：${entry.name}`)
    for (const pattern of FORBIDDEN_ARCHIVE_ENTRIES) {
      if (pattern.test(entry.name)) throw new Error(`tarball 含禁止发布的文件：${entry.name}`)
    }
    if (!ALLOWED_ARCHIVE_ENTRIES.some((pattern) => pattern.test(entry.name))) {
      throw new Error(`tarball 含发布清单之外的文件：${entry.name}`)
    }
  }

  const required = new Set([
    ...REQUIRED_ARCHIVE_ENTRIES,
    ...filesBelow(distRoot)
      .filter((file) => file.endsWith('.js'))
      .map((file) => `package/${file}`),
  ])
  for (const name of required) {
    if (!names.includes(name)) throw new Error(`tarball 缺少关键文件：${name}`)
  }

  const icon = entries.find((entry) => entry.name === 'package/icon.svg')
  if (icon === undefined || icon.size > ICON_MAX_BYTES) {
    throw new Error('icon.svg 缺失或超过 256 KiB')
  }

  // 发布产物不得泄漏仓库本机绝对路径（包括 JSON 转义后的反斜杠写法不在此列，
  // 直接内容扫描足以拦截构建脚本误嵌入的源码/工作目录路径）。
  const leaks = [
    root,
    root.replaceAll('\\', '/'),
    distRoot,
    distRoot.replaceAll('\\', '/'),
    path.dirname(root),
  ].filter(
    (value) => value.length > 0,
  )
  for (const entry of entries) {
    const text = entry.data.toString('utf8')
    for (const leak of leaks) {
      if (text.includes(leak)) throw new Error(`tarball 文件 ${entry.name} 含本机绝对路径`)
    }
  }
  return { fileCount: entries.length, requiredCount: required.size }
}

const tempDir = await mkdtemp(path.join(tmpdir(), 'dsh-auto-review-pack-check-'))

try {
  const keepDir = parseKeepDir(process.argv.slice(2))
  const manifestPath = path.join(distRoot, 'package.json')
  if (!existsSync(manifestPath)) {
    throw new Error('缺少 dist/package.json；先运行 npm run build')
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const expectedArchive = `${manifest.name.replace(/^@/, '').replace('/', '-')}-${manifest.version}.tgz`
  const invocation = npmInvocation()
  const result = spawnSync(
    invocation.command,
    [
      ...invocation.args,
      'pack',
      '--pack-destination',
      tempDir,
      // npm 的日志与缓存写入临时目录，不受全局缓存目录权限或沙箱限制影响。
      '--cache',
      path.join(tempDir, 'npm-cache'),
      // 构建由调用方（pack:check / CI）显式完成；dist manifest 不含构建脚本。
      '--ignore-scripts',
    ],
    { cwd: distRoot, stdio: 'inherit', shell: invocation.shell },
  )
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`npm pack 退出码 ${result.status ?? 'unknown'}`)

  const archives = readdirSync(tempDir).filter((name) => name.endsWith('.tgz'))
  if (archives.length !== 1) throw new Error(`期望生成 1 个 tarball，实际 ${archives.length} 个`)
  if (archives[0] !== expectedArchive) {
    throw new Error(`tarball 名称不符：期望 ${expectedArchive}，实际 ${archives[0]}`)
  }
  const archive = path.join(tempDir, archives[0])
  const size = statSync(archive).size
  const entries = readTarGz(archive)
  const checked = validateArchive(entries, size)
  if (keepDir !== undefined) {
    mkdirSync(keepDir, { recursive: true })
    const destination = path.join(keepDir, archives[0])
    copyFileSync(archive, destination)
    console.log(`[pack:check] kept verified tarball: ${destination}`)
  }
  console.log(
    `[pack:check] ok: ${archives[0]} (${size} bytes, ${checked.fileCount} files, ${checked.requiredCount} required entries verified)`,
  )
} catch (error) {
  console.error(`[pack:check] failed: ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
} finally {
  await rm(tempDir, { recursive: true, force: true })
}
