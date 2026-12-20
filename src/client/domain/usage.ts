/**
 * 审查用量的纯展示模型：字段列表、分次请求、会话聚合与 token/缓存命中格式化。
 * 计数只来自提供方实际报告的值：缺失字段不出现在字段列表里，不补零、不估算；
 * 会话合计的 totalTokens 固定为非缓存输入 + 缓存读取 + 缓存写入 + 输出，
 * 缺失计数的请求只计入 coverage，不进入 token 合计。
 */

import { USAGE_FIELDS, type UsageField } from '../../shared/usage.js'

export interface UsageFieldEntry {
  /** history.usage.* locale key。 */
  readonly key: string
  readonly value: number
}

export interface HistoryUsageRound {
  readonly request: number
  readonly fields: readonly UsageFieldEntry[]
  /** 该轮自身的合计（仅含这一轮已报告计数）与缓存命中率。 */
  readonly usage: HistorySessionUsage
}

export interface HistorySessionUsage {
  readonly uncachedInputTokens: number
  readonly cacheReadTokens: number
  readonly cacheWriteTokens: number
  readonly outputTokens: number
  readonly totalTokens: number
  readonly requests: number
  readonly reported: number
  readonly missing: number
  readonly hasData: boolean
  readonly cacheHitPercent: string | null
}

const USAGE_KEYS: Readonly<Record<UsageField, string>> = Object.freeze({
  inputTokens: 'history.usage.input',
  outputTokens: 'history.usage.output',
  totalTokens: 'history.usage.total',
  cacheReadTokens: 'history.usage.cacheRead',
  cacheWriteTokens: 'history.usage.cacheWrite',
  reasoningTokens: 'history.usage.reasoning',
})

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function count(value: unknown): number {
  return isCount(value) ? (value === 0 ? 0 : value) : 0
}

/**
 * 按 USAGE_FIELDS 的固定顺序列出已报告的非负安全整数计数；
 * 缺失或非法字段直接省略，不以 0 代替。
 */
export function historyUsageFields(usage: unknown): UsageFieldEntry[] {
  if (!isRecord(usage)) return []
  const fields: UsageFieldEntry[] = []
  for (const field of USAGE_FIELDS) {
    const value = usage[field]
    if (isCount(value)) fields.push({ key: USAGE_KEYS[field], value: value === 0 ? 0 : value })
  }
  return fields
}

/**
 * 分次请求用量：只列出至少报告了一个有效计数的轮次；request 非法或缺失时
 * 回退为该条目在原始数组中的 1 起算下标。每轮附带独立聚合（含缓存命中率）。
 */
export function historyUsageRounds(usage: unknown): HistoryUsageRound[] {
  if (!isRecord(usage) || !Array.isArray(usage.rounds)) return []
  const rounds: HistoryUsageRound[] = []
  usage.rounds.forEach((entry: unknown, index: number) => {
    if (!isRecord(entry)) return
    const fields = historyUsageFields(entry)
    if (fields.length === 0) return
    const rawRequest = entry.request
    const request =
      typeof rawRequest === 'number' && Number.isSafeInteger(rawRequest) && rawRequest > 0
        ? rawRequest
        : index + 1
    rounds.push({ request, fields, usage: historySessionUsage([{ usage: entry }]) })
  })
  return rounds
}

function emptySessionUsage(): HistorySessionUsage {
  return {
    uncachedInputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    requests: 0,
    reported: 0,
    missing: 0,
    hasData: false,
    cacheHitPercent: null,
  }
}

/**
 * 从历史记录（或任何带 usage 的对象）聚合会话用量。
 * requests/reported/missing 缺失时按顶层已报告字段回退为 1/1/0 或推导；
 * reported 为 0 的用量只计入请求数，不参与 token 合计；hasData 表示至少
 * 有一条已报告 token 的用量（全 0 的报告也算已报告）。
 */
