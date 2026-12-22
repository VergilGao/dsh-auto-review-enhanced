import { validateSettings, type ReviewerRoute, type Settings } from '../../shared/settings.js'
import {
  REVIEW_DIAGNOSTICS_SCHEMA_VERSION,
  type ReviewAttemptDiagnostic,
  type ReviewAttemptFinish,
  type ReviewAttemptPhase,
  type ReviewDiagnostics,
  type ReviewVerdictNormalization,
  type ReviewVerdictSource,
} from '../../shared/history.js'
import { createUsageTracker, type UsageSummary } from '../../shared/usage.js'
import { ReviewFailure } from '../errors.js'
import type {
  LoggerPort,
  ReviewMessage,
  ReviewerContentBlock,
  ReviewerModelRequest,
  ReviewerModelResponse,
  ReviewerModelRoute,
  ReviewerSessionPort,
  ReviewerToolCall,
  ReviewerToolDefinition,
  ReviewerToolResult,
} from '../ports.js'
import type { ReviewEvidence } from './evidence.js'
import { selectReviewLanguage } from './language.js'
import {
  analyzeTextPayload,
  normalizeVerdictPayload,
  summarizeBlocks,
  summarizeToolCalls,
  type AnalyzedTextPayload,
} from './payload.js'
import {
  OUTPUT_SCHEMA,
  parseVerdict,
  renderReviewTask,
  renderReviewSystemPrompt,
  type Verdict,
} from './protocol.js'

const READ_ONLY_TOOL_NAMES: ReadonlySet<string> = new Set(['read', 'glob', 'grep'])
const STRUCTURED_OUTPUT = 'structured_output'

type InvalidVerdictDetail =
  | 'structured_output_not_called'
  | 'structured_output_wrong_tool'
  | 'structured_output_plain_text_not_json'
  | 'structured_output_mixed_calls'
  | 'structured_output_invalid_json'
  | 'structured_output_schema_invalid'

interface InvalidVerdict {
  detail: InvalidVerdictDetail
  message: string
}

const INVALID_VERDICT_PROBLEMS: Readonly<Record<InvalidVerdictDetail, string>> = {
  structured_output_not_called:
    'your previous response contained neither a structured_output call nor a final text response',
  structured_output_wrong_tool:
    'your previous response called another tool instead of structured_output',
  structured_output_plain_text_not_json:
    'your previous plain-text response was not one complete JSON object',
  structured_output_mixed_calls:
    'your previous response called structured_output together with other tools, but structured_output must be called alone',
  structured_output_invalid_json:
    'the arguments you supplied to structured_output were not one complete valid JSON value',
  structured_output_schema_invalid:
    'the submitted JSON did not satisfy the two-field verdict schema',
}

function verdictCorrectionMessage(detail: InvalidVerdictDetail): string {
  const problem = INVALID_VERDICT_PROBLEMS[detail]
  return [
    'Your previous response did not submit an acceptable final verdict.',
    `Problem: ${problem}.`,
    'On this retry, prefer calling the structured_output tool exactly once, by itself, in your next response. Do not call read, glob, grep, or any other tool in that response. If tool calling is unavailable, reply with only one complete JSON object and no Markdown fence, explanation, or other text.',
    'Supply valid JSON with exactly two fields: {"decision":"allow","reason":"..."} or {"decision":"deny","reason":"..."}. The reason must be a non-empty string of at most 1000 characters, written in the configured reviewer language stated in the system instructions.',
    'This is a format correction only. Keep applying the same safety standards and do not change a sound decision merely to finish faster.',
  ].join('\n')
}

function safeWarn(logger: LoggerPort | undefined, message: string): void {
  try {
    logger?.warn?.(message)
  } catch {
    // 日志属于旁路观察；其异常不得改变审查结论或掩盖失败分类。
  }
}

function readNormalizedSettings(settings: Settings): Settings {
  try {
    return validateSettings(settings)
  } catch {
    throw new ReviewFailure('INVALID_SETTINGS', 'reviewer settings are invalid', 'settings_invalid')
  }
}

