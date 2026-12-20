import { randomUUID } from 'node:crypto'
import { createApprovalGate, type ApprovalGate } from '../../core/approval/gate.js'
import type { HistoryJournal, LoggerPort } from '../../core/ports.js'
import { review as reviewWithCore, type ReviewInput } from '../../core/review/reviewer.js'
import type { Verdict } from '../../core/review/protocol.js'
import type { HistoryRecord } from '../../shared/history.js'
import { PRESET_KEY } from '../../shared/identity.js'
import {
  applyAutoDenyNotice,
  createApprovalInvocation,
  type DshApprovalContext,
  type DshApprovalNext,
  type DshApprovalRequest,
} from '../adapters/dsh/approval.js'
import { readHistoryLimitFromConfig, readSettingsSource } from '../adapters/dsh/config.js'
import { openHistory, type OpenedHistory } from '../adapters/dsh/history.js'
import {
  createWorkspacePresetSpec,
  lookupCurrentPreset,
  registerWorkspacePreset,
  supportsCurrentPresetLookup,
} from '../adapters/dsh/permissions.js'
import { getService, toLoggerPort } from '../adapters/dsh/runtime.js'

/**
 * 组合根可替换的外部效果。生产入口只注入真实时钟与宿主加载的库；
 * 测试可替换时钟、历史日志或 review 实现，避免接触真实 DSH 模块。
 */
export interface HostRuntimeOverrides {
  readonly logger?: unknown
  readonly now?: () => number
  readonly newId?: () => string
  /** 显式 null 表示已知不可用；未提供且无 libraries 时同样按不可用处理。 */
  readonly history?: HistoryJournal<HistoryRecord> | null
  readonly review?: (input: ReviewInput) => Promise<Verdict>
}

export interface HostControllerOptions {
  readonly ctx: unknown
  readonly config: unknown
  readonly runtime?: HostRuntimeOverrides
}

export interface HostController {
  /** 权限与监听登记完成后兑现；登记任一步失败时先回滚已登记资源再拒绝。 */
  readonly ready: Promise<void>
  /** 停止 gate → 解除监听 → 移除自建预设 → 关闭历史；幂等。 */
  dispose(): Promise<void>
}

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

/** 与审批适配器一致：只接受字符串标识，其余视为不存在。 */
function identifierOf(value: unknown): string {
  if (typeof value === 'string') return value
  return ''
}

/**
 * 在当前 ctx 上注册一个前置 waterfall 监听器，返回其解绑函数。
 * ctx.on 必须存在并返回可调用 disposer；缺失或畸形属于初始化失败，由调用方回滚。
 */
function subscribe(
  ctx: unknown,
  event: 'approval/request' | 'tools/post-execute',
  handler: (...args: unknown[]) => unknown,
): () => void {
  const on = readField(ctx, 'on')
  if (typeof on !== 'function') {
    throw new Error(`workspace-auto-review: host context cannot subscribe to ${event}`)
  }
  const stop: unknown = Reflect.apply(on, ctx, [event, handler, { prepend: true }])
  if (typeof stop !== 'function') {
    throw new Error(`workspace-auto-review: ${event} subscription returned no disposer`)
  }
  return stop as () => void
}

/**
 * 组合根：打开审批历史（失败时保留无历史 gate，绝不自动放行）、登记自建权限预设、
 * 安装审批与工具结果监听器。
 *
 * 审批监听器只对“当前预设是本插件”的请求构造领域调用并交给 gate；其余请求原样
 * 调用原始 next。gate 或适配器意外抛错时返回 unavailable，绝不返回允许。
 *
 * 工具结果监听器只在原生结果是错误、会话与调用标识齐全且 gate 持有一次性自动拒绝
 * 理由时前置自动拒绝提示；人工拒绝、取消、不可用没有记录理由，因此保持原生结果。
 */
