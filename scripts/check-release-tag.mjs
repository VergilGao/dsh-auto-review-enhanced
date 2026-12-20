import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

// 与 SemVer 一致的数值段和 prerelease 标识符：数值不得有前导零，标识符只允许 ASCII
// 字母、数字和连字符。标签规则刻意不接受 build metadata（+...）。
const numeric = '0|[1-9]\\d*'
const prereleaseIdentifier = `(?:${numeric}|\\d*[A-Za-z-][0-9A-Za-z-]*)`
const releaseTagPattern = new RegExp(
  `^v(?<major>${numeric})\\.(?<minor>${numeric})\\.(?<patch>${numeric})` +
    `(?:-(?<prerelease>${prereleaseIdentifier}(?:\\.${prereleaseIdentifier})*))?$`,
)

const scriptPath = fileURLToPath(import.meta.url)
const manifestPath = path.resolve(path.dirname(scriptPath), '..', 'package.json')

/**
 * 判断发布标签是否合法并与 package.json.version 完全一致。
 * 稳定版走 latest，带 prerelease 的版本只走 next。
 *
 * @param {string} tag 例如 v0.0.1 或 v0.0.2-rc.1
 * @param {string} manifestVersion package.json 中的 version（不带前导 v）
 * @returns {{ channel: 'latest' | 'next', version: string } | { error: string }}
 */
export function classifyReleaseTag(tag, manifestVersion) {
  if (typeof tag !== 'string' || tag.length === 0) {
    return { error: '缺少发布标签' }
  }
  if (typeof manifestVersion !== 'string' || manifestVersion.length === 0) {
    return { error: 'package.json 缺少有效的 version' }
  }

  const match = releaseTagPattern.exec(tag)
  if (match === null) {
    return {
      error: `标签 ${JSON.stringify(tag)} 不符合 vMAJOR.MINOR.PATCH[-prerelease]`,
    }
  }

  const version = tag.slice(1)
  if (version !== manifestVersion) {
    return {
      error: `标签版本 ${version} 与 package.json.version ${manifestVersion} 不一致`,
    }
  }

  return {
    channel: match.groups?.prerelease === undefined ? 'latest' : 'next',
    version,
  }
}

function readManifestVersion() {
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  if (
    manifest === null ||
    typeof manifest !== 'object' ||
    typeof manifest.version !== 'string' ||
    manifest.version.length === 0
  ) {
    throw new Error('package.json 缺少有效的 version')
  }
  return manifest.version
}

function reject(message) {
  console.error(`[release-tag] rejected: ${message}`)
  process.exitCode = 1
}

function main(args = process.argv.slice(2), env = process.env) {
  if (args.length > 1) {
    reject('用法：node scripts/check-release-tag.mjs [vMAJOR.MINOR.PATCH[-prerelease]]')
    return
  }

  const tag = args[0] ?? env.GITHUB_REF_NAME
  if (tag === undefined || tag.length === 0) {
    reject('缺少标签：传入参数或设置 GITHUB_REF_NAME')
    return
  }

  let manifestVersion
  try {
    manifestVersion = readManifestVersion()
  } catch (error) {
    reject(error instanceof Error ? error.message : String(error))
    return
  }

  const result = classifyReleaseTag(tag, manifestVersion)
  if ('error' in result) {
    reject(result.error)
    return
  }

  // 工作流把 stdout 追加到 $GITHUB_OUTPUT；成功时只输出 key=value 行，错误只走 stderr。
  console.log(`channel=${result.channel}`)
  console.log(`version=${result.version}`)
}

const invokedDirectly =
  process.argv[1] !== undefined &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url

if (invokedDirectly) main()
