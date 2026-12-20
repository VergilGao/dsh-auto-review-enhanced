import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const DEFAULT_REGISTRY = 'https://registry.npmjs.org'
const REQUEST_TIMEOUT_MS = 30_000
const CHANNELS = new Set(['latest', 'next'])

const numeric = '0|[1-9]\\d*'
const prereleaseIdentifier = `(?:${numeric}|\\d*[A-Za-z-][0-9A-Za-z-]*)`
const semverPattern = new RegExp(
  `^(?<major>${numeric})\\.(?<minor>${numeric})\\.(?<patch>${numeric})` +
    `(?:-(?<prerelease>${prereleaseIdentifier}(?:\\.${prereleaseIdentifier})*))?` +
    '(?:\\+(?<build>[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*))?$',
)

const scriptPath = fileURLToPath(import.meta.url)
const manifestPath = path.resolve(path.dirname(scriptPath), '..', 'package.json')
const USAGE = '用法：node scripts/check-dist-tag.mjs <latest|next> <candidate-version>'

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

function parseSemver(version) {
  if (typeof version !== 'string') {
    throw new RangeError(`SemVer 版本必须是字符串，实际为 ${typeof version}`)
  }
  const groups = semverPattern.exec(version)?.groups
  if (
    groups === undefined ||
    groups.major === undefined ||
    groups.minor === undefined ||
    groups.patch === undefined
  ) {
    throw new RangeError(`不是合法的 SemVer 版本：${JSON.stringify(version)}`)
  }

  const prerelease =
    groups.prerelease === undefined
      ? []
      : groups.prerelease.split('.').map((identifier) => {
          if (/^\d+$/.test(identifier)) {
            return { numeric: true, value: BigInt(identifier) }
          }
          return { numeric: false, value: identifier }
        })

  return {
    core: [BigInt(groups.major), BigInt(groups.minor), BigInt(groups.patch)],
    prerelease,
  }
}

function compareParsed(left, right) {
  for (let index = 0; index < 3; index += 1) {
    const leftPart = left.core[index]
    const rightPart = right.core[index]
    if (leftPart !== rightPart) return leftPart < rightPart ? -1 : 1
  }

  if (left.prerelease.length === 0 && right.prerelease.length === 0) return 0
  // 没有 prerelease 的正式版本优先级高于同核心版本号的任何 prerelease。
  if (left.prerelease.length === 0) return 1
  if (right.prerelease.length === 0) return -1

  const shared = Math.min(left.prerelease.length, right.prerelease.length)
  for (let index = 0; index < shared; index += 1) {
    const leftPart = left.prerelease[index]
    const rightPart = right.prerelease[index]
    if (leftPart.numeric && rightPart.numeric) {
      if (leftPart.value !== rightPart.value) {
        return leftPart.value < rightPart.value ? -1 : 1
      }
    } else if (leftPart.numeric !== rightPart.numeric) {
      // 数字标识符的优先级低于字母数字标识符。
      return leftPart.numeric ? -1 : 1
    } else if (leftPart.value !== rightPart.value) {
      return leftPart.value < rightPart.value ? -1 : 1
    }
  }
  return Math.sign(left.prerelease.length - right.prerelease.length)
}

/**
 * 按 SemVer 2.0.0 优先级比较两个版本；build metadata 不参与优先级。
 * 无效版本抛出 RangeError。返回值仅为 -1、0 或 1。
 *
 * @param {string} left
 * @param {string} right
 * @returns {-1 | 0 | 1}
 */
export function compareSemver(left, right) {
  return compareParsed(parseSemver(left), parseSemver(right))
}

/**
 * 决定候选版本是否可以推进某条 dist-tag。
 * currentVersion 为 null/undefined 表示该渠道尚无版本（允许首次发布）；
 * 当前版本更高（回退）或相等（重复发布）时拒绝；registry 数据非法时失败关闭。
 *
 * @param {string | null | undefined} currentVersion
 * @param {string} candidateVersion
 * @returns {{ allowed: true, reason: 'missing-current' | 'newer', current: string | null }
 *   | { allowed: false, reason: 'invalid-candidate' | 'invalid-current' | 'older' | 'equal', current: string | null, error: string }}
 */
export function evaluateDistTagGuard(currentVersion, candidateVersion) {
  const current = currentVersion ?? null

  let candidate
  try {
    candidate = parseSemver(candidateVersion)
  } catch (error) {
    return {
      allowed: false,
      reason: 'invalid-candidate',
      current,
      error: `候选版本无效：${errorMessage(error)}`,
    }
  }

  if (current === null) {
    return { allowed: true, reason: 'missing-current', current: null }
  }

  let currentParsed
  try {
    currentParsed = parseSemver(current)
  } catch (error) {
    return {
      allowed: false,
      reason: 'invalid-current',
      current,
      error: `当前 dist-tag 版本无效：${errorMessage(error)}`,
    }
  }

  const comparison = compareParsed(currentParsed, candidate)
  if (comparison < 0) return { allowed: true, reason: 'newer', current }
  if (comparison === 0) {
    return {
      allowed: false,
      reason: 'equal',
      current,
      error: `候选版本 ${candidateVersion} 等于当前 dist-tag 版本 ${current}，拒绝重复发布`,
    }
  }
  return {
    allowed: false,
    reason: 'older',
    current,
    error: `候选版本 ${candidateVersion} 低于当前 dist-tag 版本 ${current}，拒绝回退`,
  }
}

