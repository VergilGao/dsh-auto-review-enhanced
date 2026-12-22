import {
  historyConfig,
  historyEvidence,
  historyModel,
  historyOutcomeOf,
  updateHistoryRecord,
  type HistoryRecord,
  type HistoryRecordPatch,
} from '../../shared/history.js'
import {
  settingsKey,
  validateSettings,
  type ReviewerRoute,
  type Settings,
} from '../../shared/settings.js'
import { ReviewFailure } from '../errors.js'
import { assertHistoryTransition } from '../history/ledger.js'
import type {
  ApprovalInvocation,
  ApprovalOutcome,
  DenialNotice,
  HistoryJournal,
  LoggerPort,
  ReviewerSessionPort,
} from '../ports.js'
import { buildEvidence, type ReviewEvidence } from '../review/evidence.js'
import type { ReviewInput } from '../review/reviewer.js'
import type { Verdict } from '../review/protocol.js'
import { createDenialTracker } from './denial-window.js'

const DENIAL_REASON_TTL_MS = 60_000
const DENIAL_REASON_MAX_CHARS = 1200

export interface ApprovalGateOptions {
  readSettings: () => Settings
  /** 与核心 `review()` 同型；由组合根注入真实实现，测试注入内存假件。 */
  review: (input: ReviewInput) => Promise<Verdict>
  /** 历史不可用时显式传 null：仍可转人工，但绝不能自动允许。 */
  history: HistoryJournal<HistoryRecord> | null
  /** 时间来源必须由调用方注入；核心不读取系统时钟。 */
  now: () => number
  logger?: LoggerPort | undefined
}

export interface ApprovalGate {
  handle(req: ApprovalInvocation): Promise<ApprovalOutcome>
  takeDenialReason(sessionId: string, callId: string): string | undefined
  takeDenialNotice(sessionId: string, callId: string): DenialNotice | undefined
  dispose(): Promise<void>
}

type LogLevel = 'debug' | 'info' | 'warn' | 'error'

interface PendingDenialNotice {
  notice: DenialNotice
  at: number
}

function logSafely(logger: LoggerPort | undefined, level: LogLevel, message: string): void {
  try {
    // 日志只是旁路观察；任何异常都不得改变审批决定或掩盖失败分类。
    logger?.[level]?.(`workspace-auto-review: ${message}`)
  } catch {
    // ignore logger failures
  }
}

/**
 * 从会话端口解析本次实际使用的路由。跟随模式由端口结合当前代理路由得出，
 * 因此门用它同时做预检与历史快照，而不是直接读取设置里的独立路由字段。
 */
function readResolvedRoute(
  reviewer: ApprovalInvocation['reviewer'],
  settings: Settings,
): ReviewerRoute | undefined {
  const raw: unknown = reviewer.resolveRoute(settings)
  if (raw === null || typeof raw !== 'object') return undefined
  const candidate = raw as Partial<ReviewerRoute>
  const provider = typeof candidate.provider === 'string' ? candidate.provider : ''
  const model = typeof candidate.model === 'string' ? candidate.model : ''
  const reasoningEffort =
    typeof candidate.reasoningEffort === 'string' ? candidate.reasoningEffort : ''
  if (provider.trim() === '' || model.trim() === '') return undefined
  return { provider, model, reasoningEffort }
}

/** 核心 review() 已严格校验裁决；门再做一次结构检查，避免注入实现绕过判定。 */
function readVerdict(value: unknown): Verdict | undefined {
  if (value === null || typeof value !== 'object') return undefined
  const candidate = value as { decision?: unknown; reason?: unknown }
  if (candidate.decision !== 'allow' && candidate.decision !== 'deny') return undefined
  if (typeof candidate.reason !== 'string' || candidate.reason.trim().length === 0) {
    return undefined
  }
  return { decision: candidate.decision, reason: candidate.reason }
}

