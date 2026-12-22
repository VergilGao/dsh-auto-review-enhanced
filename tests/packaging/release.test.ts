import { spawnSync } from 'node:child_process'
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'

interface PackageManifest {
  readonly name: string
  readonly version: string
}

type ReleaseChannel = 'latest' | 'next'

type ReleaseClassification =
  | { readonly channel: ReleaseChannel; readonly version: string }
  | { readonly error: string }

interface ReleaseTagModule {
  readonly classifyReleaseTag: (tag: string, manifestVersion: string) => ReleaseClassification
}

interface DistTagGuardDecision {
  readonly allowed: boolean
  readonly reason: string
  readonly current: string | null
  readonly error?: string
}

interface RegistryResponse {
  readonly status: number
  readonly ok: boolean
  json(): Promise<unknown>
}

interface FetchCallOptions {
  readonly headers?: Record<string, string>
  readonly signal?: AbortSignal
}

type RegistryFetch = (url: string, init?: FetchCallOptions) => Promise<RegistryResponse>

interface DistTagGuardRunOptions {
  readonly channel: string
  readonly candidateVersion: string
  readonly packageName: string
  readonly fetchImpl?: RegistryFetch
  readonly stdout?: (line: string) => void
  readonly stderr?: (line: string) => void
}

interface DistTagGuardModule {
  readonly compareSemver: (left: string, right: string) => number
  readonly evaluateDistTagGuard: (
    currentVersion: string | null | undefined,
    candidateVersion: string,
  ) => DistTagGuardDecision
  readonly runDistTagGuard: (options: DistTagGuardRunOptions) => Promise<number>
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const tagScriptPath = path.join(repoRoot, 'scripts', 'check-release-tag.mjs')
const distTagScriptPath = path.join(repoRoot, 'scripts', 'check-dist-tag.mjs')

function readText(relativePath: string): string {
  const file = path.join(repoRoot, relativePath)
  return existsSync(file) ? readFileSync(file, 'utf8') : ''
}

function outputLines(output: string): string[] {
  return output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
}

interface CapturedResult {
  readonly error: Error | undefined
  readonly status: number | null
  readonly stdout: string
  readonly stderr: string
}

/**
 * 用临时文件而不是管道捕获子进程输出：限制性 Windows 沙箱会拒绝为 spawnSync 建管道，
 * 文件重定向在本地与 GitHub Actions 上行为一致。
 */
function runNodeCaptured(
  script: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): CapturedResult {
  const captureDir = mkdtempSync(path.join(tmpdir(), 'dsh-auto-review-release-output-'))
  const stdoutPath = path.join(captureDir, 'stdout.txt')
  const stderrPath = path.join(captureDir, 'stderr.txt')
  try {
    const stdoutFd = openSync(stdoutPath, 'w')
    const stderrFd = openSync(stderrPath, 'w')
    let result: ReturnType<typeof spawnSync>
    try {
      result = spawnSync(process.execPath, [script, ...args], {
        cwd: repoRoot,
        env,
        stdio: ['ignore', stdoutFd, stderrFd],
      })
    } finally {
      closeSync(stdoutFd)
      closeSync(stderrFd)
    }
    return {
      error: result.error,
      status: result.status,
      stdout: readFileSync(stdoutPath, 'utf8'),
      stderr: readFileSync(stderrPath, 'utf8'),
    }
  } finally {
    rmSync(captureDir, { recursive: true, force: true })
  }
}

/** 只取列 0 的顶层键及其缩进内容，避免把注释或嵌套的同名键当成 workflow 顶层配置。 */
function topLevelBlock(source: string, key: string): string {
  const lines = source.replaceAll('\r\n', '\n').split('\n')
  const start = lines.findIndex((line) => line.startsWith(`${key}:`))
  if (start < 0) return ''
  const block: string[] = []
  for (let index = start; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    if (index > start && line.length > 0 && !/^\s/.test(line)) break
    block.push(line)
  }
  return block.join('\n')
}

function permissionEntries(source: string): string[] {
  return topLevelBlock(source, 'permissions')
    .split('\n')
    .slice(1)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'))
}

function eventNames(source: string): string[] {
  return topLevelBlock(source, 'on')
    .split('\n')
    .slice(1)
    .filter((line) => /^  [A-Za-z_]/.test(line))
    .map((line) => line.trim().replace(/:.*$/, ''))
}

function expectInOrder(source: string, needles: readonly string[]): void {
  let previous = -1
  for (const needle of needles) {
    const index = source.indexOf(needle)
    expect(index, `missing workflow step: ${needle}`).toBeGreaterThan(previous)
    previous = index
  }
}

function classifyForTest(tag: string, manifestVersion: string): ReleaseClassification {
  return releaseTagModule.classifyReleaseTag(tag, manifestVersion)
}

let releaseTagModule: ReleaseTagModule

const manifest = JSON.parse(readText('package.json')) as PackageManifest
const channelForVersion = (version: string): ReleaseChannel =>
  version.includes('-') ? 'next' : 'latest'

describe('release tag classification', () => {
  beforeAll(async () => {
    // 纯 ESM 脚本没有类型声明；测试只需按公开接口消费它。
    releaseTagModule = (await import(pathToFileURL(tagScriptPath).href)) as ReleaseTagModule
  })

  const accepted: readonly (readonly [string, string, ReleaseChannel, string])[] = [
    ['v0.0.1', '0.0.1', 'latest', '0.0.1'],
    ['v1.2.3', '1.2.3', 'latest', '1.2.3'],
    ['v10.20.30', '10.20.30', 'latest', '10.20.30'],
    ['v0.0.2-rc.1', '0.0.2-rc.1', 'next', '0.0.2-rc.1'],
    ['v0.0.2-beta.1', '0.0.2-beta.1', 'next', '0.0.2-beta.1'],
    ['v2.0.0-alpha', '2.0.0-alpha', 'next', '2.0.0-alpha'],
    ['v1.2.3-0', '1.2.3-0', 'next', '1.2.3-0'],
    ['v1.2.3-alpha.0.1', '1.2.3-alpha.0.1', 'next', '1.2.3-alpha.0.1'],
    ['v1.2.3-x.01a', '1.2.3-x.01a', 'next', '1.2.3-x.01a'],
  ]

  for (const [tag, manifestVersion, channel, version] of accepted) {
    it(`accepts ${tag} for manifest ${manifestVersion} as ${channel}`, () => {
      expect(classifyForTest(tag, manifestVersion)).toEqual({ channel, version })
    })
  }

  const rejected: readonly (readonly [string, string])[] = [
    // 标签版本必须与 manifest 完全一致，包括是否存在 prerelease。
    ['v0.0.1', '0.0.2'],
    ['v0.0.2', '0.0.1'],
    ['v0.0.3', '0.0.2'],
    ['v0.0.2-rc.1', '0.0.2'],
    ['v0.0.2', '0.0.2-rc.1'],
    ['v0.0.2-rc.2', '0.0.2-rc.1'],
    ['v0.0.1', 'v0.0.1'],
    // 只接受带小写 v 的 MAJOR.MINOR.PATCH，不允许缺段、前缀、空白或额外后缀。
    ['', '0.0.1'],
    ['v0.0.1 ', '0.0.1'],
    [' v0.0.1', '0.0.1'],
    ['0.0.1', '0.0.1'],
    ['V0.0.1', '0.0.1'],
    ['vv0.0.1', '0.0.1'],
    ['v1', '1.0.0'],
    ['v1.2', '1.2.0'],
    ['v1.2.3.4', '1.2.3.4'],
    ['v1.2.3foo', '1.2.3foo'],
    ['v1.2.3_rc.1', '1.2.3_rc.1'],
    ['v1.2.3-rc/1', '1.2.3-rc/1'],
    ['v1.2.3-rc 1', '1.2.3-rc 1'],
    ['v1.2.3-rc.1\n', '1.2.3-rc.1'],
    ['v1.2.3-rc.1\nignored', '1.2.3-rc.1\nignored'],
    // 标签规则不包含 build metadata。
    ['v1.2.3+build.5', '1.2.3+build.5'],
    ['v1.2.3-rc.1+build.5', '1.2.3-rc.1+build.5'],
    // SemVer 数字段与数字 prerelease 标识符不得有前导零。
    ['v01.2.3', '01.2.3'],
    ['v1.02.3', '1.02.3'],
    ['v1.2.03', '1.2.03'],
    ['v1.2.3-01', '1.2.3-01'],
    ['v1.2.3-alpha.01', '1.2.3-alpha.01'],
    ['v1.2.3-00.alpha', '1.2.3-00.alpha'],
    // prerelease 以点分隔且每个标识符非空、只含 ASCII 字母数字和连字符。
    ['v1.2.3-', '1.2.3-'],
    ['v1.2.3-rc.', '1.2.3-rc.'],
    ['v1.2.3-.rc', '1.2.3-.rc'],
    ['v1.2.3-rc..1', '1.2.3-rc..1'],
    ['v1.2.3-rc.ä', '1.2.3-rc.ä'],
  ]

  for (const [tag, manifestVersion] of rejected) {
    it(`rejects ${JSON.stringify(tag)} for manifest ${JSON.stringify(manifestVersion)}`, () => {
      expect(classifyForTest(tag, manifestVersion)).toEqual({ error: expect.any(String) })
    })
  }
})

describe('release tag CLI', () => {
  function runTagScript(args: readonly string[], env: NodeJS.ProcessEnv): CapturedResult {
    return runNodeCaptured(tagScriptPath, args, env)
  }

  function envWithoutRef(): NodeJS.ProcessEnv {
    const env = { ...process.env }
    delete env.GITHUB_REF_NAME
    return env
  }

  it('prefers the argv tag over GITHUB_REF_NAME and emits GitHub output keys only on stdout', () => {
    const tag = `v${manifest.version}`
    const result = runTagScript([tag], { ...process.env, GITHUB_REF_NAME: 'v999.999.999' })
    expect(result.error).toBeUndefined()
    expect(result.status).toBe(0)
    expect(outputLines(result.stdout)).toEqual([
      `channel=${channelForVersion(manifest.version)}`,
      `version=${manifest.version}`,
    ])
    expect(result.stderr).toBe('')
  })

  it('reads GITHUB_REF_NAME when no tag argument is passed', () => {
    const result = runTagScript([], {
      ...process.env,
      GITHUB_REF_NAME: `v${manifest.version}`,
    })
    expect(result.error).toBeUndefined()
    expect(result.status).toBe(0)
    expect(outputLines(result.stdout)).toEqual([
      `channel=${channelForVersion(manifest.version)}`,
      `version=${manifest.version}`,
    ])
    expect(result.stderr).toBe('')
  })

  it('reads the manifest beside the script and maps a prerelease to next', () => {
    const fixtureRoot = mkdtempSync(path.join(tmpdir(), 'dsh-auto-review-release-cli-'))
    try {
      const fixtureScript = path.join(fixtureRoot, 'scripts', 'check-release-tag.mjs')
      mkdirSync(path.dirname(fixtureScript), { recursive: true })
      copyFileSync(tagScriptPath, fixtureScript)
      writeFileSync(
        path.join(fixtureRoot, 'package.json'),
        JSON.stringify({ name: '@vergilgao/dsh-auto-review-enhanced', version: '0.0.2-rc.1' }),
      )
      const result = runNodeCaptured(fixtureScript, [], {
        ...process.env,
        GITHUB_REF_NAME: 'v0.0.2-rc.1',
      })
      expect(result.error).toBeUndefined()
      expect(result.status, result.stderr).toBe(0)
      expect(outputLines(result.stdout)).toEqual(['channel=next', 'version=0.0.2-rc.1'])
      expect(result.stderr).toBe('')
    } finally {
      rmSync(fixtureRoot, { recursive: true, force: true })
    }
  })

  it('rejects a malformed tag with a nonzero exit and no partial GitHub output', () => {
    const result = runTagScript(['v1'], { ...process.env, GITHUB_REF_NAME: `v${manifest.version}` })
    expect(result.error).toBeUndefined()
    expect(result.status).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain('[release-tag]')
  })

  it('rejects a valid tag whose version differs from package.json', () => {
    const result = runTagScript(['v999.999.999'], process.env)
    expect(result.error).toBeUndefined()
    expect(result.status).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain('[release-tag]')
  })

  it('rejects missing input and extra positional arguments', () => {
    const missing = runTagScript([], envWithoutRef())
    expect(missing.status).toBe(1)
    expect(missing.stdout).toBe('')
    expect(missing.stderr).toContain('[release-tag]')

    const extra = runTagScript([`v${manifest.version}`, 'ignored'], process.env)
    expect(extra.status).toBe(1)
    expect(extra.stdout).toBe('')
    expect(extra.stderr).toContain('[release-tag]')
  })
})

describe('dist-tag monotonic guard', () => {
  let guard: DistTagGuardModule

  beforeAll(async () => {
    guard = (await import(pathToFileURL(distTagScriptPath).href)) as DistTagGuardModule
  })

  function registryResponse(status: number, body: unknown): RegistryResponse {
    return {
      status,
      ok: status >= 200 && status < 300,
      json: async () => body,
    }
  }

  interface FetchCall {
    readonly url: string
    readonly init: FetchCallOptions | undefined
  }

  function recordingFetch(handler: RegistryFetch): {
    calls: FetchCall[]
    fetchImpl: RegistryFetch
  } {
    const calls: FetchCall[] = []
    const fetchImpl: RegistryFetch = async (url, init) => {
      calls.push({ url, init })
      return handler(url, init)
    }
    return { calls, fetchImpl }
  }

  interface GuardInvocation {
    channel?: string
    candidateVersion?: string
    fetchImpl: RegistryFetch
  }

  async function invokeGuard({
    channel = 'latest',
    candidateVersion = '0.0.2',
    fetchImpl,
  }: GuardInvocation): Promise<{ code: number; stdout: string[]; stderr: string[] }> {
    const stdout: string[] = []
    const stderr: string[] = []
    const code = await guard.runDistTagGuard({
      channel,
      candidateVersion,
      packageName: manifest.name,
      fetchImpl,
      stdout: (line) => stdout.push(line),
      stderr: (line) => stderr.push(line),
    })
    return { code, stdout, stderr }
  }

  it('orders stable and prerelease versions by SemVer precedence', () => {
    const ascending = [
      '1.0.0-1',
      '1.0.0-alpha',
      '1.0.0-alpha.0',
      '1.0.0-alpha.1',
      '1.0.0-alpha.beta',
      '1.0.0-beta',
      '1.0.0-beta.2',
      '1.0.0-beta.11',
      '1.0.0-rc.1',
      '1.0.0',
      '1.0.1',
      '1.1.0',
      '2.0.0',
      '10.0.0',
    ]
    for (const left of ascending) {
      for (const right of ascending) {
        const expected = ascending.indexOf(left) === ascending.indexOf(right)
          ? 0
          : ascending.indexOf(left) < ascending.indexOf(right)
            ? -1
            : 1
        expect(guard.compareSemver(left, right), `${left} vs ${right}`).toBe(expected)
      }
    }
  })

  it('ignores build metadata and compares large numeric identifiers without precision loss', () => {
    expect(guard.compareSemver('1.0.0+build.1', '1.0.0+build.2')).toBe(0)
    expect(guard.compareSemver('1.0.0-rc.1+build.01', '1.0.0-rc.1')).toBe(0)
    expect(guard.compareSemver('1.0.0-rc.1', '1.0.0-rc.1+other')).toBe(0)
    expect(guard.compareSemver('9007199254740993.0.0', '9007199254740992.0.0')).toBe(1)
    expect(
      guard.compareSemver('1.0.0-9007199254740993', '1.0.0-9007199254740992'),
    ).toBe(1)
  })

  const invalidVersions = [
    '',
    'v1.0.0',
    '1.0',
    '1.0.0.0',
    '01.0.0',
    '1.02.0',
    '1.0.03',
    '1.0.0-01',
    '1.0.0-alpha..1',
    '1.0.0-',
    '1.0.0+',
    '1.0.0+build..1',
    '1.0.0-ä',
    ' 1.0.0',
    '1.0.0 ',
    '1.0.0\n',
    '1.0.0_rc',
  ]
  for (const invalid of invalidVersions) {
    it(`rejects invalid SemVer ${JSON.stringify(invalid)}`, () => {
      expect(() => guard.compareSemver(invalid, '1.0.0')).toThrow()
      expect(() => guard.compareSemver('1.0.0', invalid)).toThrow()
    })
  }

  const allowedCases: readonly (readonly [string | null | undefined, string, string])[] = [
    [null, '0.0.1', 'missing-current'],
    [undefined, '0.0.1', 'missing-current'],
    ['0.0.1', '0.0.2', 'newer'],
    ['0.0.9', '1.0.0', 'newer'],
    ['1.0.0-rc.1', '1.0.0', 'newer'],
    ['0.0.2-rc.1', '0.0.2-rc.2', 'newer'],
    ['0.0.2-rc.2', '0.0.2-rc.10', 'newer'],
    ['0.0.2-beta.1', '0.0.2-rc.1', 'newer'],
    ['1.0.0-alpha', '1.0.0-alpha.0', 'newer'],
  ]
  for (const [currentVersion, candidateVersion, reason] of allowedCases) {
    it(`allows ${String(candidateVersion)} after ${String(currentVersion)}`, () => {
      expect(guard.evaluateDistTagGuard(currentVersion, candidateVersion)).toEqual({
        allowed: true,
        reason,
        current: currentVersion ?? null,
      })
    })
  }

  const deniedCases: readonly (readonly [string, string, 'older' | 'equal'])[] = [
    ['0.0.1', '0.0.1', 'equal'],
    ['1.0.0+build.1', '1.0.0', 'equal'],
    ['0.0.2', '0.0.1', 'older'],
    ['1.0.0', '1.0.0-rc.1', 'older'],
    ['1.0.0', '0.0.9', 'older'],
    ['0.0.3-rc.1', '0.0.2-rc.2', 'older'],
    ['0.0.2-rc.2', '0.0.2-rc.1', 'older'],
    ['0.0.2-rc.10', '0.0.2-rc.2', 'older'],
    ['0.0.2-rc.1', '0.0.2-beta.1', 'older'],
  ]
  for (const [currentVersion, candidateVersion, reason] of deniedCases) {
    it(`refuses ${candidateVersion} when the current version is ${currentVersion}`, () => {
      const decision = guard.evaluateDistTagGuard(currentVersion, candidateVersion)
      expect(decision).toMatchObject({
        allowed: false,
        reason,
        current: currentVersion,
        error: expect.any(String),
      })
    })
  }

  const invalidCases: readonly (readonly [string | null, string, string])[] = [
    [null, 'v0.0.1', 'invalid-candidate'],
    ['0.0.1', '01.0.0', 'invalid-candidate'],
    ['0.0.1', '', 'invalid-candidate'],
    ['not-semver', '0.0.2', 'invalid-current'],
    ['1.0.0-01', '0.0.2', 'invalid-current'],
  ]
  for (const [currentVersion, candidateVersion, reason] of invalidCases) {
    it(`rejects ${JSON.stringify(candidateVersion)} against ${JSON.stringify(currentVersion)} as ${reason}`, () => {
      const decision = guard.evaluateDistTagGuard(currentVersion, candidateVersion)
      expect(decision).toMatchObject({
        allowed: false,
        reason,
        current: currentVersion,
        error: expect.any(String),
      })
    })
  }

  it('allows a first publish when the registry returns 404 and reads scoped package metadata', async () => {
    const { calls, fetchImpl } = recordingFetch(async () =>
      registryResponse(404, { error: 'Not found' }),
    )
    const result = await invokeGuard({ fetchImpl })
    expect(result.code).toBe(0)
    expect(result.stderr).toEqual([])
    expect(result.stdout.join('\n')).toContain('(none) -> 0.0.2')
    expect(result.stdout.join('\n')).toContain('publish allowed')
    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe(
      `https://registry.npmjs.org/${manifest.name.replace('/', '%2f')}`,
    )
    expect(calls[0]?.init?.headers?.accept).toBe('application/json')
    expect(calls[0]?.init?.signal).toBeInstanceOf(AbortSignal)
  })

  it('allows advancing latest and prerelease next from the live registry dist-tags', async () => {
    const body = { 'dist-tags': { latest: '0.0.1', next: '0.0.2-rc.1' } }
    const latest = recordingFetch(async () => registryResponse(200, body))
    const latestResult = await invokeGuard({
      fetchImpl: latest.fetchImpl,
      channel: 'latest',
      candidateVersion: '0.0.2',
    })
    expect(latestResult.code, latestResult.stderr.join('\n')).toBe(0)
    expect(latestResult.stdout.join('\n')).toContain('latest: 0.0.1 -> 0.0.2')
    expect(latestResult.stderr).toEqual([])
    expect(latest.calls).toHaveLength(1)

    const next = recordingFetch(async () => registryResponse(200, body))
    const nextResult = await invokeGuard({
      fetchImpl: next.fetchImpl,
      channel: 'next',
      candidateVersion: '0.0.2-rc.2',
    })
    expect(nextResult.code, nextResult.stderr.join('\n')).toBe(0)
    expect(nextResult.stdout.join('\n')).toContain('next: 0.0.2-rc.1 -> 0.0.2-rc.2')
    expect(nextResult.stderr).toEqual([])
    expect(next.calls).toHaveLength(1)
  })

  it('allows the first publish to one channel even when the other channel has a newer version', async () => {
    const noNext = recordingFetch(async () =>
      registryResponse(200, { 'dist-tags': { latest: '9.9.9' } }),
    )
    const firstNext = await invokeGuard({
      fetchImpl: noNext.fetchImpl,
      channel: 'next',
      candidateVersion: '0.0.1-rc.1',
    })
    expect(firstNext.code, firstNext.stderr.join('\n')).toBe(0)
    expect(firstNext.stdout.join('\n')).toContain('next: (none) -> 0.0.1-rc.1')

    const noLatest = recordingFetch(async () =>
      registryResponse(200, { 'dist-tags': { next: '9.9.9-rc.1' } }),
    )
    const firstLatest = await invokeGuard({
      fetchImpl: noLatest.fetchImpl,
      channel: 'latest',
      candidateVersion: '0.0.1',
    })
    expect(firstLatest.code, firstLatest.stderr.join('\n')).toBe(0)
    expect(firstLatest.stdout.join('\n')).toContain('latest: (none) -> 0.0.1')

    const noTags = recordingFetch(async () => registryResponse(200, {}))
    const noTagsResult = await invokeGuard({ fetchImpl: noTags.fetchImpl })
    expect(noTagsResult.code, noTagsResult.stderr.join('\n')).toBe(0)
  })

  it('refuses older and equal versions without printing a publish-allowed line', async () => {
    const cases = [
      { current: '0.0.3', candidate: '0.0.2', reason: 'older' },
      { current: '0.0.2', candidate: '0.0.2', reason: 'equal' },
      { current: '1.0.0', candidate: '1.0.0-rc.1', reason: 'older' },
      { current: '0.0.2-rc.10', candidate: '0.0.2-rc.2', reason: 'older' },
    ]
    for (const { current, candidate, reason } of cases) {
      const recorder = recordingFetch(async () =>
        registryResponse(200, { 'dist-tags': { latest: current, next: current } }),
      )
      const result = await invokeGuard({
        fetchImpl: recorder.fetchImpl,
        candidateVersion: candidate,
      })
      expect(result.code, `${current} vs ${candidate}`).toBe(1)
      expect(result.stdout).toEqual([])
      expect(result.stderr.join('\n')).toContain(`[dist-tag-guard] rejected (${reason})`)
      expect(recorder.calls).toHaveLength(1)
    }

    const prereleaseRecorder = recordingFetch(async () =>
      registryResponse(200, {
        'dist-tags': { latest: '0.0.1', next: '0.0.2-rc.10' },
      }),
    )
    const prereleaseResult = await invokeGuard({
      fetchImpl: prereleaseRecorder.fetchImpl,
      channel: 'next',
      candidateVersion: '0.0.2-rc.2',
    })
    expect(prereleaseResult.code).toBe(1)
    expect(prereleaseResult.stdout).toEqual([])
    expect(prereleaseResult.stderr.join('\n')).toContain('[dist-tag-guard] rejected (older)')
  })

  it('fails closed on non-404 HTTP errors, network failures and invalid JSON', async () => {
    for (const status of [401, 403, 429, 500, 503]) {
      const recorder = recordingFetch(async () => registryResponse(status, { error: 'denied' }))
      const result = await invokeGuard({ fetchImpl: recorder.fetchImpl })
      expect(result.code, `HTTP ${status}`).toBe(1)
      expect(result.stdout).toEqual([])
      expect(result.stderr.join('\n')).toContain('[dist-tag-guard] failed')
      expect(result.stderr.join('\n')).toContain(String(status))
    }

    const network = recordingFetch(async () => {
      throw new Error('socket hang up')
    })
    const networkResult = await invokeGuard({ fetchImpl: network.fetchImpl })
    expect(networkResult.code).toBe(1)
    expect(networkResult.stdout).toEqual([])
    expect(networkResult.stderr.join('\n')).toContain('socket hang up')

    const badJson = recordingFetch(async () => ({
      status: 200,
      ok: true,
      json: async () => {
        throw new SyntaxError('Unexpected token')
      },
    }))
    const badJsonResult = await invokeGuard({ fetchImpl: badJson.fetchImpl })
    expect(badJsonResult.code).toBe(1)
    expect(badJsonResult.stdout).toEqual([])
    expect(badJsonResult.stderr.join('\n')).toContain('[dist-tag-guard] failed')
  })

  it('fails closed on malformed registry metadata', async () => {
    const malformedBodies: unknown[] = [
      null,
      [],
      'not-an-object',
      { 'dist-tags': 'latest' },
      { 'dist-tags': [] },
      { 'dist-tags': { latest: 123 } },
      { 'dist-tags': { latest: null } },
    ]
    for (const body of malformedBodies) {
      const recorder = recordingFetch(async () => registryResponse(200, body))
      const result = await invokeGuard({ fetchImpl: recorder.fetchImpl })
      expect(result.code, JSON.stringify(body)).toBe(1)
      expect(result.stdout).toEqual([])
      expect(result.stderr.join('\n')).toContain('[dist-tag-guard] failed')
    }
  })

  it('rejects an invalid channel or candidate before making any registry request', async () => {
    const recorder = recordingFetch(async () => registryResponse(200, {}))
    const badChannel = await invokeGuard({ fetchImpl: recorder.fetchImpl, channel: 'beta' })
    expect(badChannel.code).toBe(1)
    expect(badChannel.stdout).toEqual([])
    expect(badChannel.stderr.join('\n')).toContain('[dist-tag-guard] rejected')

    const badCandidate = await invokeGuard({
      fetchImpl: recorder.fetchImpl,
      candidateVersion: 'v0.0.2',
    })
    expect(badCandidate.code).toBe(1)
    expect(badCandidate.stdout).toEqual([])
    expect(badCandidate.stderr.join('\n')).toContain('[dist-tag-guard] rejected')
    expect(recorder.calls).toEqual([])
  })

  it('CLI entrypoint rejects missing or malformed arguments without registry access', () => {
    const invalidArguments: readonly (readonly string[])[] = [
      [],
      ['latest'],
      ['latest', '0.0.2', 'extra'],
      ['beta', '0.0.2'],
      ['latest', 'v0.0.2'],
      ['next', '01.0.0'],
    ]
    for (const args of invalidArguments) {
      const result = runNodeCaptured(distTagScriptPath, args, process.env)
      expect(result.error, JSON.stringify(args)).toBeUndefined()
      expect(result.status, JSON.stringify(args)).toBe(1)
      expect(result.stdout).toBe('')
      expect(result.stderr).toContain('[dist-tag-guard]')
    }
  })
})

describe('CI workflow', () => {
  const ci = readText('.github/workflows/ci.yml')

  it('runs on pull requests and pushes to the default branches with read-only permissions', () => {
    expect(ci).not.toBe('')
    expect(eventNames(ci)).toEqual(['pull_request', 'push'])
    const triggers = topLevelBlock(ci, 'on')
    expect(triggers).toMatch(/^  pull_request:\s*$/m)
    expect(triggers).toMatch(/^  push:\s*$/m)
    expect(triggers).toMatch(/^    branches:\s*$/m)
    expect(triggers).toMatch(/^      - master\s*$/m)
    expect(triggers).toMatch(/^      - main\s*$/m)
    expect(triggers).not.toContain('tags:')
    expect(permissionEntries(ci)).toEqual(['contents: read'])
    expect(ci.match(/^permissions:/gm)).toHaveLength(1)
  })

  it('installs from the lockfile and runs the same checks, build and pack check locally', () => {
    expect(ci).toMatch(/^  verify:\s*$/m)
    expect(ci).toMatch(/^\s+runs-on: ubuntu-latest$/m)
    expect(ci).toMatch(/^\s+uses: actions\/checkout@v7$/m)
    expect(ci).toMatch(/^\s+uses: actions\/setup-node@v7$/m)
    expect(ci).toContain("node-version: '24.22.3'")
    expect(ci).toMatch(/^\s+cache: npm$/m)
    expectInOrder(ci, [
      'uses: actions/checkout@v7',
      'uses: actions/setup-node@v7',
      'run: npm ci',
      'run: npm run check',
      'run: npm run build',
      'run: npm run pack:check',
    ])
    expect(ci).toMatch(/^\s+persist-credentials: false$/m)
    expect(ci).toMatch(/^concurrency:\s*$/m)
  })

  it('never publishes, requests OIDC, writes the repository or reads secrets', () => {
    expect(ci).not.toMatch(/\bnpm\s+publish\b/)
    expect(ci).not.toMatch(/\bsecrets\b/)
    expect(ci).not.toMatch(/\b(?:NODE_AUTH_TOKEN|NPM_TOKEN|NPM_AUTH_TOKEN)\b/)
    expect(ci).not.toMatch(/\bid-token\s*:/)
    expect(ci).not.toMatch(/:\s*write\s*$/m)
    expect(ci).not.toMatch(/\bgit\s+(?:push|tag|commit|add)\b/)
    expect(ci).not.toMatch(/\bworkflow_dispatch\b/)
  })
})

describe('publish workflow', () => {
  const publish = readText('.github/workflows/publish.yml')

  it('is triggered only by pushed v* tags', () => {
    expect(publish).not.toBe('')
    expect(eventNames(publish)).toEqual(['push'])
    const triggers = topLevelBlock(publish, 'on')
    expect(triggers).toMatch(/^  push:\s*$/m)
    expect(triggers).toMatch(/^    tags:\s*$/m)
    expect(triggers).toMatch(/^      - ['"]?v\*['"]?\s*$/m)
    expect(triggers).not.toContain('branches:')
    expect(triggers).not.toContain('pull_request')
    expect(triggers).not.toContain('workflow_dispatch')
  })

  it('grants only contents: read and id-token: write and never reads token secrets', () => {
    expect(permissionEntries(publish).sort()).toEqual(['contents: read', 'id-token: write'])
    expect(publish.match(/^permissions:/gm)).toHaveLength(1)
    expect(publish).not.toMatch(/^[ \t]+permissions:/m)
    expect(publish).not.toMatch(/\bsecrets\b/)
    expect(publish).not.toMatch(/\b(?:NODE_AUTH_TOKEN|NPM_TOKEN|NPM_AUTH_TOKEN|NPM_ID_TOKEN)\b/)
    expect(publish).not.toContain('setup-token')
    expect(publish).not.toMatch(/npm\s+config\s+set\b/)
  })

  it('uses one constant repository-wide concurrency group for every distinct tag ref', () => {
    const concurrency = topLevelBlock(publish, 'concurrency')
    expect(concurrency).toMatch(/^  group: publish-npm$/m)
    expect(concurrency).toMatch(/^\s+cancel-in-progress: false$/m)
    expect(concurrency.match(/^\s+group:/gm)).toHaveLength(1)
    // 组名必须是常量：不能按 github.ref、tag 或任何表达式区分，否则不同 tag 可以并发发布。
    expect(concurrency).not.toMatch(/\$\{\{/)
    expect(concurrency).not.toContain('github.ref')
    expect(concurrency).not.toContain('github.ref_name')
    expect(concurrency).not.toContain('github.head_ref')
  })

  it('checks out the triggering tag without persisted credentials on ubuntu-latest', () => {
    expect(publish).toMatch(/^\s+runs-on: ubuntu-latest$/m)
    expect(publish).toMatch(/^\s+uses: actions\/checkout@v7$/m)
    expect(publish).toContain('ref: ${{ github.ref }}')
    expect(publish).toMatch(/^\s+persist-credentials: false$/m)
  })

  it('uses the supported Node.js version, npm registry and an npm CLI that supports OIDC', () => {
    expect(publish).toContain("node-version: '24.22.3'")
    expect(publish).toContain("registry-url: 'https://registry.npmjs.org'")
    expect(publish).toMatch(/^\s+package-manager-cache: false$/m)
    expect(publish).not.toMatch(/^\s+cache: npm$/m)

    const pin = /run: npm install --global npm@(\d+)\.(\d+)\.(\d+)/.exec(publish)
    expect(pin, 'pinned npm CLI').not.toBeNull()
    if (pin === null) throw new Error('publish workflow does not pin the npm CLI')
    const [major, minor, patch] = pin.slice(1, 4).map(Number)
    // npm 11.21.0 是显式 trusted publishing 暂存发布（npm stage publish）的最低版本。
    const version = (major ?? 0) * 1_000_000 + (minor ?? 0) * 1_000 + (patch ?? 0)
    expect(version).toBeGreaterThanOrEqual(11_021_000)
  })

  it('validates the tag before installing dependencies and runs CI-equivalent checks before publish', () => {
    expect(publish).not.toBe('')
    expect(publish).toMatch(/^\s+id: release$/m)
    expect(publish).toMatch(
      /^\s+run: node scripts\/check-release-tag\.mjs "\$GITHUB_REF_NAME" >> "\$GITHUB_OUTPUT"$/m,
    )
    expect(publish).toMatch(/^\s+uses: actions\/setup-node@v7$/m)
    expect(publish).toContain('run: npm ci')
    expectInOrder(publish, [
      'uses: actions/checkout@v7',
      'uses: actions/setup-node@v7',
      'scripts/check-release-tag.mjs',
      'run: npm install --global npm@',
      'run: npm ci',
      'run: npm run check',
      'run: npm run build',
      'run: npm run pack:check -- --keep-dir "$RUNNER_TEMP/release"',
      'run: node scripts/check-dist-tag.mjs "$DIST_TAG" "$PACKAGE_VERSION"',
      'npm stage publish "$tarball" --tag "$DIST_TAG" --access public --provenance',
    ])
    expect(publish).not.toContain('--ignore-scripts')
  })

  it('queries the live dist-tag and blocks older or equal versions before the only publish step', () => {
    expect(publish).toMatch(/^\s+id: dist_tag_guard$/m)
    expect(publish).toMatch(
      /^\s+run: node scripts\/check-dist-tag\.mjs "\$DIST_TAG" "\$PACKAGE_VERSION"$/m,
    )
    expect(publish.match(/^\s+DIST_TAG: \$\{\{ steps\.release\.outputs\.channel \}\}$/gm)).toHaveLength(2)
    expect(
      publish.match(/^\s+PACKAGE_VERSION: \$\{\{ steps\.release\.outputs\.version \}\}$/gm),
    ).toHaveLength(2)
    expect(publish.match(/node scripts\/check-dist-tag\.mjs/g)).toHaveLength(1)
    expect(publish.match(/\bnpm stage publish\b/g)).toHaveLength(1)
    expect(publish).not.toMatch(/\bnpm publish\b/)

    const guardIndex = publish.indexOf('node scripts/check-dist-tag.mjs')
    const publishIndex = publish.indexOf('npm stage publish "$tarball"')
    expect(guardIndex).toBeGreaterThan(-1)
    expect(publishIndex).toBeGreaterThan(guardIndex)

    const guardLine = publish
      .split('\n')
      .find((line) => line.includes('node scripts/check-dist-tag.mjs'))
    expect(guardLine).toBeDefined()
    expect(guardLine).not.toContain('GITHUB_REF_NAME')
    expect(guardLine).not.toContain('github.ref')
    expect(guardLine).not.toContain('||')
    expect(publish).not.toContain('continue-on-error')
    expect(publish).not.toContain('|| true')
  })

  it('stages the exact verified tarball with the dynamic dist-tag, public access and provenance', () => {
    const archiveStem = manifest.name.replace(/^@/, '').replaceAll('/', '-')
    expect(publish).toContain(
      `tarball="$RUNNER_TEMP/release/${archiveStem}-\${PACKAGE_VERSION}.tgz"`,
    )
    expect(publish).toContain('test -f "$tarball"')
    expect(publish).toMatch(
      /^\s+DIST_TAG: \$\{\{ steps\.release\.outputs\.channel \}\}$/m,
    )
    expect(publish).toMatch(
      /^\s+PACKAGE_VERSION: \$\{\{ steps\.release\.outputs\.version \}\}$/m,
    )
    expect(publish).toMatch(
      /^\s+npm stage publish "\$tarball" --tag "\$DIST_TAG" --access public --provenance$/m,
    )
    expect(publish).not.toMatch(/--tag\s+['"]?(?:latest|next)\b/)
    expect(publish).not.toMatch(/\bnpm\s+publish\s+\.(?:\s|$)/)
    expect(publish).not.toMatch(/\bnpm\s+publish\s+--/)
  })

  it('does not push commits, create tags or call release APIs', () => {
    expect(publish).not.toMatch(/\bgit\s+(?:push|tag|commit|add)\b/)
    expect(publish).not.toMatch(/\bgh\s+release\b/)
    expect(publish).not.toMatch(/\bnpm\s+(?:version|dist-tag)\b/)
  })
})

describe('verified release artifact handoff', () => {
  it('keeps the verified tarball in --keep-dir and still cleans the pack temp directory', () => {
    const tempPrefix = 'dsh-auto-review-pack-check-'
    const before = readdirSync(tmpdir())
      .filter((name) => name.startsWith(tempPrefix))
      .sort()
    const keepDir = mkdtempSync(path.join(tmpdir(), 'dsh-auto-review-release-test-'))
    try {
      const result = runNodeCaptured(
        path.join(repoRoot, 'scripts', 'check-pack.mjs'),
        ['--keep-dir', keepDir],
        { ...process.env, npm_execpath: '' },
      )
      expect(result.error).toBeUndefined()
      expect(result.status, result.stderr).toBe(0)
      const archiveName = `${manifest.name.replace(/^@/, '').replaceAll('/', '-')}-${manifest.version}.tgz`
      expect(readdirSync(keepDir)).toEqual([archiveName])
      const archive = path.join(keepDir, archiveName)
      expect(existsSync(archive)).toBe(true)
      expect(statSync(archive).size).toBeGreaterThan(0)
      const after = readdirSync(tmpdir())
        .filter((name) => name.startsWith(tempPrefix))
        .sort()
      expect(after).toEqual(before)
    } finally {
      rmSync(keepDir, { recursive: true, force: true })
    }
    expect(existsSync(keepDir)).toBe(false)
  }, 120_000)
})