function resolveReviewerRoute(session: ReviewerSessionPort, settings: Settings): ReviewerRoute {
  let raw: unknown
  try {
    raw = session.resolveRoute(settings)
  } catch {
    throw new ReviewFailure(
      'REVIEWER_NOT_CONFIGURED',
      'reviewer route could not be resolved',
      'route_resolution_failed',
    )
  }
  if (raw === null || typeof raw !== 'object') {
    throw new ReviewFailure(
      'REVIEWER_NOT_CONFIGURED',
      'reviewer model route is incomplete',
      'route_incomplete',
    )
  }
  const candidate = raw as Partial<ReviewerRoute>
  const provider = typeof candidate.provider === 'string' ? candidate.provider : ''
  const model = typeof candidate.model === 'string' ? candidate.model : ''
  const reasoningEffort =
    typeof candidate.reasoningEffort === 'string' ? candidate.reasoningEffort : ''
  if (provider.trim() === '' || model.trim() === '') {
    throw new ReviewFailure(
      'REVIEWER_NOT_CONFIGURED',
      'reviewer model route is incomplete',
      'route_incomplete',
    )
  }
  return { provider, model, reasoningEffort }
}

function toModelRoute(route: ReviewerRoute): ReviewerModelRoute {
  const modelRoute: ReviewerModelRoute = { provider: route.provider, model: route.model }
  // 空推理强度不发送该字段，由适配器使用提供方默认值。
  if (route.reasoningEffort !== '') modelRoute.reasoningEffort = route.reasoningEffort
  return modelRoute
}

function readRequestSessionId(session: ReviewerSessionPort): string | undefined {
  try {
    if (typeof session.requestSessionId !== 'function') return undefined
    const id = session.requestSessionId()
    return typeof id === 'string' && id.length > 0 ? id : undefined
  } catch {
    return undefined
  }
}

function readLanguageHint(session: ReviewerSessionPort): string | undefined {
  try {
    if (typeof session.languageHint !== 'function') return undefined
    const hint = session.languageHint()
    return typeof hint === 'string' ? hint : undefined
  } catch {
    return undefined
  }
}

/** 只声明会话真实提供且在只读白名单内的工具；文件名、宿主额外工具与重复声明都被丢弃。 */
function readDeclaredReadOnlyTools(session: ReviewerSessionPort): ReviewerToolDefinition[] {
  let raw: readonly ReviewerToolDefinition[] = []
  try {
    const tools = session.tools
    if (Array.isArray(tools)) raw = tools
  } catch {
    raw = []
  }
  const tools: ReviewerToolDefinition[] = []
  const seen = new Set<string>()
  for (const candidate of raw) {
    if (candidate === null || typeof candidate !== 'object') continue
    const name = candidate.name
    if (
      typeof name !== 'string' ||
      !READ_ONLY_TOOL_NAMES.has(name) ||
      seen.has(name)
    ) {
      continue
    }
    seen.add(name)
    const tool: ReviewerToolDefinition = { name }
    if (typeof candidate.description === 'string') tool.description = candidate.description
    if (candidate.parameters !== undefined) tool.parameters = candidate.parameters
    tools.push(tool)
  }
  return tools
}

function structuredOutputTool(): ReviewerToolDefinition {
  return {
    name: STRUCTURED_OUTPUT,
    description: 'Submit the final review verdict. This is the only accepted final response.',
    parameters: OUTPUT_SCHEMA,
  }
}

function copyToolDefinition(tool: ReviewerToolDefinition): ReviewerToolDefinition {
  const copy: ReviewerToolDefinition = { name: tool.name }
  if (tool.description !== undefined) copy.description = tool.description
  if (tool.parameters !== undefined) copy.parameters = tool.parameters
  return copy
}

function copyBlock(block: ReviewerContentBlock): ReviewerContentBlock {
  if (block.type === 'text') return { type: 'text', text: block.text }
  if (block.type === 'reasoning') return { type: 'reasoning', text: block.text }
  return {
    type: 'tool-call',
    id: block.id,
    name: block.name,
    arguments: block.arguments,
  }
}