function metadataUrl(packageName, registry = DEFAULT_REGISTRY) {
  const base = registry.endsWith('/') ? registry : `${registry}/`
  // 与 npm registry 的 scoped 包元数据路径一致：只转义 scope 与包名之间的斜杠。
  return new URL(packageName.replace('/', '%2f'), base).href
}

async function fetchCurrentDistTag({ packageName, channel, fetchImpl = fetch }) {
  const url = metadataUrl(packageName)
  let response
  try {
    response = await fetchImpl(url, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
  } catch (error) {
    throw new Error(`读取 npm registry 元数据失败：${errorMessage(error)}`, { cause: error })
  }

  // 包尚未发布时 registry 返回 404，这是唯一允许按“该渠道尚无版本”继续的情况。
  if (response.status === 404) return null
  if (!response.ok) {
    throw new Error(`读取 npm registry 元数据失败：HTTP ${response.status}`)
  }

  let document
  try {
    document = await response.json()
  } catch (error) {
    throw new Error(`npm registry 元数据不是合法 JSON：${errorMessage(error)}`, { cause: error })
  }
  if (document === null || typeof document !== 'object' || Array.isArray(document)) {
    throw new Error('npm registry 元数据格式无效：应为对象')
  }

  const distTags = document['dist-tags']
  if (distTags === undefined || distTags === null) return null
  if (typeof distTags !== 'object' || Array.isArray(distTags)) {
    throw new Error('npm registry 元数据格式无效：dist-tags 应为对象')
  }
  if (!Object.hasOwn(distTags, channel)) return null

  const currentVersion = distTags[channel]
  if (typeof currentVersion !== 'string' || currentVersion.length === 0) {
    throw new Error(`npm registry 元数据格式无效：dist-tag ${channel} 应为非空字符串`)
  }
  return currentVersion
}

/**
 * 读取 npm registry 上该渠道当前指向的版本并执行单调守卫。
 * 只有候选版本合法、registry 读取成功，且当前无该 dist-tag 或候选版本严格更新时才返回 0。
 * 任何错误、无效元数据、相等或回退都返回 1，调用方不得继续发布。
 *
 * @param {{ channel: string, candidateVersion: string, packageName: string, fetchImpl?: typeof fetch,
 *   stdout?: (line: string) => void, stderr?: (line: string) => void }} options
 * @returns {Promise<0 | 1>}
 */
export async function runDistTagGuard({
  channel,
  candidateVersion,
  packageName,
  fetchImpl = fetch,
  stdout = console.log,
  stderr = console.error,
}) {
  if (!CHANNELS.has(channel)) {
    stderr(
      `[dist-tag-guard] rejected (invalid-channel): 未知的 dist-tag ${JSON.stringify(channel)}，只允许 latest 或 next`,
    )
    return 1
  }

  const syntax = evaluateDistTagGuard(null, candidateVersion)
  if (!syntax.allowed) {
    stderr(`[dist-tag-guard] rejected (${syntax.reason}): ${syntax.error}`)
    return 1
  }

  let currentVersion
  try {
    currentVersion = await fetchCurrentDistTag({ packageName, channel, fetchImpl })
  } catch (error) {
    stderr(`[dist-tag-guard] failed: ${errorMessage(error)}`)
    return 1
  }

  const decision = evaluateDistTagGuard(currentVersion, candidateVersion)
  if (!decision.allowed) {
    stderr(`[dist-tag-guard] rejected (${decision.reason}): ${decision.error}`)
    return 1
  }

  stdout(
    `[dist-tag-guard] ${channel}: ${currentVersion ?? '(none)'} -> ${candidateVersion} (${decision.reason}); publish allowed`,
  )
  return 0
}

function readPackageName() {
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  if (
    manifest === null ||
    typeof manifest !== 'object' ||
    typeof manifest.name !== 'string' ||
    manifest.name.length === 0
  ) {
    throw new Error('package.json 缺少有效的 name')
  }
  return manifest.name
}

async function main(args = process.argv.slice(2)) {
  if (args.length !== 2) {
    console.error(`[dist-tag-guard] rejected (usage): ${USAGE}`)
    return 1
  }

  const [channel, candidateVersion] = args
  let packageName
  try {
    packageName = readPackageName()
  } catch (error) {
    console.error(`[dist-tag-guard] failed: ${errorMessage(error)}`)
    return 1
  }
  return runDistTagGuard({ channel, candidateVersion, packageName })
}

const invokedDirectly =
  process.argv[1] !== undefined &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url

if (invokedDirectly) {
  process.exitCode = await main()
}
