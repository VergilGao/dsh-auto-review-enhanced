/**
 * 审批历史的共享契约与纯规则。
 * Host 写入、核心审查与 Client 展示共用这里的字段、状态和保留策略；
 * 记录只允许保存结论、元数据、配置/路由快照、证据统计、时间线、用量与完整待审参数，
 * 不包含提示词、原始模型回复、推理内容、工具轨迹或原始异常文本。
 */

import type {
  FailurePolicy,
  ReviewerDenyPolicy,
  ReviewerReasonLanguage,
  Settings,
} from './settings.js'
import { USAGE_FIELDS, type UsageRound, type UsageSummary } from './usage.js'

export type HistoryStatus = 'reviewing' | 'delegated' | 'settled'
export type HistoryOutcome = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'
export type HistoryDecider = 'reviewer' | 'human' | 'failure-policy' | 'system'

export const HISTORY_SCHEMA_VERSION = 1 as const

export const HISTORY_STATUSES = Object.freeze([
  'reviewing',
  'delegated',
  'settled',
] as const satisfies readonly HistoryStatus[])

export const HISTORY_OUTCOMES = Object.freeze([
  'allowed-once',
  'rejected',
  'cancelled',
  'unavailable',
] as const satisfies readonly HistoryOutcome[])

export const HISTORY_DECIDERS = Object.freeze([
  'reviewer',
  'human',
  'failure-policy',
  'system',
] as const satisfies readonly HistoryDecider[])

/** 只保存严格二字段裁决；原始模型块与额外字段不得进入历史。 */
export interface HistoryVerdict {
  decision: 'allow' | 'deny'
  reason: string
}

/** 一次审查实际使用的模型路由快照。 */
export interface HistoryModel {
  provider: string
  model: string
  reasoningEffort: string
}

/** 非模型类审查配置快照；保留容量（historyLimit）不属于单条记录的事实。 */
export interface HistoryConfig {
  recentUserMessages: number
  recentToolCalls: number
  maxUserMessageChars: number
  maxToolCallSummaryChars: number
  reviewerMaxRounds: number
  reviewerReasonLanguage: ReviewerReasonLanguage
  reviewerTimeoutMs: number
  failurePolicy: FailurePolicy
  /** 旧记录没有该字段；新记录记录拒绝处理策略。 */
  reviewerDenyPolicy?: ReviewerDenyPolicy
}

/** 送审证据的统计摘要，不复制用户消息、工具参数或文件内容。 */
export interface HistoryEvidence {
  userMessages: number
  toolCalls: number
  pendingArgsChars: number
  truncated: boolean
}

/** 处理时间线；requestedAt 在创建记录时写入，其余阶段由调用方按需记录。 */
export interface HistoryTimes {
  requestedAt: number
  evidenceReadyAt?: number
  reviewStartedAt?: number
  verdictAt?: number
  delegatedAt?: number
  finishedAt?: number
}

export const REVIEW_DIAGNOSTICS_SCHEMA_VERSION = 1 as const

export const REVIEW_ATTEMPT_PHASES = Object.freeze([
  'initial',
  'investigation',
  'format-correction',
] as const)
export type ReviewAttemptPhase = (typeof REVIEW_ATTEMPT_PHASES)[number]

export const REVIEW_ATTEMPT_FINISHES = Object.freeze([
  'stop',
  'tool-calls',
  'max-tokens',
  'aborted',
  'error',
  'invalid',
  'missing',
] as const)
export type ReviewAttemptFinish = (typeof REVIEW_ATTEMPT_FINISHES)[number]

export const REVIEW_ATTEMPT_OUTCOMES = Object.freeze([
  'accepted',
  'investigation',
  'invalid-verdict',
  'provider-finish-error',
  'invalid-response',
] as const)
export type ReviewAttemptOutcome = (typeof REVIEW_ATTEMPT_OUTCOMES)[number]

export const REVIEW_TEXT_SHAPES = Object.freeze([
  'empty',
  'json-object',
  'json-fenced',
  'json-double-encoded',
  'json-other',
  'json-malformed',
  'prose',
] as const)
export type ReviewTextShape = (typeof REVIEW_TEXT_SHAPES)[number]