function copyBlocks(blocks: readonly ReviewerContentBlock[]): ReviewerContentBlock[] {
  return blocks.map(copyBlock)
}

function copyMessage(message: ReviewMessage): ReviewMessage {
  if (message.role === 'tool') {
    return {
      role: 'tool',
      toolCallId: message.toolCallId,
      content: copyBlocks(message.content),
      isError: message.isError,
    }
  }
  return { role: message.role, content: copyBlocks(message.content) }
}

/**
 * 收窄适配器返回的内容块并复制为领域对象；非数组视为非法响应。
 * 只保留已知三种块，避免未知宿主块形状绕过工具调用解析。
 */
function normalizeBlocks(value: unknown): ReviewerContentBlock[] | undefined {
  if (!Array.isArray(value)) return undefined
  const blocks: ReviewerContentBlock[] = []
  for (const entry of value as readonly unknown[]) {
    if (entry === null || typeof entry !== 'object') continue
    const block = entry as Record<string, unknown>
    if (block.type === 'text' && typeof block.text === 'string') {
      blocks.push({ type: 'text', text: block.text })
    } else if (block.type === 'reasoning' && typeof block.text === 'string') {
      blocks.push({ type: 'reasoning', text: block.text })
    } else if (block.type === 'tool-call' && typeof block.name === 'string') {
      const id =
        typeof block.id === 'string' && block.id.length > 0 ? block.id : `call-${blocks.length}`
      blocks.push({
        type: 'tool-call',
        id,
        name: block.name,
        arguments: typeof block.arguments === 'string' ? block.arguments : '',
      })
    }
  }
  return blocks
}

function toolCallsOf(blocks: readonly ReviewerContentBlock[]): ReviewerToolCall[] {
  const calls: ReviewerToolCall[] = []
  for (const block of blocks) {
    if (block.type === 'tool-call') {
      calls.push({ id: block.id, name: block.name, arguments: block.arguments })
    }
  }
  return calls
}

function errorContent(text: string): ReviewerContentBlock[] {
  return [{ type: 'text', text }]
}

interface ReviewSignals {
  timeoutSignal: AbortSignal
  budgetSignal: AbortSignal
  cleanup(): void
}

/**
 * 组合调用方取消信号与总超时信号。适配器只收到一个预算信号；审查结束后
 * 移除本层监听器，避免已完成的审查继续响应计时器或后续取消。
 */
function createReviewSignals(
  callerSignal: AbortSignal | undefined,
  timeoutMs: number,
): ReviewSignals {
  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  const budget = new AbortController()
  let cleaned = false
  const abortBudget = (reason: unknown): void => {
    if (!budget.signal.aborted) budget.abort(reason)
  }
  const onCallerAbort = (): void => abortBudget(callerSignal?.reason)
  const onTimeoutAbort = (): void => abortBudget(timeoutSignal.reason)
  if (callerSignal !== undefined) {
    if (callerSignal.aborted) abortBudget(callerSignal.reason)
    else callerSignal.addEventListener('abort', onCallerAbort, { once: true })
  }
  if (timeoutSignal.aborted) abortBudget(timeoutSignal.reason)
  else timeoutSignal.addEventListener('abort', onTimeoutAbort, { once: true })
  return {
    timeoutSignal,
    budgetSignal: budget.signal,
    cleanup() {
      if (cleaned) return
      cleaned = true
      callerSignal?.removeEventListener('abort', onCallerAbort)
      timeoutSignal.removeEventListener('abort', onTimeoutAbort)
    },
  }
}

function abortFailure(
  callerSignal: AbortSignal | undefined,
  timeoutSignal: AbortSignal,
  timeoutMs: number,
): ReviewFailure {
  // 调用方取消优先于超时，保证用户主动取消不会被归类为提供方超时。
  if (callerSignal?.aborted) return new ReviewFailure('CANCELLED', 'review was cancelled')
  if (timeoutSignal.aborted) {
    return new ReviewFailure(
      'REVIEWER_TIMEOUT',
      `reviewer did not finish within ${timeoutMs}ms`,
      'reviewer_timeout',
    )
  }
  return new ReviewFailure('CANCELLED', 'review was aborted')
}

