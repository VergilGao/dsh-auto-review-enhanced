import { useEffect, useState, useSyncExternalStore } from 'react'
import type { HistorySnapshot } from '../../../shared/history.js'
import type {
  ConversationPort,
  HistoryProjectionHandle,
  HistoryProjectionPort,
  LocalePort,
  UiPort,
  UiState,
} from '../../ports.js'

const EMPTY_UI_STATE: UiState = {
  portalHost: null,
  theme: 'light',
  viewport: { width: 0, height: 0 },
}

function subscribeConversation(
  conversation: ConversationPort | undefined,
  listener: () => void,
): () => void {
  if (conversation === undefined || typeof conversation.subscribe !== 'function') return () => {}
  try {
    const off = conversation.subscribe(listener)
    return typeof off === 'function' ? off : () => {}
  } catch {
    return () => {}
  }
}

/**
 * 订阅当前会话 id。显式传入 sessionId（含空串）时以调用方为准，不再读取会话端口；
 * 否则跟随 ConversationPort 的当前会话并随其通知刷新。
 */
export function useCurrentSessionId(
  conversation: ConversationPort | undefined,
  explicit: string | undefined,
): string | null {
  const fallback = useSyncExternalStore(
    (listener) => subscribeConversation(conversation, listener),
    () => {
      if (conversation === undefined || typeof conversation.getCurrentSessionId !== 'function') {
        return null
      }
      try {
        const value = conversation.getCurrentSessionId()
        return typeof value === 'string' && value.length > 0 ? value : null
      } catch {
        return null
      }
    },
    () => null,
  )
  return explicit !== undefined ? explicit : fallback
}

/** 订阅指定会话尚未消费的目标记录 id；不是该会话的目标时返回 null。 */
export function usePendingRecordId(
  conversation: ConversationPort | undefined,
  sessionId: string | null | undefined,
): string | null {
  return useSyncExternalStore(
    (listener) => subscribeConversation(conversation, listener),
    () => {
      if (
        conversation === undefined ||
        typeof conversation.getPendingRecordId !== 'function' ||
        typeof sessionId !== 'string' ||
        sessionId.length === 0
      ) {
        return null
      }
      try {
        const value = conversation.getPendingRecordId(sessionId)
        return typeof value === 'string' && value.length > 0 ? value : null
      } catch {
        return null
      }
    },
    () => null,
  )
}

/**
 * 打开并订阅会话历史投影。open 为同步句柄；会话或端口变化时先释放旧句柄。
 * 每次 effect 用 active 栅栏丢弃迟到通知；卸载后不再提交状态。
 * 句柄缺失、open 抛错或读取快照抛错都按 undefined（未就绪）处理。
 */
export function useHistorySnapshot(
  port: HistoryProjectionPort | undefined,
  sessionId: string | null | undefined,
): HistorySnapshot | undefined {
  const key = typeof sessionId === 'string' ? sessionId : ''
  const [entry, setEntry] = useState<{
    readonly port: HistoryProjectionPort | undefined
    readonly sessionId: string
    readonly snapshot: HistorySnapshot | undefined
  }>({ port: undefined, sessionId: '', snapshot: undefined })

  useEffect(() => {
    let active = true
    if (port === undefined || typeof port.open !== 'function' || key.length === 0) {
      setEntry({ port, sessionId: key, snapshot: undefined })
      return undefined
    }
    let handle: HistoryProjectionHandle | undefined
    try {
      handle = port.open(key)
    } catch {
      handle = undefined
    }
    if (handle === undefined || typeof handle.getSnapshot !== 'function') {
      setEntry({ port, sessionId: key, snapshot: undefined })
      return undefined
    }
    const publish = (): void => {
      if (!active) return
      let next: HistorySnapshot | undefined
      try {
        next = handle.getSnapshot()
      } catch {
        next = undefined
      }
      setEntry((previous) =>
        previous.port === port && previous.sessionId === key && previous.snapshot === next
          ? previous
          : { port, sessionId: key, snapshot: next },
      )
    }
    publish()
    let off: (() => void) | undefined
    try {
      if (typeof handle.subscribe === 'function') off = handle.subscribe(publish)
    } catch {
      off = undefined
    }
    return () => {
      active = false
      if (typeof off === 'function') {
        try {
          off()
        } catch {
          // 宿主退订异常不阻断句柄释放。
        }
      }
      try {
        handle.dispose()
      } catch {
        // 句柄释放异常不影响下一次渲染。
      }
    }
  }, [port, key])

  return entry.port === port && entry.sessionId === key ? entry.snapshot : undefined
}

/** 语言或字典变化时触发组件重渲染；卸载时退订。 */
export function useLocaleRevision(locale: LocalePort | undefined): void {
  const [, setRevision] = useState(0)
  useEffect(() => {
    if (locale === undefined || typeof locale.subscribe !== 'function') return undefined
    let active = true
    let off: (() => void) | undefined
    try {
      off = locale.subscribe(() => {
        if (active) setRevision((value) => value + 1)
      })
    } catch {
      off = undefined
    }
    return () => {
      active = false
      if (typeof off === 'function') {
        try {
          off()
        } catch {
          // 忽略宿主退订异常。
        }
      }
    }
  }, [locale])
}

/** 读取 UiPort 快照（主题/视口/portal 宿主）；缺失或抛错时退回安全空快照。 */
export function useUiState(ui: UiPort | undefined): UiState {
  const [state, setState] = useState<UiState>(() => {
    if (ui === undefined) return EMPTY_UI_STATE
    try {
      return ui.getSnapshot()
    } catch {
      return EMPTY_UI_STATE
    }
  })
  useEffect(() => {
    if (ui === undefined || typeof ui.subscribe !== 'function') return undefined
    let active = true
    let off: (() => void) | undefined
    const read = (): void => {
      if (!active) return
      try {
        setState(ui.getSnapshot())
      } catch {
        // 保留上一个安全快照。
      }
    }
    read()
    try {
      off = ui.subscribe(read)
    } catch {
      off = undefined
    }
    return () => {
      active = false
      if (typeof off === 'function') {
        try {
          off()
        } catch {
          // 忽略宿主退订异常。
        }
      }
    }
  }, [ui])
  return ui === undefined ? EMPTY_UI_STATE : state
}