export const REVIEW_VERDICT_NORMALIZATIONS = Object.freeze([
  'strip-bom',
  'trim',
  'strip-json-fence',
  'decode-json-string',
] as const)
export type ReviewVerdictNormalization = (typeof REVIEW_VERDICT_NORMALIZATIONS)[number]

export type ReviewVerdictSource = 'tool-call' | 'plain-text'

/** 单次模型工具调用的脱敏摘要；原始参数只存在于瞬时审查内存中。 */
export interface ReviewAttemptToolCall {
  name: string
  argsChars: number
  /** 非安全用途的 64 位 FNV-1a 稳定指纹，用于比较原始参数是否相同。 */
  argsFingerprint: string
}

/** 单次模型响应的协议诊断；不保存文本、推理、参数或模型原始回复。 */
export interface ReviewAttemptDiagnostic {
  request: number
  phase: ReviewAttemptPhase
  finish: ReviewAttemptFinish
  blocks: {
    text: number
    reasoning: number
    toolCalls: number
  }
  textChars: number
  reasoningChars: number
  textShape: ReviewTextShape | null
  toolCalls: ReviewAttemptToolCall[]
  toolCallsOmitted: number
  normalizations: ReviewVerdictNormalization[]
  verdictSource: ReviewVerdictSource | null
  outcome: ReviewAttemptOutcome
  failureDetail: string | null
}

export interface ReviewDiagnostics {
  schemaVersion: typeof REVIEW_DIAGNOSTICS_SCHEMA_VERSION
  attempts: ReviewAttemptDiagnostic[]
}

/** 字段顺序固定，与安全边界和历史视图契约一致。 */
export interface HistoryRecord {
  schemaVersion: typeof HISTORY_SCHEMA_VERSION
  id: string
  sessionId: string
  toolName: string
  callId: string | null
  approvalReason: string
  arguments: string | null
  createdAt: number
  updatedAt: number
  status: HistoryStatus
  outcome: HistoryOutcome | null
  decidedBy: HistoryDecider | null
  verdict: HistoryVerdict | null
  failureCode: string | null
  failureDetail: string | null
  delegationReason: string | null
  model: HistoryModel | null
  config: HistoryConfig | null
  evidence: HistoryEvidence | null
  usage: UsageSummary | null
  times: HistoryTimes
  diagnostics?: ReviewDiagnostics | null
}

export interface HistorySnapshot {
  available: boolean
  limit: number
  records: HistoryRecord[]
}

/**
 * 开始一条记录的输入。id 与 now 由 Host 适配器显式注入（例如 UUID 与时钟），
 * 纯工厂不读取系统时钟或随机源，保证测试确定性。
 */
export interface HistoryCreateInput {
  id: string
  sessionId: string
  toolName: string
  callId?: string | null | undefined
  approvalReason?: string | null | undefined
  arguments?: unknown
  now: number
}

export type HistoryTimesPatch = {
  [K in keyof HistoryTimes]?: HistoryTimes[K] | undefined
}

/**
 * 可更新的字段白名单：身份（id/sessionId/toolName/callId/schemaVersion）与
 * createdAt 不可改写；未列出的字段即使出现在运行时对象中也会被忽略。
 */
export interface HistoryRecordPatch {
  approvalReason?: string | undefined
  arguments?: string | null | undefined
  updatedAt?: number | undefined
  status?: HistoryStatus | undefined
  outcome?: HistoryOutcome | null | undefined
  decidedBy?: HistoryDecider | null | undefined
  verdict?: HistoryVerdict | null | undefined
  failureCode?: string | null | undefined
  failureDetail?: string | null | undefined
  delegationReason?: string | null | undefined
  model?: HistoryModel | null | undefined
  config?: HistoryConfig | null | undefined
  evidence?: HistoryEvidence | null | undefined
  usage?: UsageSummary | null | undefined
  times?: HistoryTimesPatch | undefined
  diagnostics?: ReviewDiagnostics | null | undefined
}

