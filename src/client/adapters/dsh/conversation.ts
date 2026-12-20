/**
 * DSH Client 会话与视图导航适配器。
 * 当前会话从 DSH 的 slot 会话作用域（或 uiSession 适配器）读取；审批视图
 * 切换使用 Conversation 会话 store 的 setView action（与原生标签点击同一
 * 路径），并尽力激活对应视图数据目标。待定位记录按会话保存在本适配器，
 * 直到审批视图以匹配 id 消费、被新目标覆盖或适配器释放。
 * 不直接读取/点击 DOM。
 */

import { HISTORY_VIEW_ID } from '../../../shared/identity.js'
import type { ConversationPort } from '../../ports.js'

const noop = (): void => {}
const CONVERSATION_SESSION_SLOT = 'conversation.session'
const CONVERSATION_STORE_PERSIST_KEY = 'dsh.conversation'

function isObjectLike(value: unknown): value is Record<string, unknown> {
  return value !== null && (typeof value === 'object' || typeof value === 'function')
}

function propertyOf(target: unknown, name: string): unknown {
  if (!isObjectLike(target)) return undefined
  try {
    return target[name]
  } catch {
    return undefined
  }
}

function methodOf(
  target: unknown,
  name: string,
): ((...args: unknown[]) => unknown) | undefined {
  const value = propertyOf(target, name)
  return typeof value === 'function' ? (value as (...args: unknown[]) => unknown) : undefined
}

function serviceOf(ctx: unknown, name: string): unknown {
  if (!isObjectLike(ctx)) return undefined
  try {
    const getter = ctx.get
    if (typeof getter === 'function') {
      const value = Reflect.apply(getter as (...args: unknown[]) => unknown, ctx, [name])
      if (value !== undefined && value !== null) return value
    }
  } catch {
    // ctx.get 失败时仍尝试直接属性；桥接对象可能只实现其中一种访问方式。
  }
  return propertyOf(ctx, name)
}

interface ObservableLike {
  getSnapshot(): unknown
  subscribe?: ((listener: () => void) => unknown) | undefined
}

function toObservable(candidate: unknown): ObservableLike | undefined {
  if (!isObjectLike(candidate)) return undefined
  const getSnapshot = propertyOf(candidate, 'getSnapshot')
  if (typeof getSnapshot !== 'function') return undefined
  const subscribe = propertyOf(candidate, 'subscribe')
  return {
    getSnapshot: () =>
      Reflect.apply(getSnapshot as (...args: unknown[]) => unknown, candidate, []),
    subscribe:
      typeof subscribe === 'function'
        ? (listener: () => void) =>
            Reflect.apply(subscribe as (...args: unknown[]) => unknown, candidate, [listener])
        : undefined,
  }
}

/**
 * DSH 0.3 的 ui-session 把当前会话绑定发布在 slots 的 session 作用域
 * current 上；优先经注入的 slots 读取，同时兼容直接暴露的 uiSession 适配器。
 */
function resolveCurrentObservable(ctx: unknown): ObservableLike | undefined {
  const candidates: unknown[] = []
  const slots = serviceOf(ctx, 'slots')
  if (isObjectLike(slots)) {
    const hostFace = methodOf(slots, 'hostFace')
    if (hostFace !== undefined) {
      try {
        const host = Reflect.apply(hostFace, slots, [])
        const scope = methodOf(host, 'scope')
        if (scope !== undefined) {
          const adapter = Reflect.apply(scope, host, ['session'])
          candidates.push(propertyOf(adapter, 'current'))
        }
      } catch {
        // 私有 hostFace 形状缺失时继续尝试公开 scope 或 uiSession。
      }
    }
    const slotScope = methodOf(slots, 'scope')
    if (slotScope !== undefined) {
      try {
        const adapter = Reflect.apply(slotScope, slots, ['session'])
        candidates.push(propertyOf(adapter, 'current'))
      } catch {
        // 继续后续候选。
      }
    }
  }
  const uiSession = serviceOf(ctx, 'uiSession')
  if (isObjectLike(uiSession)) {
    candidates.push(propertyOf(propertyOf(uiSession, 'adapter'), 'current'))
    candidates.push(propertyOf(uiSession, 'current'))
  }
  for (const candidate of candidates) {
    const observable = toObservable(candidate)
    if (observable !== undefined) return observable
  }
  return undefined
}

