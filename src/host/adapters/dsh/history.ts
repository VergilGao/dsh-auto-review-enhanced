import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { toHistorySnapshot } from '../../../core/history/ledger.js'
import type { HistoryBeginInput, HistoryJournal } from '../../../core/ports.js'
import {
  HISTORY_SCHEMA_VERSION,
  createHistoryRecord,
  type HistoryRecord,
  type HistorySnapshot,
} from '../../../shared/history.js'
import { HISTORY_DOMAIN_NAME, HISTORY_PROJECTION_KEY } from '../../../shared/identity.js'
import { DEFAULTS } from '../../../shared/settings.js'
import { createHistoryStore, type HistoryStore, type HistoryTable } from './history-store.js'
import { getService, toLoggerPort } from './runtime.js'

export interface OpenHistoryOptions {
  /** 每次写入或读取快照时动态读取历史保留上限。 */
  getLimit?: () => number
  logger?: unknown
  /** 测试注入时钟与 id 工厂；生产默认使用 Date.now 与 randomUUID。 */
  now?: () => number
  newId?: () => string
}

export type OpenedHistory = HistoryJournal<HistoryRecord> & {
  readonly ready: Promise<void>
  snapshot(sessionId: string): HistorySnapshot
}

interface ProjectionState {
  sessionId: string
  revision: number
}

