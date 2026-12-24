import type { HistoryRecord, HistoryTimes } from '../../../shared/history.js'
import {
  historyDeciderKey,
  historyDelegationKey,
  historyDuration,
  historyFailureDetailKey,
  historyFailureKey,
  historyStatusKey,
  historySummary,
  type HistorySummary,
} from '../../domain/history.js'
import type { LocalePort } from '../../ports.js'
import { historyUsageFields, historyUsageRounds } from '../../domain/usage.js'
import { translate } from '../../ui/translate.js'

/** 无效或缺失时间返回 null，由调用方决定占位符或省略该阶段。 */
export function finiteTime(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

export function isoTime(value: unknown): string | undefined {
  const time = finiteTime(value)
  if (time === null) return undefined
  const date = new Date(time)
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString()
}

/**
 * 历史时间显示：列表卡当天只显示时:分，跨天按用户当前语言环境显示日期+时间；
 * 详情与时间线始终显示日期时间。时区沿用当前设备的本地日期。
 * 明确传入 LocalePort 时按当前语言格式化；格式化失败退回 ISO；无效值显示占位符。
 */
export function formatHistoryTime(
  value: unknown,
  withDate = true,
  locale?: LocalePort,
  now?: number,
): string {
  const time = finiteTime(value)
  if (time === null) return '—'
  const date = new Date(time)
  if (Number.isNaN(date.getTime())) return '—'
  let language: string | undefined
  try {
    const raw = locale?.getLanguage()
    if (typeof raw === 'string' && raw.length > 0) language = raw
  } catch {
    language = undefined
  }
  try {
    if (withDate) return date.toLocaleString(language)
    const rawNow = finiteTime(now ?? Date.now()) ?? Date.now()
    const today = new Date(rawNow)
    const sameDay =
      date.getFullYear() === today.getFullYear() &&
      date.getMonth() === today.getMonth() &&
      date.getDate() === today.getDate()
    return sameDay
      ? date.toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit' })
      : date.toLocaleString(language, { dateStyle: 'short', timeStyle: 'short' })
  } catch {
    return date.toISOString()
  }
}

export function statusLabel(record: HistoryRecord, locale: LocalePort | undefined): string {
  return translate(locale, historyStatusKey(record))
}

export function deciderLabel(record: HistoryRecord, locale: LocalePort | undefined): string {
  const key = historyDeciderKey(record)
  return key === null ? '—' : translate(locale, key)
}

export function durationLabel(record: HistoryRecord, locale: LocalePort | undefined): string {
  const parts = historyDuration(record.times)
  if (parts === null) return '—'
  return translate(locale, parts.key, parts.params)
}

/**
 * 转人工原因显示：已知原因直接翻译；未知的非空原因使用 fallback 模板并传 {code}；
 * 空值返回 null。
 */
export function delegationText(
  reason: string | null | undefined,
  locale: LocalePort | undefined,
): string | null {
  if (typeof reason !== 'string' || reason.length === 0) return null
  const key = historyDelegationKey(reason)
  if (key === null) return null
  return translate(
    locale,
    key,
    key === 'history.reason.fallback' ? { code: reason } : undefined,
  )
}

/** 失败码显示：未知失败码以 history.failure.unknown 为消息并保留原码。 */
export function failureCodeText(
  code: string | null | undefined,
  locale: LocalePort | undefined,
): string | null {
  if (typeof code !== 'string' || code.length === 0) return null
  const key = historyFailureKey(code) ?? 'history.failure.unknown'
  return translate(locale, 'history.failure.withCode', {
    message: translate(locale, key),
    code,
  })
}

/**
 * 失败详情显示：已知安全分类直接翻译；未知非空分类用 unknown 模板并传 {detail}，
 * 避免模板中遗留未插值的占位符。空值返回 null。
 */
export function failureDetailText(
  detail: string | null | undefined,
  locale: LocalePort | undefined,
): string | null {
  const key = historyFailureDetailKey(detail)
  if (key === null) return null
  return translate(locale, key, { detail: detail ?? '' })
}

/** 把结构化的 HistorySummary 渲染为对应 locale 文案。 */
export function summaryText(
  summary: HistorySummary | null,
  locale: LocalePort | undefined,
): string {
  if (summary === null) return ''
  switch (summary.kind) {
    case 'verdict':
      return summary.text
    case 'delegated':
      return translate(
        locale,
        summary.key,
        summary.code !== null ? { code: summary.code } : undefined,
      )
    case 'message':
      return translate(locale, summary.key)
    case 'failure':
      return translate(locale, 'history.failure.withCode', {
        message: translate(locale, summary.key),
        code: summary.code,
      })
    default:
      return ''
  }
}

export function recordSummary(record: HistoryRecord, locale: LocalePort | undefined): string {
  return summaryText(historySummary(record), locale)
}

/** 详情主时间：优先转人工时间，其次完成时间，最后回退创建时间。 */
export function detailTime(record: HistoryRecord): number {
  const times: HistoryTimes = record.times
  return (
    finiteTime(times.delegatedAt) ??
    finiteTime(times.finishedAt) ??
    finiteTime(record.createdAt) ??
    0
  )
}

/** 列表行时间：优先完成时间，其次转人工时间，最后回退创建时间。 */
export function rowTime(record: HistoryRecord): number {
  const times: HistoryTimes = record.times
  return (
    finiteTime(times.finishedAt) ??
    finiteTime(times.delegatedAt) ??
    finiteTime(record.createdAt) ??
    0
  )
}

/**
 * 汇总一组 usage 快照实际报告过的字段键（history.usage.*）。
 * 顶层计数器与各分次 round 里出现过的有效字段都计入；用于会话/详情弹层只展示
 * 提供方真正报告的计数，避免把缺失字段显示成 0。
 */
export function reportedUsageKeys(usages: readonly unknown[]): ReadonlySet<string> {
  const keys = new Set<string>()
  for (const usage of usages) {
    for (const field of historyUsageFields(usage)) keys.add(field.key)
    for (const round of historyUsageRounds(usage)) {
      for (const field of round.fields) keys.add(field.key)
    }
  }
  return keys
}