function sameRoute(left: ReviewerRoute, right: ReviewerRoute): boolean {
  return (
    left.provider === right.provider &&
    left.model === right.model &&
    left.reasoningEffort === right.reasoningEffort
  )
}

/**
 * 把本次预检得到的有效路由锁定给核心审查循环使用。`review()` 内部会再次向
 * 会话端口查询路由；若直接传原始端口，跟随模式下代理路由变化会让实际审查
 * 路由与历史快照、资格校验看到的路由不一致。路由变化由门在检查点判定失效。
 */
function lockReviewerSession(
  session: ReviewerSessionPort,
  route: ReviewerRoute,
): ReviewerSessionPort {
  const lockedRoute: ReviewerRoute = { ...route }
  return {
    resolveRoute: () => ({ ...lockedRoute }),
    get tools() {
      return session.tools
    },
    languageHint: () => session.languageHint(),
    requestSessionId: () => {
      const requestSessionId = session.requestSessionId
      return typeof requestSessionId === 'function' ? requestSessionId.call(session) : undefined
    },
    verifyRoute: (candidateRoute, signal) => session.verifyRoute(candidateRoute, signal),
    complete: (request) => session.complete(request),
    executeTools: (calls, signal) => session.executeTools(calls, signal),
  }
}

/**
 * 审批门：预检 → 证据 → 审查 → 终态落盘 → 本次结论。
 *
 * 不变量：
 * - 只有有效的 reviewer allow、请求未取消、预设与 settingsKey 未变化，且终态历史
 *   保存成功，才返回 allowed-once；结论从不缓存。
 * - 预检失败、路由不可用/不完整、证据不可用始终转人工，不受 failurePolicy 影响。
 * - 历史写入失败绝不自动允许：deny 拒绝并尝试记录 failure-policy，ask-human 转人工。
 * - 人工 next() 只在委托路径调用一次；委托前先持久化 delegated，释放活动句柄后
 *   再等待下游答复，使 dispose 不必等待人工回复。
 * - 日志、历史更新或用量回调异常都不得改变审批决定。
 */