function isObjectLike(value: unknown): value is Record<string, unknown> {
  return value !== null && (typeof value === 'object' || typeof value === 'function')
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

function projectionInit(header: unknown): ProjectionState {
  let sessionId = ''
  if (isObjectLike(header)) {
    try {
      const raw = header.id
      if (raw !== undefined && raw !== null) sessionId = String(raw)
    } catch {
      sessionId = ''
    }
  }
  return { sessionId, revision: 0 }
}

/** 只有宿主审批结论事件才递增修订号；其他事件保持原状态引用不变。 */
function projectionApply(state: ProjectionState, event: unknown): ProjectionState {
  if (!isObjectLike(event)) return state
  let type: unknown
  try {
    type = event.type
  } catch {
    return state
  }
  if (type !== 'approval/decided') return state
  return { ...state, revision: state.revision + 1 }
}

/**
 * 打开本插件的审批历史仓库与可选只读会话投影。
 *
 * - 历史域为 per-record 的 sessions 表，每条记录按会话 id 的哈希键存放；
 *   schema 由插件声明的 zod 依赖构造。
 * - 初始化异步进行；`ready` 在存储打开（及可选投影注册尝试）后兑现，
 *   存储域缺失或打开失败时拒绝，此后 `save` 同样拒绝，快照返回不可用空结果。
 * - 投影服务缺失或注册失败只告警，不影响持久化；`dispose` 幂等，先等待
 *   已入队写入，再释放投影、关闭存储域。
 * - 日志只写固定分类，不输出记录内容、会话标识或原始异常文本。
 */
export function openHistory(ctx: unknown, options: OpenHistoryOptions): OpenedHistory {
  const getLimit = options?.getLimit ?? (() => DEFAULTS.historyLimit)
  const now = options?.now ?? (() => Date.now())
  const newId = options?.newId ?? (() => randomUUID())
  const log = toLoggerPort(options?.logger)

  let closed = false
  let disposed: Promise<void> | undefined
  let initError: unknown
  let domain: unknown
  let store: HistoryStore | undefined
  let projection: unknown

  const unavailableSnapshot = (sessionId: string): HistorySnapshot => {
    let limit: unknown
    try {
      limit = getLimit()
    } catch {
      limit = DEFAULTS.historyLimit
    }
    return toHistorySnapshot(sessionId, [], limit, false)
  }

  const releaseProjection = async (handle: unknown): Promise<void> => {
    if (handle === undefined || handle === null) return
    try {
      const dispose = methodOf(handle, 'dispose')
      if (dispose !== undefined) {
        await Reflect.apply(dispose, handle, [])
        return
      }
      if (typeof handle === 'function') {
        await Reflect.apply(handle, undefined, [])
      }
    } catch {
      log.warn?.('workspace-auto-review: history cleanup failed')
    }
  }

  const closeDomain = async (handle: unknown): Promise<void> => {
    const close = methodOf(handle, 'close')
    if (close === undefined) return
    try {
      await Reflect.apply(close, handle, [])
    } catch {
      log.warn?.('workspace-auto-review: history cleanup failed')
    }
  }

  const registerProjection = async (): Promise<void> => {
    const projections = getService(ctx, 'sessionProjections')
    const register = methodOf(projections, 'register')
    if (register === undefined) return
    const currentStore = store
    if (currentStore === undefined) return
    let handle: unknown
    try {
      const wireViewSchema = z.object({
        available: z.boolean(),
        limit: z.number().int().positive(),
        records: z.array(z.any()),
      })
      const stateSchema = z.object({
        sessionId: z.string(),
        revision: z.number().int().nonnegative(),
      })
      handle = await Reflect.apply(register, projections, [
        {
          key: HISTORY_PROJECTION_KEY,
          stateVersion: 1,
          stateSchema,
          init: (header: unknown): ProjectionState => projectionInit(header),
          apply: (state: ProjectionState, event: unknown): ProjectionState =>
            projectionApply(state, event),
          wire: {
            summary: false,
            viewSchema: wireViewSchema,
            view: (state: ProjectionState): HistorySnapshot =>
              currentStore.snapshot(state.sessionId),
          },
        },
      ])
    } catch {
      log.warn?.('workspace-auto-review: history projection unavailable')
      return
    }
    projection = handle
  }

  const ready = (async (): Promise<void> => {
    try {
      const storageDomain = getService(ctx, 'storageDomain')
      const open = methodOf(storageDomain, 'open')
      if (open === undefined) {
        throw new Error('workspace-auto-review: approval history requires the storageDomain service')
      }
      const valueSchema = z.object({
        schemaVersion: z.number().int(),
        sessionId: z.string(),
        records: z.array(z.any()),
      })
      const spec = {
        name: HISTORY_DOMAIN_NAME,
        version: HISTORY_SCHEMA_VERSION,
        layout: 'per-record',
        tables: {
          sessions: { valueSchema },
        },
      }
      const opened: unknown = await Reflect.apply(open, storageDomain, [spec])
      if (!isObjectLike(opened)) {
        throw new Error('workspace-auto-review: approval history storage domain is unavailable')
      }
      domain = opened
      if (closed) return
      const tableOf = methodOf(opened, 'table')
      if (tableOf === undefined) {
        throw new Error('workspace-auto-review: approval history storage domain is unavailable')
      }
      const table: unknown = Reflect.apply(tableOf, opened, ['sessions'])
      if (methodOf(table, 'get') === undefined || methodOf(table, 'put') === undefined) {
        throw new Error('workspace-auto-review: approval history storage table is unavailable')
      }
      store = createHistoryStore({
        table: table as HistoryTable,
        getLimit,
        logger: options?.logger,
      })
      if (closed) return
      await registerProjection()
    } catch (error) {
      initError = error
      log.warn?.('workspace-auto-review: approval history unavailable')
      if (domain !== undefined) {
        const failedDomain = domain
        domain = undefined
        await closeDomain(failedDomain)
      }
      throw error
    }
  })()
  // 初始化可能在任何调用方等待 ready 前失败；预先挂接处理避免未处理拒绝，
  // 原始 ready Promise 仍会向 await 它的调用方拒绝。
  void ready.catch(() => {})

  function begin(input: HistoryBeginInput): HistoryRecord {
    return createHistoryRecord({
      ...input,
      id: input.id ?? newId(),
      now: input.now ?? now(),
    })
  }

  async function save(record: HistoryRecord): Promise<void> {
    if (closed) throw new Error('workspace-auto-review: approval history is closed')
    // ready 失败时原样传播同一拒绝，供审批门按无法持久化处理。
    await ready
    if (closed) throw new Error('workspace-auto-review: approval history is closed')
    if (initError !== undefined) throw initError
    if (store === undefined) {
      throw new Error('workspace-auto-review: approval history is unavailable')
    }
    await store.save(record)
  }

  function snapshot(sessionId: string): HistorySnapshot {
    if (closed || initError !== undefined || store === undefined) {
      return unavailableSnapshot(sessionId)
    }
    return store.snapshot(sessionId)
  }

  function dispose(): Promise<void> {
    if (disposed !== undefined) return disposed
    closed = true
    disposed = (async (): Promise<void> => {
      try {
        await ready
      } catch {
        // 初始化失败已经告警；释放流程仍需完成，避免遗留已打开的存储域或投影。
      }
      try {
        store?.close()
      } catch {
        // 关闭状态标记本身幂等，不因异常阻断后续清理。
      }
      try {
        await store?.pending()
      } catch {
        // pending 使用 allSettled 不应拒绝；防御性吞掉，保证清理继续。
      }
      const projectionHandle = projection
      projection = undefined
      await releaseProjection(projectionHandle)
      const domainHandle = domain
      domain = undefined
      if (domainHandle !== undefined) await closeDomain(domainHandle)
    })()
    return disposed
  }

  return {
    get closed(): boolean {
      return closed
    },
    ready,
    begin,
    save,
    snapshot,
    dispose,
  }
}