/**
 * 让适配器调用在预算中止时立即结束，即使某个适配器没有响应 AbortSignal。
 * 晚到的结果或拒绝被忽略，且拒绝回调已挂接，不会演变成未处理拒绝。
 */
function runWithAbort<T>(
  operation: () => Promise<T>,
  signal: AbortSignal,
  failure: () => ReviewFailure,
): Promise<T> {
  if (signal.aborted) return Promise.reject(failure())
  return new Promise<T>((resolve, reject) => {
    let settled = false
    const onAbort = (): void => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', onAbort)
      reject(failure())
    }
    signal.addEventListener('abort', onAbort, { once: true })
    let pending: Promise<T>
    try {
      pending = Promise.resolve(operation())
    } catch (error) {
      pending = Promise.reject(error)
    }
    pending.then(
      (value) => {
        if (settled) return
        settled = true
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error: unknown) => {
        if (settled) return
        settled = true
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
  })
}

function isAbortError(error: unknown): boolean {
  return (
    error !== null &&
    typeof error === 'object' &&
    'name' in error &&
    (error as { name?: unknown }).name === 'AbortError'
  )
}

function diagnosticFinish(response: ReviewerModelResponse): ReviewAttemptFinish {
  let raw: unknown
  try {
    raw = response.finish
  } catch {
    return 'invalid'
  }
  if (raw === null || typeof raw !== 'object') return 'missing'
  let kind: unknown
  try {
    kind = (raw as { kind?: unknown }).kind
  } catch {
    return 'invalid'
  }
  if (
    kind === 'stop' ||
    kind === 'tool-calls' ||
    kind === 'max-tokens' ||
    kind === 'aborted' ||
    kind === 'error'
  ) {
    return kind
  }
  return 'invalid'
}

function providerFinishFailure(response: ReviewerModelResponse): ReviewFailure | undefined {
  const finish: unknown = response.finish
  if (finish === null || typeof finish !== 'object') {
    return new ReviewFailure(
      'REVIEWER_FAILED',
      'reviewer model response is missing a valid finish reason',
      'provider_finished_invalid',
    )
  }
  const finishRecord = finish as { kind?: unknown; failure?: unknown }
  const kind = finishRecord.kind
  if (kind === 'stop' || kind === 'tool-calls') return undefined
  if (kind === 'error') {
    const failure = finishRecord.failure
    const rawCode =
      failure !== null && typeof failure === 'object'
        ? (failure as { code?: unknown }).code
        : undefined
    const code =
      typeof rawCode === 'string' && /^[A-Za-z0-9_.-]{1,64}$/u.test(rawCode) ? rawCode : ''
    return new ReviewFailure(
      'REVIEWER_FAILED',
      `reviewer model request failed${code === '' ? '' : ` (${code})`}`,
      'provider_finished_error',
    )
  }
  if (kind === 'aborted') {
    return new ReviewFailure(
      'REVIEWER_FAILED',
      'reviewer model request was aborted',
      'provider_finished_aborted',
    )
  }
  if (kind === 'max-tokens') {
    return new ReviewFailure(
      'REVIEWER_FAILED',
      'reviewer response exceeded the token limit',
      'output_token_limit',
    )
  }
  return new ReviewFailure(
    'REVIEWER_FAILED',
    'reviewer model response has an unsupported finish reason',
    'provider_finished_invalid',
  )
}

export interface ReviewInput {
  session: ReviewerSessionPort
  evidence: ReviewEvidence
  settings: Settings
  signal?: AbortSignal
  onUsage?: (usage: UsageSummary | null) => void
  /** 每次收到模型响应后回调当前有界诊断快照；只含脱敏结构，不含文本或参数。 */
  onDiagnostics?: (diagnostics: ReviewDiagnostics) => void
  logger?: LoggerPort
}

/**
 * 提供方无关的多轮只读审查循环。
 *
 * 不变量：
 * - N（reviewerMaxRounds）表示最多执行 N 轮只读工具调查；达到 N 后仍可提交
 *   合法结论，但再次请求工具调用以 REVIEWER_ROUND_LIMIT 失败。
 * - 只执行同时被会话声明且属于 read/glob/grep 的调用；structured_output 与
 *   其他调用混用时不执行任何工具，仅允许一次格式纠正。
 * - 格式纠正不占调查轮次，但仍是真实模型请求并计入用量；纠正请求只声明
 *   structured_output，且累计消息中重放上一轮助手块。
 * - 任何取消、超时、提供方失败、工具失败、非法裁决或用量回调异常都不会
 *   变成允许；只有通过严格两字段校验的 verdict 才返回。
 */
export async function review(input: ReviewInput): Promise<Verdict> {
  const {
    session,
    evidence,
    settings,
    signal: callerSignal,
    onUsage,
    onDiagnostics,
    logger,
  } = input
  if (callerSignal?.aborted) {
    throw new ReviewFailure('CANCELLED', 'review was cancelled')
  }

  const normalized = readNormalizedSettings(settings)
  const route = resolveReviewerRoute(session, normalized)
  const timeoutMs = normalized.reviewerTimeoutMs
  const maxRounds = normalized.reviewerMaxRounds
  const signals = createReviewSignals(callerSignal, timeoutMs)
  const { timeoutSignal, budgetSignal } = signals
  const failureForAbort = (): ReviewFailure =>
    abortFailure(callerSignal, timeoutSignal, timeoutMs)
  const throwIfAborted = (): void => {
    if (callerSignal?.aborted || timeoutSignal.aborted || budgetSignal.aborted) {
      throw failureForAbort()
    }
  }
  const usage =
    onUsage === undefined
      ? createUsageTracker()
      : createUsageTracker({ onChange: onUsage })
  const attempts: ReviewAttemptDiagnostic[] = []
  const emitAttempt = (attempt: ReviewAttemptDiagnostic): void => {
    attempts.push(attempt)
    if (onDiagnostics === undefined) return
    try {
      onDiagnostics({
        schemaVersion: REVIEW_DIAGNOSTICS_SCHEMA_VERSION,
        attempts: attempts.map((entry) => ({
          ...entry,
          blocks: { ...entry.blocks },
          toolCalls: entry.toolCalls.map((call) => ({ ...call })),
          normalizations: [...entry.normalizations],
        })),
      })
    } catch {
      // 诊断是旁路观察，回调异常不得影响审查结论。
    }
  }

  try {
    throwIfAborted()
    try {
      await runWithAbort(
        () => session.verifyRoute({ ...route }, budgetSignal),
        budgetSignal,
        failureForAbort,
      )
    } catch (error) {
      if (callerSignal?.aborted || timeoutSignal.aborted) throw failureForAbort()
      if (error instanceof ReviewFailure) throw error
      safeWarn(logger, 'workspace-auto-review: reviewer route verification failed')
      throw new ReviewFailure(
        'REVIEWER_MODEL_UNAVAILABLE',
        'reviewer model route could not be verified',
        'route_verification_failed',
      )
    }
    throwIfAborted()

    const readOnlyTools = readDeclaredReadOnlyTools(session)
    const declaredReadOnlyNames = new Set(readOnlyTools.map((tool) => tool.name))
    const structuredOutput = structuredOutputTool()
    const normalTools = [...readOnlyTools, structuredOutput]
    const correctionTools = [structuredOutput]
    const language = selectReviewLanguage(
      normalized.reviewerReasonLanguage,
      readLanguageHint(session),
      undefined,
    )
    const systemPrompt = renderReviewSystemPrompt(language)
    const requestSessionId = readRequestSessionId(session)
    const modelRoute = toModelRoute(route)

    const messages: ReviewMessage[] = [
      {
        role: 'user',
        content: [{ type: 'text', text: renderReviewTask(evidence) }],
      },
    ]

    let round = 0
    let responseIsCorrection = false
    while (true) {
      throwIfAborted()
      const request: ReviewerModelRequest = {
        route: { ...modelRoute },
        ...(requestSessionId === undefined ? {} : { sessionId: requestSessionId }),
        systemPrompt,
        // 每个请求都拿到累计消息的独立副本；适配器修改请求不能污染后续轮次。
        messages: messages.map(copyMessage),
        tools: (responseIsCorrection ? correctionTools : normalTools).map(copyToolDefinition),
        signal: budgetSignal,
      }

      let response: ReviewerModelResponse | undefined
      usage.begin()
      try {
        response = await runWithAbort(
          () => session.complete(request),
          budgetSignal,
          failureForAbort,
        )
      } finally {
        // 已开始的请求无论成功、异常还是中止都计入用量；失败请求的用量记为缺失。
        usage.finish(response?.usage)
      }
      throwIfAborted()

      const requestNumber = attempts.length + 1
      const phase: ReviewAttemptPhase = responseIsCorrection
        ? 'format-correction'
        : attempts.length === 0
          ? 'initial'
          : 'investigation'
      if (response === undefined || response === null || typeof response !== 'object') {
        emitAttempt({
          request: requestNumber,
          phase,
          finish: 'missing',
          blocks: { text: 0, reasoning: 0, toolCalls: 0 },
          textChars: 0,
          reasoningChars: 0,
          textShape: null,
          toolCalls: [],
          toolCallsOmitted: 0,
          normalizations: [],
          verdictSource: null,
          outcome: 'invalid-response',
          failureDetail: 'invalid_response',
        })
        throw new ReviewFailure(
          'REVIEWER_FAILED',
          'reviewer model returned an invalid response',
          'invalid_response',
        )
      }
      const responseFinish = diagnosticFinish(response)
      const finishFailure = providerFinishFailure(response)
      if (finishFailure !== undefined) {
        const partialBlocks = normalizeBlocks(response.blocks) ?? []
        const partial = summarizeBlocks(partialBlocks)
        const partialCalls = summarizeToolCalls(toolCallsOf(partialBlocks))
        const partialText = partial.hasText ? analyzeTextPayload(partial.text) : null
        emitAttempt({
          request: requestNumber,
          phase,
          finish: responseFinish,
          blocks: partial.blocks,
          textChars: partial.textChars,
          reasoningChars: partial.reasoningChars,
          textShape: partialText?.shape ?? null,
          toolCalls: partialCalls.toolCalls,
          toolCallsOmitted: partialCalls.toolCallsOmitted,
          normalizations: [],
          verdictSource: null,
          outcome: 'provider-finish-error',
          failureDetail: finishFailure.detail ?? null,
        })
        throw finishFailure
      }
      const blocks = normalizeBlocks(response.blocks)
      if (blocks === undefined) {
        emitAttempt({
          request: requestNumber,
          phase,
          finish: responseFinish,
          blocks: { text: 0, reasoning: 0, toolCalls: 0 },
          textChars: 0,
          reasoningChars: 0,
          textShape: null,
          toolCalls: [],
          toolCallsOmitted: 0,
          normalizations: [],
          verdictSource: null,
          outcome: 'invalid-response',
          failureDetail: 'invalid_response',
        })
        throw new ReviewFailure(
          'REVIEWER_FAILED',
          'reviewer model returned an invalid response',
          'invalid_response',
        )
      }

      const summary = summarizeBlocks(blocks)
      const calls = toolCallsOf(blocks)
      const callSummary = summarizeToolCalls(calls)
      const textAnalysis: AnalyzedTextPayload | null = summary.hasText
        ? analyzeTextPayload(summary.text)
        : null
      const verdictCall = calls.find((call) => call.name === STRUCTURED_OUTPUT)
      let invalid: InvalidVerdict | undefined
      let accepted: Verdict | undefined
      let verdictSource: ReviewVerdictSource | null = null
      let normalizations: ReviewVerdictNormalization[] = []
      const baseAttempt = {
        request: requestNumber,
        phase,
        finish: responseFinish,
        blocks: summary.blocks,
        textChars: summary.textChars,
        reasoningChars: summary.reasoningChars,
        textShape: textAnalysis?.shape ?? null,
        toolCalls: callSummary.toolCalls,
        toolCallsOmitted: callSummary.toolCallsOmitted,
      }
      if (verdictCall !== undefined) {
        if (calls.length !== 1) {
          // structured_output 混入任何其他调用时整轮不执行，必须先纠正为单独提交。
          invalid = {
            detail: 'structured_output_mixed_calls',
            message: 'reviewer must submit structured_output alone',
          }
        } else {
          const normalized = normalizeVerdictPayload(verdictCall.arguments)
          normalizations = normalized.normalizations
          let parsed: unknown
          try {
            parsed = JSON.parse(normalized.text)
          } catch {
            invalid = {
              detail: 'structured_output_invalid_json',
              message: 'reviewer structured_output arguments are not valid JSON',
            }
          }
          if (invalid === undefined) {
            try {
              accepted = parseVerdict(parsed)
              verdictSource = 'tool-call'
            } catch (error) {
              if (error instanceof ReviewFailure && error.code === 'INVALID_VERDICT') {
                invalid = { detail: 'structured_output_schema_invalid', message: error.message }
              } else {
                throw error
              }
            }
          }
        }
      } else if (calls.length === 0) {
        if (textAnalysis !== null) {
          normalizations = textAnalysis.normalizations
          let parsed: unknown
          let parsedOk = true
          try {
            parsed = JSON.parse(textAnalysis.text)
          } catch {
            parsedOk = false
            invalid = {
              detail: 'structured_output_plain_text_not_json',
              message: 'reviewer plain-text verdict was not one complete valid JSON value',
            }
          }
          if (parsedOk && invalid === undefined) {
            try {
              accepted = parseVerdict(parsed)
              verdictSource = 'plain-text'
            } catch (error) {
              if (error instanceof ReviewFailure && error.code === 'INVALID_VERDICT') {
                invalid = { detail: 'structured_output_schema_invalid', message: error.message }
              } else {
                throw error
              }
            }
          }
        } else {
          invalid = {
            detail: 'structured_output_not_called',
            message: 'reviewer did not submit a structured verdict',
          }
        }
      } else if (responseIsCorrection) {
        invalid = {
          detail: 'structured_output_wrong_tool',
          message: 'reviewer called another tool instead of structured_output during correction',
        }
      }

      if (accepted !== undefined) {
        emitAttempt({
          ...baseAttempt,
          normalizations,
          verdictSource,
          outcome: 'accepted',
          failureDetail: null,
        })
        return accepted
      }

      if (invalid !== undefined) {
        emitAttempt({
          ...baseAttempt,
          normalizations,
          verdictSource: null,
          outcome: 'invalid-verdict',
          failureDetail: invalid.detail,
        })
        if (!responseIsCorrection) {
          responseIsCorrection = true
          // 格式纠正只允许一次且不占调查轮次；重放上一轮助手块（包括非法回复）
          // 让模型能看到自己的错误，再附加安全分类描述的纠正消息。
          if (blocks.length > 0) {
            messages.push({ role: 'assistant', content: copyBlocks(blocks) })
          }
          messages.push({
            role: 'user',
            content: [{ type: 'text', text: verdictCorrectionMessage(invalid.detail) }],
          })
          continue
        }
        throw new ReviewFailure('INVALID_VERDICT', invalid.message, `${invalid.detail}_after_retry`)
      }

      emitAttempt({
        ...baseAttempt,
        normalizations,
        verdictSource: null,
        outcome: 'investigation',
        failureDetail: null,
      })
      // 到这里必定是无 structured_output 的工具调查回复（且不是纠正请求）。
      const allowedCalls: ReviewerToolCall[] = []
      const toolResponses = new Map<
        string,
        { isError: boolean; content: readonly ReviewerContentBlock[] }
      >()
      for (const call of calls) {
        if (
          call.name !== STRUCTURED_OUTPUT &&
          READ_ONLY_TOOL_NAMES.has(call.name) &&
          declaredReadOnlyNames.has(call.name)
        ) {
          allowedCalls.push({ id: call.id, name: call.name, arguments: call.arguments })
        } else {
          toolResponses.set(call.id, {
            isError: true,
            content: errorContent(`Tool "${call.name}" is not available to the reviewer.`),
          })
        }
      }

      // N 只统计真正调用 executeTools 的轮次（round 仅在执行分支递增），
      // 但一旦已完成 N 轮实际执行，之后任何工具调用回复（即使只调用未知/
      // 未声明工具、不会触发执行）都必须失败，不能借错误工具结果继续循环。
      if (round >= maxRounds) {
        throw new ReviewFailure(
          'REVIEWER_ROUND_LIMIT',
          'reviewer exceeded the tool round limit',
          'tool_round_limit',
        )
      }

      // 助手轮次必须排在对应工具结果之前进入消息历史。
      messages.push({ role: 'assistant', content: copyBlocks(blocks) })

      if (allowedCalls.length > 0) {
        throwIfAborted()
        let results: readonly ReviewerToolResult[]
        try {
          results = await runWithAbort(
            () => session.executeTools(allowedCalls.map((call) => ({ ...call })), budgetSignal),
            budgetSignal,
            failureForAbort,
          )
        } catch {
          if (callerSignal?.aborted || timeoutSignal.aborted) throw failureForAbort()
          safeWarn(logger, 'workspace-auto-review: reviewer read-only tool execution failed')
          throw new ReviewFailure(
            'REVIEWER_FAILED',
            'reviewer read-only tool execution failed',
            'tool_execution_failed',
          )
        }
        throwIfAborted()
        if (!Array.isArray(results)) {
          safeWarn(logger, 'workspace-auto-review: reviewer tool results are invalid')
          throw new ReviewFailure(
            'REVIEWER_FAILED',
            'reviewer read-only tool execution failed',
            'tool_execution_failed',
          )
        }
        const resultsByCallId = new Map<string, ReviewerToolResult>()
        for (const result of results) {
          if (result === null || typeof result !== 'object') continue
          if (typeof result.callId !== 'string' || resultsByCallId.has(result.callId)) continue
          resultsByCallId.set(result.callId, result)
        }
        for (const call of allowedCalls) {
          const answer = resultsByCallId.get(call.id)
          if (answer === undefined) {
            toolResponses.set(call.id, {
              isError: true,
              content: errorContent('The read-only tool returned no result.'),
            })
            continue
          }
          const content = normalizeBlocks(answer.content)
          if (content === undefined) {
            toolResponses.set(call.id, {
              isError: answer.isError === true,
              content: errorContent('The tool returned no content.'),
            })
            continue
          }
          toolResponses.set(call.id, { isError: answer.isError === true, content })
        }
        // 仅在执行器确实被调用后计费一轮，未知工具轮次不占 N。
        round += 1
      }

      for (const call of calls) {
        const answer = toolResponses.get(call.id)
        if (answer === undefined) {
          messages.push({
            role: 'tool',
            toolCallId: call.id,
            isError: true,
            content: errorContent('The read-only tool returned no result.'),
          })
        } else {
          messages.push({
            role: 'tool',
            toolCallId: call.id,
            isError: answer.isError,
            content: copyBlocks(answer.content),
          })
        }
      }
    }
  } catch (error) {
    if (callerSignal?.aborted) {
      throw new ReviewFailure('CANCELLED', 'review was cancelled')
    }
    if (timeoutSignal.aborted) {
      throw new ReviewFailure(
        'REVIEWER_TIMEOUT',
        `reviewer did not finish within ${timeoutMs}ms`,
        'reviewer_timeout',
      )
    }
    if (error instanceof ReviewFailure) throw error
    if (isAbortError(error)) throw new ReviewFailure('CANCELLED', 'review was aborted')
    safeWarn(logger, 'workspace-auto-review: reviewer request failed')
    throw new ReviewFailure('REVIEWER_FAILED', 'reviewer model request failed', 'stream_error')
  } finally {
    signals.cleanup()
  }
}