export function createHostController(options: HostControllerOptions): HostController {
  const { ctx, config } = options
  const runtime = options.runtime ?? {}
  const rawLogger: unknown =
    runtime.logger !== undefined ? runtime.logger : getService(ctx, 'logger')
  const logger: LoggerPort = toLoggerPort(rawLogger)
  const now = typeof runtime.now === 'function' ? runtime.now : () => Date.now()
  const newId = typeof runtime.newId === 'function' ? runtime.newId : () => randomUUID()
  const review = runtime.review ?? reviewWithCore

  let gate: ApprovalGate | undefined
  let history: HistoryJournal<HistoryRecord> | null = null
  let ownedHistory: OpenedHistory | undefined
  let removePreset: (() => void) | undefined
  let stopApproval: (() => void) | undefined
  let stopPostExecute: (() => void) | undefined
  let teardownPromise: Promise<void> | undefined

  function teardown(): Promise<void> {
    if (teardownPromise !== undefined) return teardownPromise
    teardownPromise = (async (): Promise<void> => {
      // 1. 先停止审批门：拒绝新处理、中止未完成审查，但不等待已转交的人工答复。
      const activeGate = gate
      if (activeGate !== undefined) {
        try {
          await activeGate.dispose()
        } catch {
          logger.warn?.('workspace-auto-review: approval gate cleanup failed')
        }
      }
      // 2. 解除事件监听，避免清理期间继续进入已停止的组件。
      const approval = stopApproval
      stopApproval = undefined
      if (approval !== undefined) {
        try {
          approval()
        } catch {
          logger.warn?.('workspace-auto-review: approval listener cleanup failed')
        }
      }
      const postExecute = stopPostExecute
      stopPostExecute = undefined
      if (postExecute !== undefined) {
        try {
          postExecute()
        } catch {
          logger.warn?.('workspace-auto-review: tool feedback listener cleanup failed')
        }
      }
      // 3. 只移除仍指向本次登记规格的自建预设键，不动原生或其他方替换的条目。
      const presetCleanup = removePreset
      removePreset = undefined
      if (presetCleanup !== undefined) {
        try {
          presetCleanup()
        } catch {
          logger.warn?.('workspace-auto-review: permission preset cleanup failed')
        }
      }
      // 4. 最后关闭历史：等待已入队写入、释放投影并关闭存储域。
      const journal = ownedHistory ?? history
      ownedHistory = undefined
      history = null
      if (journal !== null && journal !== undefined) {
        try {
          await journal.dispose()
        } catch {
          logger.warn?.('workspace-auto-review: approval history cleanup failed')
        }
      }
    })()
    return teardownPromise
  }

  const approvalHandler = async (req: unknown, next: unknown): Promise<unknown> => {
    const rawNext: DshApprovalNext =
      typeof next === 'function' ? () => (next as () => unknown)() : () => 'unavailable'
    const request: DshApprovalRequest = isObjectLike(req) ? (req as DshApprovalRequest) : {}
    const rawAgent = readField(request, 'agent')
    const rawSession = readField(rawAgent, 'session')

    // 只有确认当前预设是本插件时才进入 gate；确认的其他预设原样交回原始 next。
    // 查询失败（服务/current 缺失、抛错、返回值畸形）不是“非本预设”：失败关闭，
    // 既不进入 gate 也不调用原始 next，避免已选中会话借查询异常绕过自动审查。
    const presetLookup = lookupCurrentPreset(getService(ctx, 'permissionPresets'), rawSession)
    if (!presetLookup.ok) {
      logger.error?.('workspace-auto-review: permission preset lookup failed; request was not allowed')
      return 'unavailable'
    }
    if (presetLookup.preset !== PRESET_KEY) {
      return rawNext()
    }

    const activeGate = gate
    if (activeGate === undefined) return 'unavailable'
    try {
      const invocation = createApprovalInvocation(ctx as DshApprovalContext, request, rawNext)
      return await activeGate.handle(invocation)
    } catch {
      // 适配、gate 或历史出现未预期异常：失败关闭，绝不把异常变成允许。
      logger.error?.('workspace-auto-review: approval handling failed; request was not allowed')
      return 'unavailable'
    }
  }

  const postExecuteHandler = async (
    exec: unknown,
    result: unknown,
    next: unknown,
  ): Promise<unknown> => {
    // 先取得原生决定；只有原生错误结果才查询一次性自动拒绝理由。
    const decision: unknown = await (next as () => unknown)()
    try {
      if (isObjectLike(result) && result.isError === true) {
        const agent = readField(exec, 'agent')
        const session = readField(agent, 'session')
        const sessionId = identifierOf(readField(session, 'id'))
        const callId = identifierOf(readField(exec, 'callId'))
        if (sessionId.length > 0 && callId.length > 0) {
          const reason = gate?.takeDenialReason(sessionId, callId)
          if (reason !== undefined) {
            return applyAutoDenyNotice(decision, result.content, reason)
          }
        }
      }
    } catch {
      // 反馈只是增强：出错时保持原生结果，不改变工具成败或审批结论。
      logger.warn?.('workspace-auto-review: automatic denial notice was not applied')
    }
    return decision
  }

  const ready = (async (): Promise<void> => {
    try {
    if (runtime.history !== undefined) {
      history = runtime.history
    } else {
      // openHistory 同步返回可用日志门面；ready 失败只会让后续 save 拒绝，
      // 由 gate 按“无法持久化不得自动允许”处理，不阻断权限与监听登记。
      const opened = openHistory(ctx, {
        getLimit: () => readHistoryLimitFromConfig(config),
        logger: rawLogger,
        now,
        newId,
      })
      ownedHistory = opened
      history = opened
    }

      const settingsSource = readSettingsSource(config)
      gate = createApprovalGate({
        readSettings: () => settingsSource.read(),
        review,
        history,
        now,
        logger,
      })

      const permissionPresets = getService(ctx, 'permissionPresets')
      if (!supportsCurrentPresetLookup(permissionPresets)) {
        // 无法读取 current 就永远无法确认会话是否选中本预设；登记前失败并回滚，
        // 不安装一个只能失败关闭却拦截所有审批的预设/监听。
        throw new Error('workspace-auto-review: permission preset lookup is unavailable')
      }
      removePreset = registerWorkspacePreset(
        permissionPresets,
        PRESET_KEY,
        createWorkspacePresetSpec(),
      )
      stopApproval = subscribe(
        ctx,
        'approval/request',
        approvalHandler as (...args: unknown[]) => unknown,
      )
      stopPostExecute = subscribe(
        ctx,
        'tools/post-execute',
        postExecuteHandler as (...args: unknown[]) => unknown,
      )
    } catch (error) {
      // 初始化任一步失败：回滚已登记的预设、监听与历史，再让 ready 拒绝。
      try {
        await teardown()
      } catch {
        // teardown 自身已逐步隔离异常；不掩盖原始初始化错误。
      }
      throw error
    }
  })()
  // 调用方可以等待 ready 观察失败；未等待时也不产生未处理拒绝。
  void ready.catch(() => {
    logger.warn?.('workspace-auto-review: host setup failed')
  })

  return { ready, dispose: teardown }
}