/** historyModel 只需要实际生效的三个路由字段。 */
export interface HistoryModelSource {
  reviewerProvider?: string | undefined
  reviewerModel?: string | undefined
  reviewerReasoningEffort?: string | null | undefined
}

type HistoryConfigSource = Pick<
  Settings,
  | 'recentUserMessages'
  | 'recentToolCalls'
  | 'maxUserMessageChars'
  | 'maxToolCallSummaryChars'
  | 'reviewerMaxRounds'
  | 'reviewerReasonLanguage'
  | 'reviewerTimeoutMs'
  | 'failurePolicy'
  | 'reviewerDenyPolicy'
>

/** 与核心证据结构兼容的最小只读形状，用于提取统计而不复制正文。 */
export interface HistoryEvidenceItem {
  truncated?: boolean | undefined
}

export interface HistoryEvidenceInput {
  recentUserMessages?: readonly HistoryEvidenceItem[] | null | undefined
  recentToolCalls?: readonly HistoryEvidenceItem[] | null | undefined
  pending?: { originalChars?: number | null | undefined } | null | undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isHistoryStatus(value: unknown): value is HistoryStatus {
  return typeof value === 'string' && (HISTORY_STATUSES as readonly string[]).includes(value)
}

function isHistoryDecider(value: unknown): value is HistoryDecider {
  return typeof value === 'string' && (HISTORY_DECIDERS as readonly string[]).includes(value)
}

/**
 * 创建内存中的 reviewing 记录；结论、决定者与快照字段一律为 null，
 * 不伪造结论、不读取系统时钟或随机源。id 与 now 必须由调用方注入。
 */
export function createHistoryRecord(input: HistoryCreateInput): HistoryRecord {
  if (!isRecord(input)) throw new TypeError('history record input must be an object')
  const rawId = input.id
  const id =
    typeof rawId === 'string' ? rawId : rawId === undefined || rawId === null ? '' : String(rawId)
  if (id.length === 0) throw new TypeError('history record id must be a non-empty string')
  if (!isFiniteNumber(input.now)) {
    throw new TypeError('history record now must be a finite number')
  }
  const now = input.now
  const rawSession = input.sessionId
  const rawTool = input.toolName
  const rawCallId = input.callId
  return {
    schemaVersion: HISTORY_SCHEMA_VERSION,
    id,
    sessionId:
      typeof rawSession === 'string'
        ? rawSession
        : rawSession === undefined || rawSession === null
          ? ''
          : String(rawSession),
    toolName:
      typeof rawTool === 'string'
        ? rawTool
        : rawTool === undefined || rawTool === null
          ? ''
          : String(rawTool),
    callId: rawCallId === undefined || rawCallId === null ? null : String(rawCallId),
    approvalReason: typeof input.approvalReason === 'string' ? input.approvalReason : '',
    // 只有字符串参数进入快照；非字符串输入不猜测序列化结果。
    arguments: typeof input.arguments === 'string' ? input.arguments : null,
    createdAt: now,
    updatedAt: now,
    status: 'reviewing',
    outcome: null,
    decidedBy: null,
    verdict: null,
    failureCode: null,
    failureDetail: null,
    delegationReason: null,
    model: null,
    config: null,
    evidence: null,
    usage: null,
    times: { requestedAt: now },
  }
}

function copyVerdict(value: HistoryVerdict | null): HistoryVerdict | null {
  if (value === null) return null
  if (!isRecord(value)) return null
  const decision = value.decision
  const reason = value.reason
  if (decision !== 'allow' && decision !== 'deny') return null
  if (typeof reason !== 'string') return null
  // 仅复制两个契约字段，丢弃模型原始块等额外内容。
  return { decision, reason }
}

function copyModel(value: HistoryModel | null): HistoryModel | null {
  if (value === null) return null
  if (!isRecord(value)) return null
  return {
    provider: typeof value.provider === 'string' ? value.provider : '',
    model: typeof value.model === 'string' ? value.model : '',
    reasoningEffort: typeof value.reasoningEffort === 'string' ? value.reasoningEffort : '',
  }
}

function copyConfig(value: HistoryConfig | null): HistoryConfig | null {
  if (value === null) return null
  if (!isRecord(value)) return null
  const recentUserMessages = value.recentUserMessages
  const recentToolCalls = value.recentToolCalls
  const maxUserMessageChars = value.maxUserMessageChars
  const maxToolCallSummaryChars = value.maxToolCallSummaryChars
  const reviewerMaxRounds = value.reviewerMaxRounds
  const reviewerReasonLanguage = value.reviewerReasonLanguage
  const reviewerTimeoutMs = value.reviewerTimeoutMs
  const failurePolicy = value.failurePolicy
  const reviewerDenyPolicy = value.reviewerDenyPolicy
  if (
    !isFiniteNumber(recentUserMessages) ||
    !isFiniteNumber(recentToolCalls) ||
    !isFiniteNumber(maxUserMessageChars) ||
    !isFiniteNumber(maxToolCallSummaryChars) ||
    !isFiniteNumber(reviewerMaxRounds) ||
    (reviewerReasonLanguage !== 'auto' &&
      reviewerReasonLanguage !== 'zh' &&
      reviewerReasonLanguage !== 'en') ||
    !isFiniteNumber(reviewerTimeoutMs) ||
    (failurePolicy !== 'ask-human' && failurePolicy !== 'deny') ||
    (reviewerDenyPolicy !== undefined &&
      reviewerDenyPolicy !== 'deny' &&
      reviewerDenyPolicy !== 'ask-human')
  ) {
    return null
  }
  const config: HistoryConfig = {
    recentUserMessages,
    recentToolCalls,
    maxUserMessageChars,
    maxToolCallSummaryChars,
    reviewerMaxRounds,
    reviewerReasonLanguage,
    reviewerTimeoutMs,
    failurePolicy,
  }
  if (reviewerDenyPolicy !== undefined) config.reviewerDenyPolicy = reviewerDenyPolicy
  return config
}

function copyEvidenceSnapshot(value: HistoryEvidence | null): HistoryEvidence | null {
  if (value === null) return null
  if (!isRecord(value)) return null
  return {
    userMessages: isCount(value.userMessages) ? value.userMessages : 0,
    toolCalls: isCount(value.toolCalls) ? value.toolCalls : 0,
    pendingArgsChars: isCount(value.pendingArgsChars) ? value.pendingArgsChars : 0,
    truncated: value.truncated === true,
  }
}

function copyUsage(value: UsageSummary | null): UsageSummary | null {
  if (value === null) return null
  if (!isRecord(value)) return null
  const requests = isCount(value.requests) ? value.requests : 0
  const reported = isCount(value.reported) ? value.reported : 0
  const missing = isCount(value.missing) ? value.missing : 0
  const rounds: UsageRound[] = []
  if (Array.isArray(value.rounds)) {
    for (const entry of value.rounds) {
      if (!isRecord(entry)) continue
      const round: UsageRound = { request: isCount(entry.request) ? entry.request : 0 }
      for (const field of USAGE_FIELDS) {
        const count = entry[field]
        if (isCount(count)) round[field] = count
      }
      rounds.push(round)
    }
  }
  const summary: UsageSummary = { requests, reported, missing, rounds }
  for (const field of USAGE_FIELDS) {
    const count = value[field]
    if (isCount(count)) summary[field] = count
  }
  return summary
}

function oneOf<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (values as readonly string[]).includes(value)
}

