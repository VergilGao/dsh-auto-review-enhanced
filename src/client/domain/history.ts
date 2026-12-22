/**
 * 审批历史的纯展示模型：分组筛选、大小写不敏感搜索、状态/决定者/转人工/
 * 失败原因标签键、摘要与时长。
 * 不翻译文案、不读取时间；标签返回稳定 locale key，需要插值的值返回结构化
 * 结果，文案与格式化统一由界面通过 LocalePort 完成。
 */

export type HistoryFilterGroup = 'allowed' | 'denied' | 'cancelled' | 'human'
export type HistoryFilter = 'all' | HistoryFilterGroup
export type HistoryStatusTone = 'success' | 'error' | 'warn' | 'idle'

const UNKNOWN_FAILURE_KEY = 'history.failure.unknown'
const DELEGATION_FALLBACK_KEY = 'history.reason.fallback'

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * 记录所属筛选组（按实际结果码）：
 * 已转人工或由人工裁决 → human；自动允许 → allowed；拒绝或"无可用审批者"
 * → denied；其余（取消、仍在处理、无结果）→ cancelled。
 */
export function historyFilterGroup(record: unknown): HistoryFilterGroup {
  if (!isRecord(record)) return 'cancelled'
  if (record.status === 'delegated' || record.decidedBy === 'human') return 'human'
  if (record.outcome === 'allowed-once') return 'allowed'
  if (record.outcome === 'rejected' || record.outcome === 'unavailable') return 'denied'
  return 'cancelled'
}

