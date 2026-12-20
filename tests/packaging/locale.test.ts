import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { CLIENT_LOCALE_DICTIONARIES } from '../../src/client/adapters/dsh/locale.js'
import { LOCALE_NAMESPACE } from '../../src/shared/identity.js'
import { SETTINGS_FIELDS } from '../../src/shared/settings.js'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const localeDir = path.join(repoRoot, 'locale')
const languages = ['en', 'zh'] as const
type Language = (typeof languages)[number]
type RawLocale = Record<string, unknown>
type FlatLocale = Record<string, string>

function readRawLocale(language: Language): RawLocale {
  const file = path.join(localeDir, `${language}.json`)
  if (!existsSync(file)) return {}
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as RawLocale
  } catch {
    return {}
  }
}

function uiMessages(raw: RawLocale): FlatLocale {
  const entries: Array<[string, string]> = []
  for (const [key, value] of Object.entries(raw)) {
    if (key !== 'meta' && typeof value === 'string') entries.push([key, value])
  }
  return Object.fromEntries(entries)
}

function placeholderNames(template: string): string[] {
  return [...template.matchAll(/\{(\w+)\}/g)]
    .map((match) => match[1])
    .filter((name): name is string => name !== undefined)
    .sort()
}

function sourceFiles(dir: string): string[] {
  const files: string[] = []
  if (!existsSync(dir)) return files
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) files.push(...sourceFiles(full))
    else if (/\.(?:ts|tsx)$/.test(entry.name)) files.push(full)
  }
  return files
}