function sessionIdOfSnapshot(value: unknown): string | null {
  if (typeof value === 'string') return value.length > 0 ? value : null
  const key = propertyOf(value, 'key')
  return typeof key === 'string' && key.length > 0 ? key : null
}

function readCurrentSessionId(ctx: unknown): string | null {
  const observable = resolveCurrentObservable(ctx)
  if (observable === undefined) return null
  try {
    return sessionIdOfSnapshot(observable.getSnapshot())
  } catch {
    return null
  }
}

function resolveSessionScope(ctx: unknown, sessionId: string): unknown {
  const sessions = serviceOf(ctx, 'sessions')
  if (!isObjectLike(sessions)) return undefined
  const scope = methodOf(sessions, 'scope')
  if (scope !== undefined) {
    try {
      const value = Reflect.apply(scope, sessions, [sessionId])
      if (value !== undefined && value !== null) return value
    } catch {
      // 回退到已保留 binding 的 ctx。
    }
  }
  const binding = methodOf(sessions, 'binding')
  if (binding !== undefined) {
    try {
      return propertyOf(Reflect.apply(binding, sessions, [sessionId]), 'ctx')
    } catch {
      return undefined
    }
  }
  return undefined
}

/**
 * 通过 conversation.session store 的 setView action 切换标签，与原生头部
 * 点击走同一每会话状态路径；binding.activate 只激活数据目标，不能替代它。
 */
function switchConversationView(ctx: unknown, sessionId: string, viewId: string): boolean {
  try {
    const slots = serviceOf(ctx, 'slots')
    if (!isObjectLike(slots)) return false
    const entriesFn = methodOf(slots, 'entries')
    if (entriesFn === undefined) return false
    const rawEntries = Reflect.apply(entriesFn, slots, [CONVERSATION_SESSION_SLOT])
    if (!Array.isArray(rawEntries)) return false
    const entries = rawEntries.filter(
      (entry) => isObjectLike(entry) && propertyOf(entry, 'store') !== undefined,
    )
    const entry =
      entries.find(
        (item) =>
          propertyOf(propertyOf(propertyOf(item, 'store'), 'spec'), 'persist') ===
          CONVERSATION_STORE_PERSIST_KEY,
      ) ?? entries[0]
    if (entry === undefined) return false

    const scope = resolveSessionScope(ctx, sessionId)
    const binding = { key: String(sessionId), ctx: scope }
    let instance: unknown
    const hostFace = methodOf(slots, 'hostFace')
    if (hostFace !== undefined) {
      try {
        const host = Reflect.apply(hostFace, slots, [])
        const storeOf = methodOf(host, 'storeOf')
        if (storeOf !== undefined) {
          instance = Reflect.apply(storeOf, host, [entry, binding])
        }
      } catch {
        // 回退到 slots.storeOf（部分 DSH 版本/测试桥接只暴露它）。
      }
    }
    if (instance === undefined) {
      const storeOf = methodOf(slots, 'storeOf')
      if (storeOf !== undefined) {
        instance = Reflect.apply(storeOf, slots, [entry, binding])
      }
    }
    const actions = propertyOf(instance, 'actions')
    const setView = methodOf(actions, 'setView')
    if (setView === undefined) return false
    Reflect.apply(setView, actions, [viewId])
    return true
  } catch {
    return false
  }
}