export function historySessionUsage(records: unknown): HistorySessionUsage {
  const sum = emptySessionUsage()
  if (!Array.isArray(records)) return sum
  let uncachedInputTokens = 0
  let cacheReadTokens = 0
  let cacheWriteTokens = 0
  let outputTokens = 0
  let totalTokens = 0
  let requests = 0
  let reportedCount = 0
  let missing = 0
  let hasData = false

  for (const record of records) {
    if (!isRecord(record)) continue
    const usage = record.usage
    if (!isRecord(usage)) continue
    const rawFields = historyUsageFields(usage)
    const entryRequests = Number.isSafeInteger(usage.requests)
      ? count(usage.requests)
      : rawFields.length > 0
        ? 1
        : 0
    const entryReported = Number.isSafeInteger(usage.reported)
      ? count(usage.reported)
      : rawFields.length > 0
        ? 1
        : 0
    requests += entryRequests
    reportedCount += entryReported
    missing += Number.isSafeInteger(usage.missing)
      ? count(usage.missing)
      : Math.max(0, entryRequests - entryReported)
    if (entryReported === 0) continue
    const input = count(usage.inputTokens)
    const cacheRead = count(usage.cacheReadTokens)
    const cacheWrite = count(usage.cacheWriteTokens)
    const output = count(usage.outputTokens)
    uncachedInputTokens += input
    cacheReadTokens += cacheRead
    cacheWriteTokens += cacheWrite
    outputTokens += output
    totalTokens += input + cacheRead + cacheWrite + output
    hasData = true
  }

  const prompt = uncachedInputTokens + cacheReadTokens + cacheWriteTokens
  return {
    uncachedInputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    outputTokens,
    totalTokens,
    requests,
    reported: reportedCount,
    missing,
    hasData,
    cacheHitPercent: hasData && prompt > 0 ? formatCacheHitPercent(cacheReadTokens, prompt) : null,
  }
}

/**
 * 紧凑 token 显示：<1000 取整，<1M 用 K，其余用 M；缩放后 >=100 取整，
 * 否则保留 1 位小数。负数与非有限值显示为 '0'。
 */
export function formatCompactTokens(value: number): string {
  if (!Number.isFinite(value) || value < 0) return '0'
  const scaled = (candidate: number): string =>
    candidate >= 100 ? String(Math.round(candidate)) : String(Math.round(candidate * 10) / 10)
  if (value < 1000) return String(Math.round(value))
  if (value < 1_000_000) return `${scaled(value / 1_000)}K`
  return `${scaled(value / 1_000_000)}M`
}

/** 精确 token 显示：四舍五入到整数后按千位加逗号；负数与非有限值显示 '0'。 */
export function formatExactTokens(value: number): string {
  if (!Number.isFinite(value) || value < 0) return '0'
  return String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

/**
 * 用整数阈值二分求出 cacheRead / prompt 的百分数四舍五入单位（0.5 向上），
 * 避免浮点误差。返回值是百分数本身（1 表示 1%）。
 */
function roundedPercentUnits(numerator: number, denominator: number, decimalPlaces: number): number {
  const unitsPerPercent = decimalPlaces === 0 ? 1 : 10
  const scale = unitsPerPercent * 100
  const doubledScale = scale * 2
  const denominatorQuotient = Math.floor(denominator / doubledScale)
  const denominatorRemainder = denominator % doubledScale
  let lower = 0
  let upper = scale
  while (lower < upper) {
    const candidate = Math.floor((lower + upper + 1) / 2)
    const factor = candidate * 2 - 1
    const threshold =
      factor * denominatorQuotient + Math.ceil((factor * denominatorRemainder) / doubledScale)
    if (numerator >= threshold) lower = candidate
    else upper = candidate - 1
  }
  return lower
}

/**
 * 缓存命中率显示：cacheReadTokens / promptTokens（promptTokens 为非缓存输入 +
 * 缓存读取 + 缓存写入）。分母 <=0、非有限或负数返回 null（不显示伪造的 0%）；
 * 命中率四舍五入到整数百分比；若因此接近 100%，则展开到足以区分"未满"的
 * 位数（如 99.99），绝不把略低于 100% 的命中率显示成 100%。
 * cacheReadTokens >= promptTokens（全命中）直接返回 '100'。
 */
export function formatCacheHitPercent(cacheReadTokens: number, promptTokens: number): string | null {
  if (
    !Number.isFinite(cacheReadTokens) ||
    !Number.isFinite(promptTokens) ||
    cacheReadTokens < 0 ||
    promptTokens <= 0
  ) {
    return null
  }
  const missedInputTokens = promptTokens - cacheReadTokens
  if (missedInputTokens <= 0) return '100'
  const roundedUnits = roundedPercentUnits(cacheReadTokens, promptTokens, 0)
  if (roundedUnits < 100) return String(roundedUnits)
  let distinguishingPlaces = 1
  let scaledDoubleGap = missedInputTokens * 200
  const denominatorTens = Math.floor(promptTokens / 10)
  while (scaledDoubleGap <= denominatorTens) {
    scaledDoubleGap *= 10
    distinguishingPlaces += 1
  }
  const denominatorOnes = promptTokens % 10
  let roundedLoss = 5
  for (let loss = 1; loss < 5; loss += 1) {
    const factor = loss * 2 + 1
    const threshold = factor * denominatorTens + Math.floor((factor * denominatorOnes) / 10)
    if (scaledDoubleGap <= threshold) {
      roundedLoss = loss
      break
    }
  }
  return `99.${'9'.repeat(distinguishingPlaces - 1)}${10 - roundedLoss}`
}