function diagnosticLabel(value: unknown, maxChars: number): string {
  if (typeof value !== 'string') return ''
  return value.replace(/[\u0000-\u001f\u007f]/gu, '?').slice(0, maxChars)
}

function copyToolCallDiagnostics(value: unknown): ReviewAttemptToolCall[] {
  if (!Array.isArray(value)) return []
  const calls: ReviewAttemptToolCall[] = []
  for (const entry of value.slice(0, 16)) {
    if (!isRecord(entry)) continue
    const name = entry.name
    const argsChars = entry.argsChars
    const argsFingerprint = entry.argsFingerprint
    if (
      typeof name !== 'string' ||
      !isCount(argsChars) ||
      typeof argsFingerprint !== 'string' ||
      !/^[0-9a-f]{16}$/u.test(argsFingerprint)
    ) {
      continue
    }
    calls.push({
      name: diagnosticLabel(name, 64),
      argsChars,
      argsFingerprint,
    })
  }
  return calls
}

function copyNormalizations(value: unknown): ReviewVerdictNormalization[] {
  if (!Array.isArray(value)) return []
  const result: ReviewVerdictNormalization[] = []
  for (const entry of value.slice(0, 8)) {
    if (!oneOf(REVIEW_VERDICT_NORMALIZATIONS, entry) || result.includes(entry)) continue
    result.push(entry)
  }
  return result
}

