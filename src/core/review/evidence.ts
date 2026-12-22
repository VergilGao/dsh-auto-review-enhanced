import { ReviewFailure } from '../errors.js'

const NON_TEXT_USER_PLACEHOLDER = '[non-text user message part omitted]'
const EVIDENCE_SCHEMA = 'auto-review-evidence/v2' as const

export type EvidenceSandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access'
export type EvidenceRequestedSandbox = EvidenceSandboxMode | 'unknown'

export interface TruncatedText {
  text: string
  originalChars: number
  truncated: boolean
  omittedChars: number
}

export interface EvidenceUserMessage {
  seq: number
  text: string
  originalChars: number
  truncated: boolean
  omittedChars: number
}

export interface EvidenceToolCall {
  seq: number
  tool: string
  arguments: string
  originalChars: number
  truncated: boolean
  omittedChars: number
}

export interface EvidencePendingCall {
  seq: number
  callId: string
  tool: string
  arguments: string
  originalChars: number
  truncated: boolean
  omittedChars: number
  approvalReason: string
}

export interface ReviewEvidence {
  schema: 'auto-review-evidence/v2'
  /** 权威的 workspace-write 可写根；不是通用操作系统权限边界。 */
  workspaceRoot: string
  /** 命令启动目录；供比较目标路径使用，不自行定义权限边界。 */
  launchCwd: string
  baselineSandbox: 'workspace-write'
  /** 从待审参数读取的显式请求；未知/畸形值不猜测。 */
  requestedSandbox: EvidenceRequestedSandbox
  /** 主机平台短标签，如 win32；未知值记为 unknown。 */
  platform: string
  recentUserMessages: EvidenceUserMessage[]
  recentToolCalls: EvidenceToolCall[]
  pending: EvidencePendingCall
}

export interface EvidenceLimits {
  recentUserMessages: number
  recentToolCalls: number
  maxUserMessageChars: number
  maxToolCallSummaryChars: number
}

export interface EvidenceInput {
  toolName?: string
  callId?: string
  /** 命令启动目录。 */
  cwd?: string
  /** 宿主提供的权威 workspace-write 根；缺失时仅回退到 cwd。 */
  workspaceRoot?: string | undefined
  /** 宿主平台标识；只接受短标识并规范为小写。 */
  platform?: string | undefined
  approvalReason?: string
  /** 仅作为调用方兼容字段存在；输出始终固定为 workspace-write。 */
  baselineSandbox?: 'workspace-write'
  limits?: EvidenceLimits
}

/**
 * 会话事件进入核心时的最小形状。
 * 事件内容来自宿主日志，未被视为可信数据；这里只声明可读字段，
 * data 由证据构建器按运行时形状收窄，适配器负责投影宿主事件。
 */
