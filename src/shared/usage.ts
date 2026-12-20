/**
 * 审查用量的纯记账规则。
 * 计数只来自提供方实际报告的 usage；缺失或非法的字段保持缺失，
 * 绝不估算、补零或把部分合计伪装成精确总量。
 */

export const USAGE_FIELDS = Object.freeze([
  'inputTokens',
  'outputTokens',
  'totalTokens',
  'cacheReadTokens',
  'cacheWriteTokens',
  'reasoningTokens',
] as const)

export type UsageField = (typeof USAGE_FIELDS)[number]

/** 单个请求或汇总中实际被报告的计数器；未报告的字段不存在。 */
export interface UsageCounters {
  inputTokens?: number
  outputTokens?: number
  totalTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  reasoningTokens?: number
}

/** 一条已报告用量的请求记录；request 是 1 起算的模型请求序号。 */
export interface UsageRound extends UsageCounters {
  request: number
}

/**
 * 一次审查的用量快照。
 * requests 统计已开始的模型请求；reported 统计其中返回可用用量的请求；
 * missing 为两者之差；rounds 只列出已报告的请求。
 */
export interface UsageSummary extends UsageCounters {
  requests: number
  reported: number
  missing: number
  rounds: UsageRound[]
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

/**
 * 从任意提供方 usage 中只保留 USAGE_FIELDS 里的非负安全整数，并按固定
 * 字段顺序重建对象；没有任何有效计数器时返回 null。总数不会被推导出来。
 */
export function normalizeUsage(value: unknown): UsageCounters | null {
  if (value === null || typeof value !== 'object') return null
  const source = value as Record<string, unknown>
  const normalized: UsageCounters = {}
  for (const field of USAGE_FIELDS) {
    const count = source[field]
    if (isCount(count)) {
      // 将 -0 归一为 0，避免指纹或序列化出现无意义的负零。
      normalized[field] = count === 0 ? 0 : count
    }
  }
  return Object.keys(normalized).length === 0 ? null : normalized
}

export interface UsageTrackerOptions {
  onChange?: (usage: UsageSummary | null) => void
}

export interface UsageTracker {
  /** 记录一次已开始的模型请求；用量要等该请求结束由 finish 报告。 */
  begin(): void
  /** 记录一次已结束请求的原始 usage；原始值非法时仅计入 missing。 */
  finish(raw: unknown): void
  /** 返回当前汇总的新副本；尚未开始任何请求时返回 null。 */
  snapshot(): UsageSummary | null
}

export function createUsageTracker({ onChange }: UsageTrackerOptions = {}): UsageTracker {
  let requests = 0
  const rounds: (UsageRound | null)[] = []

  function snapshot(): UsageSummary | null {
    if (requests === 0) return null
    const reportedRounds = rounds.filter((entry): entry is UsageRound => entry !== null)
    const summary: UsageSummary = {
      requests,
      reported: reportedRounds.length,
      missing: requests - reportedRounds.length,
      // 每份快照都复制轮次，调用方或观察者修改快照不会污染内部记账。
      rounds: reportedRounds.map((entry) => ({ ...entry })),
    }
    for (const field of USAGE_FIELDS) {
      if (field === 'totalTokens') {
        // 只有每个已报告轮次都提供 totalTokens 才能相加；否则部分总和
        // 会被误读为精确总量，因此宁可不发布该计数器。
        if (reportedRounds.length === 0) continue
        let total = 0
        let complete = true
        for (const round of reportedRounds) {
          if (isCount(round.totalTokens)) {
            total += round.totalTokens
          } else {
            complete = false
            break
          }
        }
        if (complete) summary.totalTokens = total
        continue
      }
      let sum = 0
      let seen = false
      for (const round of reportedRounds) {
        const count = round[field]
        if (isCount(count)) {
          sum += count
          seen = true
        }
      }
      if (seen) summary[field] = sum
    }
    return summary
  }

  function publish(): void {
    const value = snapshot()
    try {
      onChange?.(value)
    } catch {
      // 观察者回调只用于通知；异常不得中断审查或改变已记账的用量。
    }
  }

  return {
    begin() {
      requests += 1
    },
    finish(raw) {
      const normalized = normalizeUsage(raw)
      rounds.push(normalized === null ? null : { request: requests, ...normalized })
      publish()
    },
    snapshot,
  }
}