function copyAttemptDiagnostic(value: unknown): ReviewAttemptDiagnostic | undefined {
  if (!isRecord(value) || !Array.isArray(value.toolCalls)) return undefined
  const request = value.request
  const phase = value.phase
  const finish = value.finish
  const blocks = value.blocks
  const textChars = value.textChars
  const reasoningChars = value.reasoningChars
  const textShape = value.textShape
  const omitted = value.toolCallsOmitted
  const verdictSource = value.verdictSource
  const outcome = value.outcome
  const failureDetail = value.failureDetail
  if (
    !isCount(request) ||
    request < 1 ||
    !oneOf(REVIEW_ATTEMPT_PHASES, phase) ||
    !oneOf(REVIEW_ATTEMPT_FINISHES, finish) ||
    !isRecord(blocks) ||
    !isCount(blocks.text) ||
    !isCount(blocks.reasoning) ||
    !isCount(blocks.toolCalls) ||
    !isCount(textChars) ||
    !isCount(reasoningChars) ||
    !isCount(omitted) ||
    !(textShape === null || oneOf(REVIEW_TEXT_SHAPES, textShape)) ||
    !(verdictSource === null || verdictSource === 'tool-call' || verdictSource === 'plain-text') ||
    !oneOf(REVIEW_ATTEMPT_OUTCOMES, outcome) ||
    !(
      failureDetail === null ||
      (typeof failureDetail === 'string' && /^[a-z][a-z0-9_]{0,79}$/u.test(failureDetail))
    )
  ) {
    return undefined
  }
  return {
    request,
    phase,
    finish,
    blocks: {
      text: blocks.text,
      reasoning: blocks.reasoning,
      toolCalls: blocks.toolCalls,
    },
    textChars,
    reasoningChars,
    textShape,
    toolCalls: copyToolCallDiagnostics(value.toolCalls),
    toolCallsOmitted: omitted,
    normalizations: copyNormalizations(value.normalizations),
    verdictSource,
    outcome,
    failureDetail,
  }
}

/** 只复制脱敏诊断契约字段；原始回复/参数等额外键不会进入历史。 */
function copyReviewDiagnostics(value: unknown): ReviewDiagnostics | null | undefined {
  if (value === null) return null
  if (
    !isRecord(value) ||
    value.schemaVersion !== REVIEW_DIAGNOSTICS_SCHEMA_VERSION ||
    !Array.isArray(value.attempts)
  ) {
    return undefined
  }
  const attempts: ReviewAttemptDiagnostic[] = []
  for (const entry of value.attempts.slice(0, 64)) {
    const attempt = copyAttemptDiagnostic(entry)
    if (attempt !== undefined) attempts.push(attempt)
  }
  return { schemaVersion: REVIEW_DIAGNOSTICS_SCHEMA_VERSION, attempts }
}

function finiteOr(value: unknown, fallback: number | undefined): number | undefined {
  return isFiniteNumber(value) ? value : fallback
}