export interface SessionEvent {
  type?: string
  seq?: number
  data?: unknown
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function requestedSandboxFrom(argumentsText: string): EvidenceRequestedSandbox {
  let parsed: unknown
  try {
    parsed = JSON.parse(argumentsText)
  } catch {
    return 'unknown'
  }
  if (!isRecord(parsed)) return 'unknown'
  if (!Object.hasOwn(parsed, 'sandbox_permissions') || parsed.sandbox_permissions === null) {
    return 'workspace-write'
  }
  const requested = parsed.sandbox_permissions
  return requested === 'read-only' ||
    requested === 'workspace-write' ||
    requested === 'danger-full-access'
    ? requested
    : 'unknown'
}

function evidencePlatform(value: unknown): string {
  if (typeof value !== 'string') return 'unknown'
  const platform = value.trim().toLowerCase()
  return /^[a-z0-9][a-z0-9_-]{0,31}$/u.test(platform) ? platform : 'unknown'
}

function eventRecord(event: unknown): Record<string, unknown> | undefined {
  return isRecord(event) ? event : undefined
}

function eventData(event: unknown): Record<string, unknown> | undefined {
  const record = eventRecord(event)
  return record !== undefined && isRecord(record.data) ? record.data : undefined
}

// 缺失或非有限 seq 使用输入下标，保证排序确定且输出可序列化。
function eventSeq(event: unknown, fallback: number): number {
  const record = eventRecord(event)
  const seq = record?.seq
  return typeof seq === 'number' && Number.isFinite(seq) ? seq : fallback
}

function argumentText(value: unknown): string {
  if (typeof value === 'string') return value
  try {
    const rendered = JSON.stringify(value)
    return rendered === undefined ? 'null' : rendered
  } catch {
    return String(value)
  }
}

function userMessageText(data: unknown): string {
  if (!isRecord(data)) return ''
  const content = data.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((block) => {
      if (isRecord(block) && block.type === 'text' && typeof block.text === 'string') {
        return block.text
      }
      return NON_TEXT_USER_PLACEHOLDER
    })
    .join('\n')
}

/**
 * 按字符预算裁剪文本并标注省略量。
 * 截断结果保留完整省略标记；当预算极小而无法同时容纳前缀和标记时，
 * 仍保留标记和原始长度信息，避免调用方误以为文本未截断。
 */
export function truncateText(text: string, maxChars: number): TruncatedText {
  const original = String(text)
  if (!Number.isSafeInteger(maxChars) || maxChars < 0) {
    throw new TypeError('maxChars must be a non-negative safe integer')
  }
  if (original.length <= maxChars) {
    return {
      text: original,
      originalChars: original.length,
      truncated: false,
      omittedChars: 0,
    }
  }

  const omittedAtLimit = original.length - maxChars
  const suffixAtLimit = `…[+${omittedAtLimit} chars]`
  // 实际设置的最小预算远大于标记长度；直接调用本函数时仍要暴露省略标记。
  if (maxChars < suffixAtLimit.length + 1) {
    return {
      text: original.slice(0, maxChars) + suffixAtLimit,
      originalChars: original.length,
      truncated: true,
      omittedChars: omittedAtLimit,
    }
  }

  let keep = Math.min(maxChars, original.length - 1)
  while (keep > 0) {
    const omitted = original.length - keep
    const suffix = `…[+${omitted} chars]`
    if (keep + suffix.length <= maxChars) {
      return {
        text: original.slice(0, keep) + suffix,
        originalChars: original.length,
        truncated: true,
        omittedChars: omitted,
      }
    }
    keep -= 1
  }

  return {
    text: `…[+${original.length} chars]`,
    originalChars: original.length,
    truncated: true,
    omittedChars: original.length,
  }
}

function invalidLimits(): ReviewFailure {
  return new ReviewFailure('INVALID_SETTINGS', 'evidence limits are invalid')
}

/**
 * 构造有界审查证据。
 * 只采用真实用户消息（source.kind === 'user'）与历史工具调用；当前待审调用
 * 必须按 callId + 工具名唯一匹配，其参数永不截断。历史项逐条裁剪并记录
 * 原始长度与省略量；达不到唯一匹配时失败关闭，不向审查模型提供模糊证据。
 */
export function buildEvidence(events: readonly SessionEvent[], input: EvidenceInput): ReviewEvidence {
  const rawLimits: unknown = input?.limits
  if (!isRecord(rawLimits)) throw invalidLimits()
  const recentMessageCount = rawLimits.recentUserMessages
  const recentToolCount = rawLimits.recentToolCalls
  const maxUserChars = rawLimits.maxUserMessageChars
  const maxToolChars = rawLimits.maxToolCallSummaryChars
  if (
    !isNonNegativeSafeInteger(recentMessageCount) ||
    !isNonNegativeSafeInteger(recentToolCount) ||
    !isNonNegativeSafeInteger(maxUserChars) ||
    !isNonNegativeSafeInteger(maxToolChars)
  ) {
    throw invalidLimits()
  }

  // 总是复制后排序，绝不改动调用方数组或事件对象；seq 相同时保持输入顺序。
  const ordered = [...(events ?? [])]
    .map((event, index) => ({ event, index }))
    .sort((left, right) => {
      const leftSeq = eventSeq(left.event, left.index)
      const rightSeq = eventSeq(right.event, right.index)
      return leftSeq - rightSeq || left.index - right.index
    })

  const userEvents = ordered.filter(({ event }) => {
    if (eventRecord(event)?.type !== 'user/message') return false
    const data = eventData(event)
    const source = data !== undefined && isRecord(data.source) ? data.source : undefined
    return source?.kind === 'user'
  })
  const recentUserMessages = (recentMessageCount === 0 ? [] : userEvents.slice(-recentMessageCount)).map(
    ({ event, index }) => {
      const fullText = userMessageText(eventData(event))
      const truncated = truncateText(fullText, maxUserChars)
      return {
        seq: eventSeq(event, index),
        text: truncated.text,
        originalChars: truncated.originalChars,
        truncated: truncated.truncated,
        omittedChars: truncated.omittedChars,
      }
    },
  )

  const toolEvents = ordered.filter(({ event }) => eventRecord(event)?.type === 'tool/call')
  const rawCallId: unknown = input?.callId
  const hasCallId = rawCallId !== undefined && rawCallId !== null && rawCallId !== ''
  const pendingMatches = hasCallId
    ? toolEvents.filter(({ event }) => {
        const data = eventData(event)
        return data?.callId === rawCallId && data?.name === input?.toolName
      })
    : []
  const pendingMatch = pendingMatches[0]
  if (pendingMatch === undefined || pendingMatches.length !== 1) {
    throw new ReviewFailure(
      'PENDING_CALL_NOT_FOUND',
      pendingMatches.length === 0
        ? 'the pending tool call is missing from the session log'
        : 'the pending tool call is ambiguous in the session log',
    )
  }

  const historicalCalls = toolEvents.filter(({ event }) => eventData(event)?.callId !== rawCallId)
  const recentToolCalls = (recentToolCount === 0 ? [] : historicalCalls.slice(-recentToolCount)).map(
    ({ event, index }) => {
      const data = eventData(event)
      const fullArguments = argumentText(data?.arguments)
      const truncated = truncateText(fullArguments, maxToolChars)
      return {
        seq: eventSeq(event, index),
        tool: String(data?.name ?? ''),
        arguments: truncated.text,
        originalChars: truncated.originalChars,
        truncated: truncated.truncated,
        omittedChars: truncated.omittedChars,
      }
    },
  )

  const pendingData = eventData(pendingMatch.event)
  const pendingArguments = argumentText(pendingData?.arguments)
  const pending: EvidencePendingCall = {
    seq: eventSeq(pendingMatch.event, pendingMatch.index),
    callId: String(rawCallId),
    tool: String(pendingData?.name ?? ''),
    arguments: pendingArguments,
    originalChars: pendingArguments.length,
    truncated: false,
    omittedChars: 0,
    approvalReason: typeof input?.approvalReason === 'string' ? input.approvalReason : '',
  }

  const launchCwd = typeof input?.cwd === 'string' ? input.cwd : ''
  const workspaceRoot =
    typeof input?.workspaceRoot === 'string' && input.workspaceRoot.trim().length > 0
      ? input.workspaceRoot
      : launchCwd

  return {
    schema: EVIDENCE_SCHEMA,
    workspaceRoot,
    launchCwd,
    // 工作区模式固定；不接受调用方覆盖基线沙箱。
    baselineSandbox: 'workspace-write',
    requestedSandbox: requestedSandboxFrom(pendingArguments),
    platform: evidencePlatform(input?.platform),
    recentUserMessages,
    recentToolCalls,
    pending,
  }
}
