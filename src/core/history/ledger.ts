/**
 * 历史账本的不变量辅助：对外的只读快照投影与状态流转校验。
 * 不依赖宿主存储或时钟，供审批门、持久化适配器与测试共同使用。
 */

import {
  HISTORY_STATUSES,
  boundHistoryRecords,
  type HistorySnapshot,
  type HistoryStatus,
} from '../../shared/history.js'

/**
 * 合法流转只覆盖审批门真实路径：
 * reviewing → delegated（转人工）、reviewing → settled（自动结论/直接结算）、
 * delegated → settled（人工完成）。不允许回到 reviewing 或重开 settled；
 * 同状态不是一次流转，调用方只在状态改变时校验。
 */
const LEGAL_TRANSITIONS: Readonly<Record<HistoryStatus, readonly HistoryStatus[]>> = {
  reviewing: ['delegated', 'settled'],
  delegated: ['settled'],
  settled: [],
}

function isHistoryStatus(value: unknown): value is HistoryStatus {
  return typeof value === 'string' && (HISTORY_STATUSES as readonly string[]).includes(value)
}

function retentionLimit(limit: unknown): number {
  return typeof limit === 'number' && Number.isSafeInteger(limit) && limit > 0 ? limit : 1
}

/**
 * 生成按会话过滤、按最新保留上限裁剪且不可变的快照。
 * 历史不可用时总是返回空记录集；非法 limit 与绑定策略一致回退为 1，
 * 确保快照中的 limit 与实际裁剪数量一致。
 */
export function toHistorySnapshot(
  sessionId: string,
  records: unknown,
  limit: unknown,
  available: boolean,
): HistorySnapshot {
  const safeLimit = retentionLimit(limit)
  if (available !== true) {
    return { available: false, limit: safeLimit, records: [] }
  }
  const source: unknown[] = Array.isArray(records) ? records : []
  const forSession = source.filter(
    (record) =>
      record !== null &&
      typeof record === 'object' &&
      (record as { sessionId?: unknown }).sessionId === sessionId,
  )
  return {
    available: true,
    limit: safeLimit,
    records: boundHistoryRecords(forSession, safeLimit),
  }
}

/** 校验历史状态流转；非法或未知状态抛出，绝不静默重开已结算记录。 */
export function assertHistoryTransition(from: HistoryStatus, to: HistoryStatus): void {
  if (!isHistoryStatus(from) || !isHistoryStatus(to)) {
    throw new TypeError('history status must be reviewing, delegated, or settled')
  }
  if (!LEGAL_TRANSITIONS[from].includes(to)) {
    throw new Error(`illegal history status transition: ${from} -> ${to}`)
  }
}