const SOURCE_KEY_PATTERN =
  /['"`]((?:workspaceAutoReview|auto|permission|confirm|settings|history)\.[A-Za-z0-9_.]+)['"`]/g
const NON_LOCALE_KEYS = new Set(['settings.section'])
const TEMPLATE_PREFIXES = new Set(['confirm.full', 'confirm.workspace'])
const EVIDENCE_FIELDS = [
  'recentUserMessages',
  'recentToolCalls',
  'maxUserMessageChars',
  'maxToolCallSummaryChars',
] as const

/** 源码中通过模板拼接读取的 key（与各组件实际遍历的常量一一对应）。 */
const DYNAMIC_KEYS = [
  ...['full', 'workspace'].flatMap((kind) =>
    ['title', 'description', 'acknowledge', 'enable'].map((suffix) => `confirm.${kind}.${suffix}`),
  ),
  ...['all', 'allowed', 'denied', 'human', 'cancelled'].map((group) => `history.filter.${group}`),
  ...EVIDENCE_FIELDS.flatMap((field) => [
    `settings.${field}.label`,
    `settings.${field}.help`,
  ]),
  'settings.reviewerMaxRounds.label',
  'settings.reviewerMaxRounds.help',
]

function literalKeys(files: readonly string[]): Set<string> {
  const keys = new Set<string>()
  for (const file of files) {
    const text = readFileSync(file, 'utf8')
    for (const match of text.matchAll(SOURCE_KEY_PATTERN)) {
      const key = match[1]
      if (
        key === undefined ||
        key.endsWith('.') ||
        NON_LOCALE_KEYS.has(key) ||
        TEMPLATE_PREFIXES.has(key)
      ) {
        continue
      }
      keys.add(key)
    }
  }
  return keys
}

const rawLocales: Record<Language, RawLocale> = {
  en: readRawLocale('en'),
  zh: readRawLocale('zh'),
}
const messages: Record<Language, FlatLocale> = {
  en: uiMessages(rawLocales.en),
  zh: uiMessages(rawLocales.zh),
}

describe('locale resources', () => {
  it('ships UTF-8 JSON without BOM and current DSH meta for both languages', () => {
    for (const language of languages) {
      const file = path.join(localeDir, `${language}.json`)
      expect(existsSync(file), `locale/${language}.json`).toBe(true)
      if (!existsSync(file)) continue
      const bytes = readFileSync(file)
      expect([...bytes.subarray(0, 3)]).not.toEqual([0xef, 0xbb, 0xbf])
      const raw = JSON.parse(bytes.toString('utf8')) as RawLocale
      const meta = raw.meta
      expect(meta, `locale/${language}.json meta`).toBeTypeOf('object')
      expect(Array.isArray(meta)).toBe(false)
      const record = meta as Record<string, unknown>
      expect(typeof record.title === 'string' && record.title.trim().length > 0).toBe(true)
      expect(typeof record.description === 'string' && record.description.trim().length > 0).toBe(
        true,
      )
      const expectedDetail = language === 'en' ? 'docs/DETAIL.en.md' : 'docs/DETAIL.md'
      expect(record.detail).toBe(expectedDetail)
      expect(existsSync(path.join(repoRoot, expectedDetail))).toBe(true)
    }
  })

  it('keeps raw en/zh key sets identical, non-empty and placeholder-compatible', () => {
    const enKeys = Object.keys(messages.en).sort()
    const zhKeys = Object.keys(messages.zh).sort()
    expect(enKeys.length).toBeGreaterThan(0)
    expect(enKeys).toEqual(zhKeys)
    for (const key of enKeys) {
      expect(messages.en[key]?.trim(), `en ${key}`).toBeTruthy()
      expect(messages.zh[key]?.trim(), `zh ${key}`).toBeTruthy()
      expect(placeholderNames(messages.en[key] ?? ''), key).toEqual(
        placeholderNames(messages.zh[key] ?? ''),
      )
    }
  })

  it('registers the complete raw UI dictionaries for the shared namespace', () => {
    expect(LOCALE_NAMESPACE).toBe('workspaceAutoReview')
    expect(Object.keys(CLIENT_LOCALE_DICTIONARIES).sort()).toEqual(['en', 'zh'])
    for (const language of languages) {
      const runtime = CLIENT_LOCALE_DICTIONARIES[language] ?? {}
      expect(Object.keys(runtime).length).toBeGreaterThan(0)
      expect({ ...runtime }).toEqual(messages[language])
      expect(Object.hasOwn(runtime, 'meta')).toBe(false)
    }
  })

  it('uses every shipped UI key in source and provides every statically or dynamically read key', () => {
    const literals = literalKeys(sourceFiles(path.join(repoRoot, 'src')))
    const used = new Set<string>([...literals, ...DYNAMIC_KEYS])
    const shipped = Object.keys(messages.en)
    expect(shipped.length).toBeGreaterThan(0)
    expect(shipped.filter((key) => !used.has(key))).toEqual([])
    expect([...used].filter((key) => !Object.hasOwn(messages.en, key))).toEqual([])
    expect([...used].filter((key) => !Object.hasOwn(messages.zh, key))).toEqual([])
    expect(shipped.filter((key) => key.startsWith('history.failureDetail.'))).toHaveLength(26)
  })

  it('keeps settings copy free of (n)/(m), internal config names and protocol field names', () => {
    for (const language of languages) {
      for (const [key, value] of Object.entries(messages[language])) {
        if (!key.startsWith('settings.')) continue
        expect(value, `${language} ${key}`).not.toMatch(/\((?:n|m)\)|（(?:n|m)）/i)
        for (const field of SETTINGS_FIELDS) {
          expect(value, `${language} ${key} must not expose ${field}`).not.toContain(field)
        }
        // 设置界面只解释用户含义；裁决协议的内部字段名仅属于技术说明，不进入设置文案。
        for (const protocolField of [/\breason\b/i, /\bdecision\b/i, /\bstructured_output\b/i]) {
          expect(value, `${language} ${key} must not expose ${protocolField}`).not.toMatch(
            protocolField,
          )
        }
      }
    }
    expect(messages.en['settings.recentUserMessages.label']).toBe('Recent user messages')
    expect(messages.en['settings.recentToolCalls.label']).toBe('Recent tool-call summaries')
    expect(messages.zh['settings.recentUserMessages.label']).toBe('最近用户消息条数')
    expect(messages.zh['settings.recentToolCalls.label']).toBe('最近工具调用摘要条数')
  })

  it('documents policy only for started reviews, post-limit tool requests and always-human preflight', () => {
    const enHelp = (messages.en['settings.failurePolicy.help'] ?? '').toLowerCase()
    const enApproval = (messages.en['settings.approval.description'] ?? '').toLowerCase()
    const zhHelp = messages.zh['settings.failurePolicy.help'] ?? ''
    const zhApproval = messages.zh['settings.approval.description'] ?? ''
    for (const text of [enHelp, enApproval]) {
      expect(text).toMatch(/incomplete or unavailable reviewer routes? always (?:ask|asks) a human/)
      expect(text).toMatch(/not affected by (?:this |the )?policy/)
      expect(text).toContain(
        'a request to run tools after the investigation-round limit has been reached',
      )
      // 达到轮次上限本身不是失败：仍可提交合法裁决，只有再次请求执行工具才失败。
      expect(text).not.toContain('reaching the investigation-round limit')
      expect(text).not.toContain('reaching the investigation round limit')
    }
    for (const text of [zhHelp, zhApproval]) {
      expect(text).toMatch(/路由不完整或模型不可用[^。]*始终转人工/)
      expect(text).toContain('不受失败策略影响')
      expect(text).toContain('达到调查轮次上限后再次请求执行工具')
      expect(text).not.toContain('达到调查轮次上限和非法裁决')
      expect(text).not.toContain('达到调查轮次上限、非法裁决')
    }
    expect(enHelp).toContain('after the review has started')
    expect(zhHelp).toContain('已开始审查后')
  })

  it('explains actual investigation rounds, corrections and the shared timeout', () => {
    const en = (messages.en['settings.reviewerMaxRounds.help'] ?? '').toLowerCase()
    const zh = messages.zh['settings.reviewerMaxRounds.help'] ?? ''
    expect(en).toContain('actual read-only investigation rounds')
    expect(en).toContain('format-correction requests do not consume investigation rounds')
    expect(en).toContain('share the overall timeout')
    expect(en).toContain('after reaching it the reviewer may still submit a verdict')
    expect(en).toContain('another request to run tools fails the review')
    expect(en).toContain('default 8')
    expect(en).toContain('1–32')
    expect(zh).toContain('实际只读工具调查轮次')
    expect(zh).toContain('格式纠正请求不占调查轮次')
    expect(zh).toContain('共享总超时')
    expect(zh).toContain('达到后审查模型仍可提交裁决')
    expect(zh).toContain('再次请求执行工具会使审查失败')
    expect(zh).toContain('默认 8')
    expect(zh).toContain('1–32')
  })

  it('describes historyLimit as a view bound with physical pruning on the next write', () => {
    const enHelp = (messages.en['settings.historyLimit.help'] ?? '').toLowerCase()
    const enDescription = (messages.en['settings.history.description'] ?? '').toLowerCase()
    const zhHelp = messages.zh['settings.historyLimit.help'] ?? ''
    const zhDescription = messages.zh['settings.history.description'] ?? ''
    expect(enHelp).toContain('history view shows only the newest records up to the limit')
    expect(enHelp).toContain('physically pruned on the next history write for that session')
    expect(enHelp).toContain('raising the limit before that write can make them visible again')
    expect(enHelp).toContain('records already pruned cannot be restored')
    expect(enDescription).toContain('hides records beyond the current limit immediately')
    expect(enDescription).toContain('permanently pruned on the next history write')
    expect(zhHelp).toContain('只显示上限内的最新记录')
    expect(zhHelp).toContain('下一次写入历史时被物理清理')
    expect(zhHelp).toContain('尚未清理的记录可以重新显示')
    expect(zhHelp).toContain('已被清理的记录无法恢复')
    expect(zhDescription).toContain('立即从审批历史中隐藏')
    expect(zhDescription).toContain('下一次写入历史时被物理清理')
    for (const text of [enHelp, enDescription, zhHelp, zhDescription]) {
      expect(text).not.toContain('lowering the limit permanently removes older records')
      expect(text).not.toContain('permanently removes older records')
      expect(text).not.toContain('oldest records are deleted past the limit')
      expect(text).not.toContain('降低上限后旧记录会被清理')
      expect(text).not.toContain('超过上限时删除最早的记录')
    }
  })

  it('fully localizes the Chinese UI copy without leaving the English role name reviewer', () => {
    for (const [key, value] of Object.entries(messages.zh)) {
      expect(value, `zh ${key}`).not.toMatch(/\breviewer\b/i)
    }
  })

  it('does not ship dictionary claims or keys for an unimplemented all-operations mode', () => {
    const keys = Object.keys(messages.en)
    expect(keys.some((key) => /everycall|all[-_.]?operations?/i.test(key))).toBe(false)
    expect(keys.some((key) => key.startsWith('confirm.auto.'))).toBe(false)
    for (const language of languages) {
      const meta = rawLocales[language].meta as Record<string, unknown> | undefined
      const combined = [meta?.title, meta?.description, ...Object.values(messages[language])]
        .filter((value): value is string => typeof value === 'string')
        .join('\n')
      expect(combined).not.toContain('所有操作模式')
      expect(combined).not.toContain('auto-review-enhanced-everycall')
      expect(combined).not.toMatch(/all operations mode|everycall/i)
    }
  })
})
