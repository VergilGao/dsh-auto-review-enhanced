import { createHash } from 'node:crypto'
import { toHistorySnapshot } from '../../../core/history/ledger.js'
import {
  HISTORY_SCHEMA_VERSION,
  upsertHistoryRecords,
  type HistoryRecord,
  type HistorySnapshot,
} from '../../../shared/history.js'
import { DEFAULTS } from '../../../shared/settings.js'
import { toLoggerPort } from './runtime.js'

/**
 * DSH Storage Domain 表的最小结构类型。
 * 适配器只依赖按字符串键同步读取、异步写入的单表表面，不导入宿主私有类型。
 */
export interface HistoryTable {
  get(key: string): unknown
  put(key: string, value: unknown): void | Promise<void>
}

export interface HistoryStoreOptions {
  table: HistoryTable
  /** 每次写入或读取快照时重新调用，动态反映当前历史保留上限。 */
  getLimit?: () => number
  logger?: unknown
}

export interface HistoryStore {
  save(record: HistoryRecord): Promise<void>
  snapshot(sessionId: string): HistorySnapshot
  close(): void
  pending(): Promise<void>
}

/**
 * 会话表键：按会话 id 做 SHA-256 十六进制摘要。
 * DSH 的单条记录 JSON 后端键只接受 [a-zA-Z0-9_-]，且不暴露原始会话标识。
 */
function hashSessionKey(sessionId: string): string {
  return createHash('sha256').update(String(sessionId)).digest('hex')
}

function readStoredRecords(table: HistoryTable, sessionId: string): unknown {
  const stored: unknown = table.get(hashSessionKey(sessionId))
  if (stored === null || typeof stored !== 'object' || Array.isArray(stored)) return []
  const records = (stored as { records?: unknown }).records
  return Array.isArray(records) ? records : []
}

function readSnapshotLimit(getLimit: () => number): unknown {
  try {
    return getLimit()
  } catch {
    // 快照读取不能因失效的配置引用崩溃；写路径仍要求 getLimit 正常返回。
    return DEFAULTS.historyLimit
  }
}

/**
 * 基于单张会话表的历史存储。
 * 同一会话的写入按哈希键排队串行执行，前一次失败不会阻断后续写入；
 * 不同会话互不等待。每次写入、裁剪与快照都重新读取当前上限。
 * 日志只记录固定分类，不包含记录内容、会话标识或原始异常文本。
 */
export function createHistoryStore(options: HistoryStoreOptions): HistoryStore {
  const { table, logger } = options
  const getLimit = options.getLimit ?? (() => DEFAULTS.historyLimit)
  const log = toLoggerPort(logger)
  const queues = new Map<string, Promise<void>>()
  let closed = false

  const closedError = (): Error => new Error('workspace-auto-review: history store is closed')

  async function save(record: HistoryRecord): Promise<void> {
    if (closed) throw closedError()
    const key = hashSessionKey(record.sessionId)
    const previous = queues.get(key)
    // 前一次失败已经通知其调用方；后续写入仍从同会话队尾继续。
    const run = (previous === undefined ? Promise.resolve() : previous.catch(() => {})).then(
      async () => {
        const current = readStoredRecords(table, record.sessionId)
        const limit = getLimit()
        const records = upsertHistoryRecords(current, record, limit)
        await table.put(key, {
          schemaVersion: HISTORY_SCHEMA_VERSION,
          sessionId: record.sessionId,
          records,
        })
      },
    )
    queues.set(key, run)
    try {
      await run
    } catch (error) {
      log.warn?.('workspace-auto-review: history write failed')
      throw error
    } finally {
      if (queues.get(key) === run) queues.delete(key)
    }
  }

  function snapshot(sessionId: string): HistorySnapshot {
    const limit = readSnapshotLimit(getLimit)
    if (closed) return toHistorySnapshot(sessionId, [], limit, false)
    try {
      const stored = readStoredRecords(table, sessionId)
      return toHistorySnapshot(sessionId, stored, limit, true)
    } catch {
      log.warn?.('workspace-auto-review: history snapshot unavailable')
      return toHistorySnapshot(sessionId, [], limit, false)
    }
  }

  function close(): void {
    closed = true
  }

  function pending(): Promise<void> {
    // allSettled 保证已入队写入的失败不会让关闭流程再次拒绝或产生未处理拒绝。
    return Promise.allSettled([...queues.values()]).then(() => undefined)
  }

  return { save, snapshot, close, pending }
}
