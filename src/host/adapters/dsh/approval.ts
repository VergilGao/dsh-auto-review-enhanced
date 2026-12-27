import { ReviewFailure } from '../../../core/errors.js'
import type {
  ApprovalEvidenceContext,
  ApprovalInvocation,
  ApprovalOutcome,
  DenialNotice,
  SessionEvent,
} from '../../../core/ports.js'
import { historyOutcomeOf } from '../../../shared/history.js'
import { PRESET_KEY } from '../../../shared/identity.js'
import { lookupCurrentPreset } from './permissions.js'
import {
  createReviewerSession,
  type DshReviewerAgent,
  type DshReviewerContext,
} from './reviewer.js'
import { getService } from './runtime.js'

/**
 * DSH 审批边界的本地结构类型：不导入宿主私有类型，所有字段在边界内重新收窄。
 * req.agent/session/callId/reason 均来自宿主，缺失或畸形时按空值处理，不缓存。
 */
export interface DshApprovalContext extends DshReviewerContext {
  readonly permissionPresets?: unknown
  readonly workingDirectory?: unknown
}

export interface DshApprovalRequest {
  readonly agent?: unknown
  readonly toolName?: unknown
  readonly callId?: unknown
  readonly reason?: unknown
  readonly displayReason?: unknown
  readonly signal?: unknown
}

/** DSH waterfall 的原始 next：返回宿主结果，结果可能非领域词表或同步抛错。 */
export type DshApprovalNext = () => unknown

function isObjectLike(value: unknown): value is Record<string, unknown> {
  return value !== null && (typeof value === 'object' || typeof value === 'function')
}

function readField(target: unknown, key: string): unknown {
  if (!isObjectLike(target)) return undefined
  try {
    return target[key]
  } catch {
    return undefined
  }
}

function methodOf(
  target: unknown,
  name: string,
): ((...args: unknown[]) => unknown) | undefined {
  if (!isObjectLike(target)) return undefined
  try {
    const method = target[name]
    return typeof method === 'function' ? (method as (...args: unknown[]) => unknown) : undefined
  } catch {
    return undefined
  }
}

/** DSH 的会话/调用标识是品牌字符串；空串、数字、对象或畸形值不构成标识。 */
function identifierOf(value: unknown): string {
  if (typeof value === 'string') return value
  return ''
}

function isAbortSignalLike(value: unknown): value is AbortSignal {
  return (
    isObjectLike(value) &&
    typeof value.aborted === 'boolean' &&
    typeof value.addEventListener === 'function'
  )
}

/**
 * 把 DSH 审批请求投影为领域调用。
 *
 * `next` 是 DSH waterfall 处理器独立的第二个参数，不在 req 对象上；宿主监听器
 * 必须为未选中本预设的请求保留并直接调用原始 next，只有选中本预设的请求才把
 * 原始 next 交给本适配器映射成领域结果。
 */