function mergeTimes(base: HistoryTimes, patch: HistoryTimesPatch | undefined): HistoryTimes {
  const requestedAt = finiteOr(patch?.requestedAt, base.requestedAt) ?? base.requestedAt
  const merged: HistoryTimes = { requestedAt }
  const evidenceReadyAt = finiteOr(patch?.evidenceReadyAt, base.evidenceReadyAt)
  if (evidenceReadyAt !== undefined) merged.evidenceReadyAt = evidenceReadyAt
  const reviewStartedAt = finiteOr(patch?.reviewStartedAt, base.reviewStartedAt)
  if (reviewStartedAt !== undefined) merged.reviewStartedAt = reviewStartedAt
  const verdictAt = finiteOr(patch?.verdictAt, base.verdictAt)
  if (verdictAt !== undefined) merged.verdictAt = verdictAt
  const delegatedAt = finiteOr(patch?.delegatedAt, base.delegatedAt)
  if (delegatedAt !== undefined) merged.delegatedAt = delegatedAt
  const finishedAt = finiteOr(patch?.finishedAt, base.finishedAt)
  if (finishedAt !== undefined) merged.finishedAt = finishedAt
  return merged
}

function nullableText(value: unknown, fallback: string | null): string | null {
  if (value === undefined) return fallback
  if (value === null) return null
  return typeof value === 'string' ? value : fallback
}

/**
 * 返回更新后的新记录，不修改入参；times 按键合并而不是整体替换。
 * 只接受契约字段，嵌套快照也复制为受控形状，避免调用方后续修改或额外字段污染历史。
 */
export function updateHistoryRecord(
  record: HistoryRecord,
  patch: HistoryRecordPatch = {},
): HistoryRecord {
  if (!isRecord(record)) throw new TypeError('history record must be an object')
  const source: HistoryRecordPatch = isRecord(patch) ? patch : {}
  let status = record.status
  if (source.status !== undefined) {
    if (!isHistoryStatus(source.status)) throw new TypeError('history status is invalid')
    status = source.status
  }
  const outcome =
    source.outcome === undefined
      ? record.outcome
      : source.outcome === null
        ? null
        : historyOutcomeOf(source.outcome)
  const decidedBy =
    source.decidedBy === undefined
      ? record.decidedBy
      : source.decidedBy === null
        ? null
        : isHistoryDecider(source.decidedBy)
          ? source.decidedBy
          : null
  const updated: HistoryRecord = {
    schemaVersion: record.schemaVersion,
    id: record.id,
    sessionId: record.sessionId,
    toolName: record.toolName,
    callId: record.callId,
    approvalReason:
      typeof source.approvalReason === 'string' ? source.approvalReason : record.approvalReason,
    arguments: nullableText(source.arguments, record.arguments),
    createdAt: record.createdAt,
    updatedAt: isFiniteNumber(source.updatedAt) ? source.updatedAt : record.updatedAt,
    status,
    outcome,
    decidedBy,
    verdict: source.verdict === undefined ? record.verdict : copyVerdict(source.verdict),
    failureCode: nullableText(source.failureCode, record.failureCode),
    failureDetail: nullableText(source.failureDetail, record.failureDetail),
    delegationReason: nullableText(source.delegationReason, record.delegationReason),
    model: source.model === undefined ? record.model : copyModel(source.model),
    config: source.config === undefined ? record.config : copyConfig(source.config),
    evidence:
      source.evidence === undefined ? record.evidence : copyEvidenceSnapshot(source.evidence),
    usage: source.usage === undefined ? record.usage : copyUsage(source.usage),
    times: mergeTimes(record.times, source.times),
  }
  if (source.diagnostics !== undefined) {
    const diagnostics = copyReviewDiagnostics(source.diagnostics)
    if (diagnostics !== undefined) updated.diagnostics = diagnostics
  } else if (record.diagnostics !== undefined) {
    const diagnostics = copyReviewDiagnostics(record.diagnostics)
    if (diagnostics !== undefined) updated.diagnostics = diagnostics
  }
  return updated
}

/** 路由快照只取实际生效的 provider/model/reasoningEffort。 */
export function historyModel(settings: HistoryModelSource | null | undefined): HistoryModel {
  return {
    provider: typeof settings?.reviewerProvider === 'string' ? settings.reviewerProvider : '',
    model: typeof settings?.reviewerModel === 'string' ? settings.reviewerModel : '',
    reasoningEffort:
      typeof settings?.reviewerReasoningEffort === 'string' ? settings.reviewerReasoningEffort : '',
  }
}