function searchable(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/**
 * 组合筛选与搜索：filter 为 all/undefined/null 表示不按组过滤，其他未知筛选值
 * 不匹配任何记录；query 去除首尾空白后对所有可搜索字段做大小写不敏感子串匹配。
 * 搜索字段严格限定为工具名、调用 id、审批原因、裁决理由、转人工原因、
 * 失败码与结果码，不搜索参数、会话 id 或失败详情。
 */
export function filterHistoryRecords<T>(
  records: readonly T[] | null | undefined,
  filter: string | null | undefined,
  query: string | null | undefined,
): T[] {
  const list: readonly unknown[] = Array.isArray(records) ? records : []
  const needle = typeof query === 'string' ? query.trim().toLowerCase() : ''
  return list.filter((record) => {
    if (filter !== null && filter !== undefined && filter !== '' && filter !== 'all') {
      if (historyFilterGroup(record) !== filter) return false
    }
    if (needle.length === 0) return true
    if (!isRecord(record)) return false
    const verdict = isRecord(record.verdict) ? record.verdict : undefined
    const haystack = [
      searchable(record.toolName),
      searchable(record.callId),
      searchable(record.approvalReason),
      searchable(verdict?.reason),
      searchable(record.delegationReason),
      searchable(record.failureCode),
      searchable(record.outcome),
    ]
      .join('\n')
      .toLowerCase()
    return haystack.includes(needle)
  }) as T[]
}

/** 记录状态对应的稳定 locale key；缺失或未知结果统一回退为无可用审批者。 */
export function historyStatusKey(record: unknown): string {
  if (!isRecord(record)) return 'history.status.unavailable'
  if (record.status === 'delegated') return 'history.status.delegated'
  if (record.status === 'reviewing') return 'history.status.reviewing'
  if (record.outcome === 'allowed-once') {
    if (record.decidedBy === 'human') {
      return isReviewerDenialReview(record)
        ? 'history.status.allowedHumanReview'
        : 'history.status.allowedHuman'
    }
    return 'history.status.allowedAuto'
  }
  if (record.outcome === 'rejected') {
    if (record.decidedBy === 'human') {
      return isReviewerDenialReview(record)
        ? 'history.status.deniedHumanReview'
        : 'history.status.deniedHuman'
    }
    if (record.decidedBy === 'failure-policy') return 'history.status.deniedPolicy'
    return 'history.status.deniedAuto'
  }
  if (record.outcome === 'cancelled') return 'history.status.cancelled'
  return 'history.status.unavailable'
}

function isReviewerDenialReview(record: Record<string, unknown>): boolean {
  const verdict = isRecord(record.verdict) ? record.verdict : undefined
  return record.delegationReason === 'reviewer-denied' && verdict?.decision === 'deny'
}

/** 与 historyStatusKey 一一对应的语气，用于界面样式分支。 */
export function historyStatusTone(record: unknown): HistoryStatusTone {
  const key = historyStatusKey(record)
  switch (key) {
    case 'history.status.allowedAuto':
    case 'history.status.allowedHuman':
    case 'history.status.allowedHumanReview':
      return 'success'
    case 'history.status.delegated':
      return 'warn'
    case 'history.status.reviewing':
    case 'history.status.cancelled':
      return 'idle'
    default:
      return 'error'
  }
}

const DELEGATION_KEYS: Readonly<Record<string, string>> = Object.freeze({
  'configuration-invalid': 'history.reason.configurationInvalid',
  'reviewer-not-configured': 'history.reason.reviewerNotConfigured',
  'reviewer-model-unavailable': 'history.reason.reviewerModelUnavailable',
  'missing-call-id': 'history.reason.missingCallId',
  'consecutive-denials': 'history.reason.consecutiveDenials',
  'evidence-unavailable': 'history.reason.evidenceUnavailable',
  invalidated: 'history.reason.invalidated',
  'review-failed': 'history.reason.reviewFailed',
  'invalid-verdict': 'history.reason.invalidVerdict',
  'reviewer-denied': 'history.reason.reviewerDenied',
})

/**
 * 转人工原因键：null/空串 → null；未知非空原因 → history.reason.fallback
 * （调用方用 {code: reason} 插值）。
 */
export function historyDelegationKey(reason: string | null | undefined): string | null {
  if (typeof reason !== 'string' || reason.length === 0) return null
  return Object.hasOwn(DELEGATION_KEYS, reason)
    ? (DELEGATION_KEYS[reason] ?? DELEGATION_FALLBACK_KEY)
    : DELEGATION_FALLBACK_KEY
}

const FAILURE_KEYS: Readonly<Record<string, string>> = Object.freeze({
  INVALID_VERDICT: 'history.failure.invalidVerdict',
  INVALID_SETTINGS: 'history.failure.configurationInvalid',
  PENDING_CALL_NOT_FOUND: 'history.failure.evidenceUnavailable',
  REVIEWER_ROUND_LIMIT: 'history.failure.roundLimit',
  REVIEWER_TIMEOUT: 'history.failure.timeout',
  REVIEWER_FAILED: 'history.failure.reviewerFailed',
  REVIEWER_MODEL_UNAVAILABLE: 'history.failure.modelUnavailable',
  REVIEWER_NOT_CONFIGURED: 'history.failure.notConfigured',
  EVIDENCE_UNAVAILABLE: 'history.failure.evidenceUnavailable',
  CONFIGURATION_INVALID: 'history.failure.configurationInvalid',
  HISTORY_UNAVAILABLE: 'history.failure.historyUnavailable',
  CANCELLED: 'history.failure.cancelled',
})

/** 失败码键：未知非空失败码回退到 history.failure.unknown；空值返回 null。 */
export function historyFailureKey(code: string | null | undefined): string | null {
  if (typeof code !== 'string' || code.length === 0) return null
  return Object.hasOwn(FAILURE_KEYS, code)
    ? (FAILURE_KEYS[code] ?? UNKNOWN_FAILURE_KEY)
    : UNKNOWN_FAILURE_KEY
}

const FAILURE_DETAIL_KEYS: Readonly<Record<string, string>> = Object.freeze({
  // 结构化裁决格式纠正（core/review/reviewer.ts、core/review/protocol.ts）。
  structured_output_not_called: 'history.failureDetail.structuredOutputNotCalled',
  structured_output_not_called_after_retry:
    'history.failureDetail.structuredOutputNotCalledRetry',
  structured_output_wrong_tool: 'history.failureDetail.structuredOutputWrongTool',
  structured_output_wrong_tool_after_retry:
    'history.failureDetail.structuredOutputWrongToolRetry',
  structured_output_plain_text_not_json:
    'history.failureDetail.structuredOutputPlainTextNotJson',
  structured_output_plain_text_not_json_after_retry:
    'history.failureDetail.structuredOutputPlainTextNotJsonRetry',
  structured_output_mixed_calls: 'history.failureDetail.structuredOutputMixedCalls',
  structured_output_mixed_calls_after_retry:
    'history.failureDetail.structuredOutputMixedCallsRetry',
  structured_output_invalid_json: 'history.failureDetail.structuredOutputInvalidJson',
  structured_output_invalid_json_after_retry:
    'history.failureDetail.structuredOutputInvalidJsonRetry',
  structured_output_schema_invalid: 'history.failureDetail.structuredOutputSchemaInvalid',
  structured_output_schema_invalid_after_retry:
    'history.failureDetail.structuredOutputSchemaInvalidRetry',
  // 提供方结束原因、流与工具执行（core/review/reviewer.ts）。
  provider_finished_error: 'history.failureDetail.providerFinishedError',
  provider_finished_aborted: 'history.failureDetail.providerFinishedAborted',
  provider_finished_invalid: 'history.failureDetail.providerFinishedInvalid',
  output_token_limit: 'history.failureDetail.outputTokenLimit',
  stream_error: 'history.failureDetail.streamError',
  tool_execution_failed: 'history.failureDetail.toolExecutionFailed',
  tool_round_limit: 'history.failureDetail.toolRoundLimit',
  // 设置、路由、响应校验与超时（core/review/reviewer.ts）。
  settings_invalid: 'history.failureDetail.settingsInvalid',
  route_resolution_failed: 'history.failureDetail.routeResolutionFailed',
  route_incomplete: 'history.failureDetail.routeIncomplete',
  route_verification_failed: 'history.failureDetail.routeVerificationFailed',
  invalid_response: 'history.failureDetail.invalidResponse',
  reviewer_timeout: 'history.failureDetail.reviewerTimeout',
  // 无法识别的裁决结果（core/approval/gate.ts）。
  invalid_verdict_result: 'history.failureDetail.invalidVerdictResult',
  // 宿主流与只读工具适配器失败（host/adapters/dsh/reviewer.ts）。
  invalid_stream: 'history.failureDetail.invalidStream',
  llm_stream_unavailable: 'history.failureDetail.llmStreamUnavailable',
  tool_execution_unavailable: 'history.failureDetail.toolExecutionUnavailable',
})

const UNKNOWN_FAILURE_DETAIL_KEY = 'history.failureDetail.unknown'

/**
 * 失败详情分类键：Core/Host 当前发出的全部安全分类标签都有显式映射；
 * 缺失/空值返回 null；其他非空未知标签返回 history.failureDetail.unknown
 * （调用方可把原标签作为 { detail } 插值），不再静默隐藏未知失败详情。
 * 原型链名称（如 toString）不是自有键，按未知标签处理。
 */
export function historyFailureDetailKey(detail: unknown): string | null {
  if (typeof detail !== 'string' || detail.length === 0) return null
  return Object.hasOwn(FAILURE_DETAIL_KEYS, detail)
    ? (FAILURE_DETAIL_KEYS[detail] ?? UNKNOWN_FAILURE_DETAIL_KEY)
    : UNKNOWN_FAILURE_DETAIL_KEY
}

/**
 * 决定者键：已转人工、尚未裁决或未知决定者返回 null（界面显示占位符）；
 * 四种已声明决定者返回各自的 history.decider.* 键。
 */
export function historyDeciderKey(record: unknown): string | null {
  if (!isRecord(record) || record.status === 'delegated') return null
  switch (record.decidedBy) {
    case 'reviewer':
      return 'history.decider.reviewer'
    case 'human':
      return 'history.decider.human'
    case 'failure-policy':
      return 'history.decider.policy'
    case 'system':
      return 'history.decider.system'
    default:
      return null
  }
}

/**
 * 摘要的结构化结果；组件负责翻译与拼装：
 * - verdict：直接展示裁决理由原文；
 * - delegated：t(key, code ? { code } : undefined)；
 * - message：t(key)；
 * - failure：t('history.failure.withCode', { message: t(key), code })。
 */
export type HistorySummary =
  | { readonly kind: 'verdict'; readonly text: string }
  | { readonly kind: 'delegated'; readonly key: string; readonly code: string | null }
  | { readonly kind: 'message'; readonly key: string }
  | { readonly kind: 'failure'; readonly key: string; readonly code: string }

function delegationSummary(reason: unknown): HistorySummary | null {
  if (typeof reason !== 'string' || reason.length === 0) return null
  const key = historyDelegationKey(reason) ?? DELEGATION_FALLBACK_KEY
  return {
    kind: 'delegated',
    key,
    code: key === DELEGATION_FALLBACK_KEY ? reason : null,
  }
}

/**
 * 摘要优先级固定为：已转人工 → 裁决理由 → 取消 → 无可用审批者 →
 * 失败码 → 转人工原因；没有可展示内容时返回 null。
 */
export function historySummary(record: unknown): HistorySummary | null {
  if (!isRecord(record)) return null
  if (record.status === 'delegated') {
    return delegationSummary(record.delegationReason) ?? {
      kind: 'delegated',
      key: 'history.status.delegated',
      code: null,
    }
  }
  const verdict = isRecord(record.verdict) ? record.verdict : undefined
  if (verdict !== undefined && typeof verdict.reason === 'string' && verdict.reason.length > 0) {
    return { kind: 'verdict', text: verdict.reason }
  }
  if (record.outcome === 'cancelled') return { kind: 'message', key: 'history.reason.cancelled' }
  if (record.outcome === 'unavailable') return { kind: 'message', key: 'history.reason.unavailable' }
  if (typeof record.failureCode === 'string' && record.failureCode.length > 0) {
    return {
      kind: 'failure',
      key: historyFailureKey(record.failureCode) ?? UNKNOWN_FAILURE_KEY,
      code: record.failureCode,
    }
  }
  return delegationSummary(record.delegationReason)
}

export interface HistoryDurationParts {
  /** 展示模板：history.durationMs 用 {ms}，history.durationSec 用 {s}。 */
  readonly key: 'history.durationMs' | 'history.durationSec'
  readonly params: Readonly<Record<string, number | string>>
  /** 非负毫秒差，仅用于排序或测试，不作为展示值。 */
  readonly ms: number
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/**
 * 从显式时间线计算耗时：优先 finishedAt，其次 delegatedAt；缺少起点或终点、
 * 非有限值、终点早于起点（负时长）一律返回 null，由界面显示占位符而不是
 * 伪造 0。不足 1 秒用毫秒键，否则用秒键（<10 秒保留 1 位小数，其余取整）。
 */
export function historyDuration(times: unknown): HistoryDurationParts | null {
  if (!isRecord(times)) return null
  const requestedAt = finiteNumber(times.requestedAt)
  if (requestedAt === null) return null
  const finishedAt = finiteNumber(times.finishedAt)
  const end = finishedAt !== null ? finishedAt : finiteNumber(times.delegatedAt)
  if (end === null || end < requestedAt) return null
  const ms = end - requestedAt
  if (ms < 1000) {
    return { key: 'history.durationMs', params: { ms }, ms }
  }
  return { key: 'history.durationSec', params: { s: (ms / 1000).toFixed(ms < 10000 ? 1 : 0) }, ms }
}