export function createApprovalGate(options: ApprovalGateOptions): ApprovalGate {
  const readSettings = options.readSettings
  const now = options.now
  if (typeof now !== 'function') {
    // 缺失时钟时构造即失败，绝不回退到系统时钟或默认放行。
    throw new TypeError('approval gate requires an injected now clock')
  }
  const history = options.history ?? null
  const logger = options.logger
  const denials = createDenialTracker({ now })
  const pendingDenialNotices = new Map<string, Map<string, PendingDenialNotice>>()

  let accepting = true
  const lifecycle = new AbortController()
  const active = new Set<Promise<void>>()
  let disposePromise: Promise<void> | undefined

  const log = (level: LogLevel, message: string): void => {
    logSafely(logger, level, message)
  }

  function pruneDenialReasons(at: number): void {
    for (const [sessionId, byCall] of pendingDenialNotices) {
      for (const [callId, entry] of byCall) {
        if (at - entry.at >= DENIAL_REASON_TTL_MS) byCall.delete(callId)
      }
      if (byCall.size === 0) pendingDenialNotices.delete(sessionId)
    }
  }

  function rememberDenial(
    sessionId: string,
    callId: string | undefined,
    notice: DenialNotice,
  ): void {
    if (
      sessionId.length === 0 ||
      callId === undefined ||
      callId.length === 0
    ) {
      return
    }
    const at = now()
    pruneDenialReasons(at)
    let byCall = pendingDenialNotices.get(sessionId)
    if (byCall === undefined) {
      byCall = new Map<string, PendingDenialNotice>()
      pendingDenialNotices.set(sessionId, byCall)
    }
    // 拒绝反馈只供下一次工具结果提示使用，理由长度有界且一次性消费。
    const reason =
      typeof notice.reason === 'string' && notice.reason.length > 0
        ? notice.reason.slice(0, DENIAL_REASON_MAX_CHARS)
        : undefined
    const stored: DenialNotice =
      reason === undefined ? { kind: notice.kind } : { kind: notice.kind, reason }
    byCall.set(callId, { notice: stored, at })
  }

  function takeDenialNotice(sessionId: string, callId: string): DenialNotice | undefined {
    if (typeof sessionId !== 'string' || typeof callId !== 'string') return undefined
    const byCall = pendingDenialNotices.get(sessionId)
    if (byCall === undefined) return undefined
    const entry = byCall.get(callId)
    if (entry === undefined) return undefined
    byCall.delete(callId)
    if (byCall.size === 0) pendingDenialNotices.delete(sessionId)
    // 取后即删；即使已过期也不会留给同一调用的后续请求。
    if (now() - entry.at >= DENIAL_REASON_TTL_MS) return undefined
    return entry.notice
  }

  function takeDenialReason(sessionId: string, callId: string): string | undefined {
    return takeDenialNotice(sessionId, callId)?.reason
  }

  function currentlySelected(req: ApprovalInvocation): boolean {
    try {
      return req.isSelected() === true
    } catch {
      return false
    }
  }

  async function handle(req: ApprovalInvocation): Promise<ApprovalOutcome> {
    if (!accepting || !currentlySelected(req)) {
      // 非本插件请求或门已卸载：不记录、不阻塞，直接交回人工边界。
      try {
        return historyOutcomeOf(await req.next())
      } catch {
        log('error', 'human approval answerer failed')
        return 'unavailable'
      }
    }

    const sessionId = typeof req.sessionId === 'string' ? req.sessionId : ''
    const toolName = typeof req.toolName === 'string' ? req.toolName : ''
    const approvalReason = typeof req.approvalReason === 'string' ? req.approvalReason : ''
    const callId =
      typeof req.callId === 'string' && req.callId.trim().length > 0 ? req.callId : undefined

    let released = false
    let resolveActive = (): void => {}
    const activePromise = new Promise<void>((resolve) => {
      resolveActive = resolve
    })
    active.add(activePromise)
    const releaseActive = (): void => {
      if (released) return
      released = true
      active.delete(activePromise)
      resolveActive()
    }

    let record: HistoryRecord | null = null
    if (history !== null) {
      try {
        // begin 只在内存中创建 reviewing 记录；任何结论都必须先落盘才能生效。
        record = history.begin({
          sessionId,
          toolName,
          callId,
          approvalReason,
          now: now(),
        })
      } catch {
        log('warn', 'history begin failed code=HISTORY_UNAVAILABLE')
        record = null
      }
    }

    let lockedSettingsKey: string | undefined
    let lockedRoute: ReviewerRoute | undefined

    const remember = (patch: HistoryRecordPatch, allowReopen = false): boolean => {
      if (record === null) return false
      try {
        const candidate = updateHistoryRecord(record, { ...patch, updatedAt: now() })
        if (candidate.status !== record.status && !allowReopen) {
          assertHistoryTransition(record.status, candidate.status)
        }
        record = candidate
        return true
      } catch {
        // 历史只是审计旁路：更新失败不改变审批结果；allowReopen 只用于撤销未返回的 allow。
        log('warn', 'history record update failed code=HISTORY_UNAVAILABLE')
        return false
      }
    }

    const saveRecord = async (patch: HistoryRecordPatch, allowReopen = false): Promise<boolean> => {
      const updated = remember(patch, allowReopen)
      const target = record
      if (history === null || target === null || !updated) {
        log('warn', 'history write skipped code=HISTORY_UNAVAILABLE')
        return false
      }
      let closed: boolean
      try {
        closed = history.closed
      } catch {
        closed = true
      }
      if (closed) {
        log('warn', 'history write skipped code=HISTORY_CLOSED')
        return false
      }
      try {
        await history.save(target)
        return true
      } catch {
        log('warn', 'history write failed code=HISTORY_UNAVAILABLE')
        return false
      }
    }

    const invalidated = (): boolean => {
      if (!accepting || lifecycle.signal.aborted) return true
      if (!currentlySelected(req)) return true
      if (lockedSettingsKey === undefined || lockedRoute === undefined) return true
      try {
        const latest = validateSettings(readSettings())
        if (settingsKey(latest) !== lockedSettingsKey) return true
        // 跟随模式的代理路由不在设置指纹里，必须实时重新解析并比较实际生效路由。
        const currentRoute = readResolvedRoute(req.reviewer, latest)
        return currentRoute === undefined || !sameRoute(currentRoute, lockedRoute)
      } catch {
        return true
      }
    }

    const cancel = async (): Promise<ApprovalOutcome> => {
      // 取消是明确的终态；即使历史已关闭也返回 cancelled，绝不变成允许。
      await saveRecord({
        status: 'settled',
        outcome: 'cancelled',
        decidedBy: 'system',
        times: { finishedAt: now() },
      })
      return 'cancelled'
    }

    const delegateHuman = async (
      reason: string,
      extra: HistoryRecordPatch = {},
      allowReopen = false,
      rejectionNotice: DenialNotice = { kind: 'human-direct' },
    ): Promise<ApprovalOutcome> => {
      if (req.signal?.aborted) return cancel()
      const delegatedAt = now()
      await saveRecord(
        {
          ...extra,
          status: 'delegated',
          outcome: null,
          decidedBy: null,
          delegationReason: reason,
          times: { ...(extra.times ?? {}), delegatedAt },
        },
        allowReopen,
      )
      // 委托记录写完后再次检查取消，避免把已取消的请求送进人工审批。
      if (req.signal?.aborted) return cancel()
      // 自此本插件不再拥有这次等待；dispose 不应被尚未回复的人工审批阻塞。
      releaseActive()
      let raw: unknown
      try {
        raw = await req.next()
      } catch {
        log('error', 'human approval answerer failed')
        raw = 'unavailable'
      }
      const outcome = historyOutcomeOf(raw)
      if (outcome === 'rejected') rememberDenial(sessionId, callId, rejectionNotice)
      await saveRecord({
        status: 'settled',
        outcome,
        decidedBy: 'human',
        times: { finishedAt: now() },
      })
      return outcome
    }

    const handleReviewFailure = async (
      error: unknown,
      settings: Settings,
    ): Promise<ApprovalOutcome> => {
      if (req.signal?.aborted) return cancel()
      const code = error instanceof ReviewFailure ? error.code : 'REVIEWER_FAILED'
      // detail 只保存核心产生的安全分类标签，绝不写入原始异常文本或模型输出。
      const detail =
        error instanceof ReviewFailure &&
        typeof error.detail === 'string' &&
        error.detail.length > 0
          ? error.detail
          : null
      remember({ failureDetail: detail })
      if (invalidated()) {
        log('info', `review ended after eligibility changed; asking a human code=${code}`)
        return delegateHuman('invalidated', { failureCode: code })
      }
      if (code === 'CANCELLED') return cancel()
      if (code === 'REVIEWER_MODEL_UNAVAILABLE' || code === 'REVIEWER_NOT_CONFIGURED') {
        log('warn', `reviewer route unavailable code=${code}; asking a human`)
        return delegateHuman(
          code === 'REVIEWER_NOT_CONFIGURED'
            ? 'reviewer-not-configured'
            : 'reviewer-model-unavailable',
          { failureCode: code },
        )
      }
      log('warn', `review failed code=${code}; failurePolicy=${settings.failurePolicy}`)
      if (settings.failurePolicy === 'deny') {
        rememberDenial(
          sessionId,
          callId,
          {
            kind: 'failure-policy',
            reason: `Automatic review failed (${code}); failurePolicy=deny rejected this call.`,
          },
        )
        await saveRecord({
          status: 'settled',
          outcome: 'rejected',
          decidedBy: 'failure-policy',
          failureCode: code,
          times: { finishedAt: now() },
        })
        return 'rejected'
      }
      return delegateHuman('review-failed', { failureCode: code })
    }

    try {
      if (req.signal?.aborted) return await cancel()

      let settings: Settings
      try {
        settings = validateSettings(readSettings())
        lockedSettingsKey = settingsKey(settings)
      } catch {
        log('warn', 'configuration is invalid; asking a human')
        return await delegateHuman('configuration-invalid', {
          failureCode: 'CONFIGURATION_INVALID',
        })
      }

      let route: ReviewerRoute | undefined
      try {
        route = readResolvedRoute(req.reviewer, settings)
      } catch {
        route = undefined
      }
      if (route === undefined) {
        log('warn', 'reviewer route is incomplete or unresolvable; asking a human')
        return await delegateHuman('reviewer-not-configured', {
          failureCode: 'REVIEWER_NOT_CONFIGURED',
        })
      }
      lockedRoute = route
      remember({
        model: historyModel({
          ...settings,
          reviewerProvider: route.provider,
          reviewerModel: route.model,
          reviewerReasoningEffort: route.reasoningEffort,
        }),
        config: historyConfig(settings),
      })

      if (callId === undefined) {
        log('warn', 'approval request has no callId; asking a human')
        return await delegateHuman('missing-call-id')
      }

      if (denials.isOpen(sessionId)) {
        log('info', 'consecutive denial window open; asking a human directly')
        return await delegateHuman('consecutive-denials')
      }

      const combinedSignal =
        req.signal === undefined
          ? lifecycle.signal
          : AbortSignal.any([req.signal, lifecycle.signal])

      let evidence: ReviewEvidence
      try {
        const context = await req.loadEvidenceContext(combinedSignal)
        if (req.signal?.aborted) return await cancel()
        if (invalidated()) {
          log('info', 'approval no longer eligible after evidence load; asking a human')
          return await delegateHuman('invalidated')
        }
        evidence = buildEvidence(context.events ?? [], {
          toolName,
          callId,
          cwd: context.cwd,
          workspaceRoot: context.workspaceRoot,
          platform: context.platform,
          approvalReason,
          baselineSandbox: 'workspace-write',
          limits: settings,
        })
        remember({
          arguments: evidence.pending.arguments,
          evidence: historyEvidence(evidence),
          times: { evidenceReadyAt: now() },
        })
      } catch (error) {
        if (req.signal?.aborted) return await cancel()
        if (invalidated()) {
          log('info', 'approval no longer eligible after evidence failure; asking a human')
          return await delegateHuman('invalidated')
        }
        const code = error instanceof ReviewFailure ? error.code : 'EVIDENCE_UNAVAILABLE'
        log('warn', `review evidence unavailable; asking a human code=${code}`)
        return await delegateHuman('evidence-unavailable', { failureCode: code })
      }

      if (req.signal?.aborted) return await cancel()
      if (invalidated()) {
        log('info', 'approval no longer eligible before reviewer; asking a human')
        return await delegateHuman('invalidated')
      }
      remember({ times: { reviewStartedAt: now() } })

      let rawVerdict: unknown
      try {
        const lockedReviewer = lockReviewerSession(req.reviewer, route)
        rawVerdict = await options.review({
          // 审查循环必须使用与快照和资格校验相同的锁定路由。
          session: lockedReviewer,
          evidence,
          settings,
          signal: combinedSignal,
          onUsage: (usage) => {
            remember({ usage })
          },
          onDiagnostics: (diagnostics) => {
            remember({ diagnostics })
          },
          ...(logger === undefined ? {} : { logger }),
        })
      } catch (error) {
        return await handleReviewFailure(error, settings)
      }

      const verdict = readVerdict(rawVerdict)
      if (verdict !== undefined) {
        remember({ verdict, times: { verdictAt: now() } })
      }
      if (req.signal?.aborted) return await cancel()
      if (invalidated()) {
        log('info', 'review verdict discarded after eligibility changed; asking a human')
        return await delegateHuman('invalidated')
      }
      if (verdict === undefined) {
        return await handleReviewFailure(
          new ReviewFailure('INVALID_VERDICT', 'reviewer returned an invalid verdict', 'invalid_verdict_result'),
          settings,
        )
      }

      if (verdict.decision === 'allow') {
        const beforeAllow = record
        const saved = await saveRecord({
          status: 'settled',
          outcome: 'allowed-once',
          decidedBy: 'reviewer',
          times: { finishedAt: now() },
        })
        if (!saved) {
          // 未落盘的 allow 不是终态：恢复原记录，后续拒绝或转人工按合法流转继续。
          record = beforeAllow
          if (req.signal?.aborted) return await cancel()
          if (settings.failurePolicy === 'deny') {
            rememberDenial(
              sessionId,
              callId,
              {
                kind: 'failure-policy',
                reason:
                  'The reviewer allowed this call, but its approval record could not be saved; failurePolicy=deny rejected this call.',
              },
            )
            await saveRecord({
              status: 'settled',
              outcome: 'rejected',
              decidedBy: 'failure-policy',
              failureCode: 'HISTORY_UNAVAILABLE',
              times: { finishedAt: now() },
            })
            return 'rejected'
          }
          return await delegateHuman('review-failed', { failureCode: 'HISTORY_UNAVAILABLE' })
        }

        // 落盘期间仍可能被取消或失效；在把 allow 交回宿主前做最后一次检查。
        if (req.signal?.aborted) {
          await saveRecord({
            status: 'settled',
            outcome: 'cancelled',
            decidedBy: 'system',
            times: { finishedAt: now() },
          })
          return 'cancelled'
        }
        if (invalidated()) {
          log('info', 'review allow invalidated while saving; asking a human')
          // 该 allow 从未返回宿主；撤销它并补记真实的转人工路径。
          return await delegateHuman('invalidated', {}, true)
        }
        denials.clear(sessionId)
        return 'allowed-once'
      }

      if (settings.reviewerDenyPolicy === 'ask-human') {
        log('info', 'reviewer denied the call; asking a human to review the denial')
        denials.recordDenial(sessionId)
        if (denials.isOpen(sessionId)) {
          log('warn', `consecutive denial threshold reached session=${sessionId}`)
        }
        return await delegateHuman('reviewer-denied', {}, false, {
          kind: 'reviewer-human',
          reason: verdict.reason,
        })
      }

      rememberDenial(sessionId, callId, { kind: 'reviewer-auto', reason: verdict.reason })
      await saveRecord({
        status: 'settled',
        outcome: 'rejected',
        decidedBy: 'reviewer',
        times: { finishedAt: now() },
      })
      // 第三次拒绝本身仍被拒绝并记录；从这里起窗口打开，后续请求直接转人工。
      denials.recordDenial(sessionId)
      if (denials.isOpen(sessionId)) {
        log('warn', `consecutive denial threshold reached session=${sessionId}`)
      }
      return 'rejected'
    } finally {
      releaseActive()
    }
  }

  function dispose(): Promise<void> {
    if (disposePromise !== undefined) return disposePromise
    accepting = false
    lifecycle.abort(new Error('workspace-auto-review approval gate disposed'))
    denials.clearAll()
    pendingDenialNotices.clear()
    // 只等待仍由本插件拥有的处理；已转交人工的请求在 await next() 前已释放。
    const owned = [...active]
    disposePromise = Promise.allSettled(owned).then(() => undefined)
    return disposePromise
  }

  return { handle, takeDenialReason, takeDenialNotice, dispose }
}