/** 配置快照不含 historyLimit，也不重复模型路由字段。 */
export function historyConfig(settings: HistoryConfigSource): HistoryConfig {
  return {
    recentUserMessages: settings.recentUserMessages,
    recentToolCalls: settings.recentToolCalls,
    maxUserMessageChars: settings.maxUserMessageChars,
    maxToolCallSummaryChars: settings.maxToolCallSummaryChars,
    reviewerMaxRounds: settings.reviewerMaxRounds,
    reviewerReasonLanguage: settings.reviewerReasonLanguage,
    reviewerTimeoutMs: settings.reviewerTimeoutMs,
    failurePolicy: settings.failurePolicy,
    reviewerDenyPolicy: settings.reviewerDenyPolicy,
  }
}

/** 证据只保留统计，不复制消息正文、工具参数、工作目录/工作区根或审批原因文本。 */
export function historyEvidence(
  evidence: HistoryEvidenceInput | null | undefined,
): HistoryEvidence {
  const rawUsers = evidence?.recentUserMessages
  const rawTools = evidence?.recentToolCalls
  const users: readonly HistoryEvidenceItem[] = Array.isArray(rawUsers) ? rawUsers : []
  const tools: readonly HistoryEvidenceItem[] = Array.isArray(rawTools) ? rawTools : []
  const rawPendingChars = evidence?.pending?.originalChars
  const pendingArgsChars = isCount(rawPendingChars) ? rawPendingChars : 0
  const truncated = [...users, ...tools].some(
    (item: unknown) =>
      item !== null &&
      typeof item === 'object' &&
      (item as { truncated?: unknown }).truncated === true,
  )
  return {
    userMessages: users.length,
    toolCalls: tools.length,
    pendingArgsChars,
    truncated,
  }
}

/** 未知或缺失结果统一视为无法判定（unavailable），绝不乐观映射为允许。 */
export function historyOutcomeOf(value: unknown): HistoryOutcome {
  return typeof value === 'string' && (HISTORY_OUTCOMES as readonly string[]).includes(value)
    ? (value as HistoryOutcome)
    : 'unavailable'
}

function retentionLimit(limit: unknown): number {
  return typeof limit === 'number' && Number.isSafeInteger(limit) && limit > 0 ? limit : 1
}

function isRetainedRecord(value: unknown): value is HistoryRecord {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    value.id.length > 0 &&
    typeof value.sessionId === 'string' &&
    isFiniteNumber(value.createdAt) &&
    isHistoryStatus(value.status)
  )
}

/**
 * 按 createdAt 倒序、id 倒序（稳定确定性）排列，裁剪到有界数量。
 * 非法/负/非整数 limit 回退为 1；无效记录被忽略；不修改入参数组和记录。
 */
export function boundHistoryRecords(records: unknown, limit: unknown): HistoryRecord[] {
  if (!Array.isArray(records)) return []
  const safeLimit = retentionLimit(limit)
  return records
    .filter(isRetainedRecord)
    .sort((left, right) => {
      return (
        right.createdAt - left.createdAt || String(right.id).localeCompare(String(left.id))
      )
    })
    .slice(0, safeLimit)
}

/** 按记录 id 替换同一 id 的已有记录，再按保留策略排序裁剪。 */
export function upsertHistoryRecords(
  records: unknown,
  record: HistoryRecord,
  limit: unknown,
): HistoryRecord[] {
  const current: unknown[] = Array.isArray(records) ? records : []
  const recordId =
    isRecord(record) && typeof record.id === 'string' && record.id.length > 0
      ? record.id
      : undefined
  const kept =
    recordId === undefined
      ? [...current]
      : current.filter((item) => !(isRecord(item) && item.id === recordId))
  return boundHistoryRecords(recordId === undefined ? kept : [...kept, record], limit)
}