export function createApprovalInvocation(
  ctx: DshApprovalContext,
  req: DshApprovalRequest,
  next?: DshApprovalNext,
): ApprovalInvocation {
  const rawAgent = readField(req, 'agent')
  const agent = isObjectLike(rawAgent) ? (rawAgent as DshReviewerAgent) : undefined
  const rawSession = readField(rawAgent, 'session')
  const sessionId = identifierOf(readField(rawSession, 'id'))
  const rawToolName = readField(req, 'toolName')
  const toolName = typeof rawToolName === 'string' ? rawToolName : ''
  const rawCallId = identifierOf(readField(req, 'callId'))
  const callId = rawCallId.length > 0 ? rawCallId : undefined
  const rawReason = readField(req, 'reason')
  const rawDisplayReason = readField(req, 'displayReason')
  const enReason = readField(rawDisplayReason, 'en')
  const approvalReason =
    typeof rawReason === 'string'
      ? rawReason
      : typeof enReason === 'string'
        ? enReason
        : ''
  const rawSignal = readField(req, 'signal')
  const signal = isAbortSignalLike(rawSignal) ? rawSignal : undefined
  // 一旦预设查询失败，本次调用就失去“确认非本预设”的资格：即使查询随后恢复，
  // next() 也必须失败关闭为 unavailable，绝不把请求转给原始人工 next 冒充非本预设。
  let presetLookupFailed = false
  const lookupPreset = (): string | undefined => {
    const result = lookupCurrentPreset(getService(ctx, 'permissionPresets'), rawSession)
    if (!result.ok) {
      presetLookupFailed = true
      return undefined
    }
    return result.preset
  }

  return {
    sessionId,
    toolName,
    callId,
    approvalReason,
    signal,
    reviewer: createReviewerSession(ctx, agent),
    isSelected(): boolean {
      // 每次实时读取当前预设。查询失败时返回 false 并锁存失败状态，由 next()
      // 失败关闭为 unavailable；只有确认的其他预设名才允许转回原生 next。
      return lookupPreset() === PRESET_KEY
    },
    async loadEvidenceContext(requestSignal?: AbortSignal): Promise<ApprovalEvidenceContext> {
      const workingDirectory = getService(ctx, 'workingDirectory')
      const ensure = methodOf(workingDirectory, 'ensure')
      if (ensure === undefined) {
        throw new ReviewFailure(
          'EVIDENCE_UNAVAILABLE',
          'workspace-auto-review: working directory is unavailable',
        )
      }
      // 调用失败原样抛出：绝不伪造 cwd 或空证据。
      const cwd: unknown = await Reflect.apply(ensure, workingDirectory, [rawAgent, requestSignal])
      if (typeof cwd !== 'string' || cwd.trim().length === 0) {
        throw new ReviewFailure(
          'EVIDENCE_UNAVAILABLE',
          'workspace-auto-review: working directory is unavailable',
        )
      }

      let workspaceRoot = cwd
      const sandboxPolicy = getService(ctx, 'sandboxPolicy')
      const resolvePolicy = methodOf(sandboxPolicy, 'resolve')
      if (resolvePolicy !== undefined) {
        let resolved: unknown
        try {
          resolved = await Reflect.apply(resolvePolicy, sandboxPolicy, [{ session: rawSession }])
        } catch {
          throw new ReviewFailure(
            'EVIDENCE_UNAVAILABLE',
            'workspace-auto-review: workspace policy is unavailable',
          )
        }
        const root = isObjectLike(resolved) ? readField(resolved, 'workspaceRoot') : undefined
        if (typeof root !== 'string' || root.trim().length === 0) {
          throw new ReviewFailure(
            'EVIDENCE_UNAVAILABLE',
            'workspace-auto-review: workspace policy is unavailable',
          )
        }
        workspaceRoot = root
      }

      const readEvents = methodOf(rawSession, 'readEvents')
      const snapshotEvents = methodOf(rawSession, 'snapshotEvents')
      let events: unknown
      // DSH 0.4 将同步事件快照标记为弃用；优先使用异步只读接口，保留旧宿主回退。
      if (readEvents !== undefined) {
        events = await Reflect.apply(readEvents, rawSession, [])
      } else if (snapshotEvents !== undefined) {
        events = Reflect.apply(snapshotEvents, rawSession, [])
      } else {
        throw new ReviewFailure(
          'EVIDENCE_UNAVAILABLE',
          'workspace-auto-review: session events are unavailable',
        )
      }
      if (!Array.isArray(events)) {
        throw new ReviewFailure(
          'EVIDENCE_UNAVAILABLE',
          'workspace-auto-review: session events are unavailable',
        )
      }
      return {
        cwd,
        workspaceRoot,
        platform: process.platform,
        events: events as readonly SessionEvent[],
      }
    },
    async next(): Promise<ApprovalOutcome> {
      // 预设查询曾失败：无法确认本会话不是本插件预设，不得调用原始 next 绕过审查。
      if (presetLookupFailed) return 'unavailable'
      if (typeof next !== 'function') return 'unavailable'
      try {
        // 只认领域词表；未知结果与原始 next 抛错都失败关闭为 unavailable。
        return historyOutcomeOf(await next())
      } catch {
        return 'unavailable'
      }
    },
  }
}

/**
 * 拒绝反馈文本：区分人工直接拒绝、审查模型自动拒绝、审查模型拒绝后人工复核仍拒绝，
 * 以及失败策略自动拒绝；有模型意见时附带其理由，并在末尾标出原生工具错误边界。
 */
export function createAutoDenyNotice(notice: DenialNotice): { type: 'text'; text: string } {
  let lead: string
  switch (notice.kind) {
    case 'human-direct':
      lead = 'A human reviewer directly rejected this call; no reviewer-model denial occurred.'
      break
    case 'reviewer-auto':
      lead = 'The reviewer model automatically denied this call; no human reviewed the denial.'
      break
    case 'reviewer-human':
      lead =
        'The reviewer model denied this call, and a human reviewed that denial and still rejected it.'
      break
    case 'failure-policy':
      lead =
        'Automatic review failed or could not be recorded, and the configured failure policy rejected this call without human review.'
      break
  }
  const reasonLine =
    notice.kind === 'human-direct' || notice.reason === undefined
      ? ''
      : `\nReview reason: ${notice.reason}`
  return {
    type: 'text',
    text: `${lead}${reasonLine}\n\nNative tool error follows:\n`,
  }
}

/**
 * 把拒绝通知前置到 DSH post-execute 决定的原生内容之前。
 *
 * - block：前置到 feedback；accept：前置到 content（无 content 时回退原生 result.content）。
 * - 保留决策 kind、其他字段与原生内容块的顺序，不修改原数组或原决定对象。
 * - 未知 kind、畸形决定、非数组内容以及仅带 value 的 accept 决定安全返回原值；
 *   只有带 content 的 accept 才能在失败结果上合法附加内容。
 */
export function applyAutoDenyNotice<TDecision>(
  decision: TDecision,
  nativeContent: unknown,
  notice: DenialNotice,
): TDecision {
  try {
    if (!isObjectLike(decision)) return decision
    const kind = decision.kind
    if (kind !== 'block' && kind !== 'accept') return decision
    const noticeBlock = createAutoDenyNotice(notice)
    const native = Array.isArray(nativeContent) ? nativeContent : []

    if (kind === 'block') {
      const feedback = decision.feedback
      const base = Array.isArray(feedback) ? feedback : native
      return { ...decision, kind: 'block', feedback: [noticeBlock, ...base] } as TDecision
    }

    // accept 的 value 形式不能与 content 同时存在；失败结果也不允许替换 value。
    if (Object.hasOwn(decision, 'value')) return decision
    const ownContent = decision.content
    const base = Array.isArray(ownContent) ? ownContent : native
    return { ...decision, kind: 'accept', content: [noticeBlock, ...base] } as TDecision
  } catch {
    return decision
  }
}