/** 激活审批视图数据目标；它是切换后的补充动作，失败不否定标签切换。 */
function activateConversationTarget(ctx: unknown, sessionId: string, viewId: string): void {
  try {
    const uiConversation = serviceOf(ctx, 'uiConversation')
    const binding = methodOf(uiConversation, 'binding')
    if (binding === undefined) return
    const conversationBinding = Reflect.apply(binding, uiConversation, [sessionId])
    const activate = methodOf(conversationBinding, 'activate')
    if (activate !== undefined) {
      Reflect.apply(activate, conversationBinding, [viewId])
    }
  } catch {
    // 视图标签已经切换；数据目标激活失败留给视图自身的空/不可用状态。
  }
}

export interface ConversationAdapter extends ConversationPort {
  /** 释放当前会话订阅、监听者与待定位目标；幂等。 */
  dispose(): void
}

/**
 * 创建会话导航端口。subscribe 在当前会话变化或待定位记录变化时通知；
 * 最后一个订阅者离开时退订当前会话源，但待定位记录继续保留供重新挂载读取。
 */
export function createConversationPort(ctx: unknown): ConversationAdapter {
  const listeners = new Set<() => void>()
  const pendingBySession = new Map<string, string>()
  let sourceOff: (() => void) | undefined
  let attached = false
  let lastCurrentId: string | null = null
  let disposed = false

  const notify = (): void => {
    if (disposed) return
    for (const listener of [...listeners]) {
      try {
        listener()
      } catch {
        // 单个订阅者异常不影响其它界面刷新。
      }
    }
  }

  const detachSource = (): void => {
    if (!attached) return
    attached = false
    const off = sourceOff
    sourceOff = undefined
    if (off === undefined) return
    try {
      off()
    } catch {
      // 宿主退订异常不阻断本地清理。
    }
  }

  const attachSource = (): void => {
    if (attached || disposed) return
    const source = resolveCurrentObservable(ctx)
    if (source === undefined || source.subscribe === undefined) return
    try {
      const off = source.subscribe(() => {
        if (disposed) return
        const next = readCurrentSessionId(ctx)
        if (next === lastCurrentId) return
        lastCurrentId = next
        notify()
      })
      if (typeof off !== 'function') return
      sourceOff = off as () => void
      attached = true
    } catch {
      sourceOff = undefined
      attached = false
    }
  }

  return {
    getCurrentSessionId(): string | null {
      if (disposed) return null
      return readCurrentSessionId(ctx)
    },
    subscribe(listener: () => void): () => void {
      if (disposed || typeof listener !== 'function') return noop
      listeners.add(listener)
      if (!attached) {
        lastCurrentId = readCurrentSessionId(ctx)
        attachSource()
      }
      let active = true
      return () => {
        if (!active) return
        active = false
        if (!listeners.delete(listener)) return
        if (listeners.size === 0) detachSource()
      }
    },
    openApprovalView(sessionId: string, recordId?: string): boolean {
      if (disposed || typeof sessionId !== 'string' || sessionId.length === 0) return false
      if (!switchConversationView(ctx, sessionId, HISTORY_VIEW_ID)) return false
      activateConversationTarget(ctx, sessionId, HISTORY_VIEW_ID)
      if (typeof recordId === 'string' && recordId.length > 0) {
        if (pendingBySession.get(sessionId) !== recordId) {
          pendingBySession.set(sessionId, recordId)
          notify()
        }
      }
      return true
    },
    getPendingRecordId(sessionId: string): string | null {
      if (disposed) return null
      return pendingBySession.get(sessionId) ?? null
    },
    consumePendingRecordId(sessionId: string, recordId: string): void {
      if (disposed) return
      if (pendingBySession.get(sessionId) !== recordId) return
      pendingBySession.delete(sessionId)
      notify()
    },
    dispose(): void {
      if (disposed) return
      disposed = true
      detachSource()
      listeners.clear()
      pendingBySession.clear()
    },
  }
}
