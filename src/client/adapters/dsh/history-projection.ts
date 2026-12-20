/**
 * DSH Client 审批历史只读投影适配器。
 * DSH 的 Host 计算整值投影，客户端以会话绑定的 projections.faceOf(key)
 * 读取；尚未保留的会话（例如归档会话）通过 sessions.retain 取得临时引用，
 * 引用在句柄 dispose 时释放。open(sessionId) 保持同步签名：引用可立即
 * 返回时直接绑定；绑定或初始历史异步到达时先返回句柄并在到达后通知。
 * 投影键、保留选项、引用计数与投影值校验都只存在于本适配器。
 */

import type { HistorySnapshot } from '../../../shared/history.js'
import { HISTORY_PROJECTION_KEY } from '../../../shared/identity.js'
import type { HistoryProjectionHandle, HistoryProjectionPort } from '../../ports.js'

const noop = (): void => {}
const NO_VALUE = Symbol('no-history-snapshot')

function isObjectLike(value: unknown): value is Record<string, unknown> {
  return value !== null && (typeof value === 'object' || typeof value === 'function')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  if (!isObjectLike(value)) return false
  try {
    return typeof value.then === 'function'
  } catch {
    return false
  }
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

interface ProjectionFaceLike {
  getSnapshot(): unknown
  subscribe?: ((listener: () => void) => unknown) | undefined
}

function resolveFace(binding: unknown): ProjectionFaceLike | undefined {
  const session = propertyOf(binding, 'session')
  const projections = propertyOf(session, 'projections')
  const faceOf = propertyOf(projections, 'faceOf')
  if (typeof faceOf !== 'function') return undefined
  try {
    const face = Reflect.apply(faceOf as (...args: unknown[]) => unknown, projections, [
      HISTORY_PROJECTION_KEY,
    ])
    if (!isObjectLike(face) || typeof face.getSnapshot !== 'function') return undefined
    const subscribe = propertyOf(face, 'subscribe')
    return {
      getSnapshot: () => Reflect.apply(face.getSnapshot as (...args: unknown[]) => unknown, face, []),
      subscribe:
        typeof subscribe === 'function'
          ? (listener: () => void) =>
              Reflect.apply(subscribe as (...args: unknown[]) => unknown, face, [listener])
          : undefined,
    }
  } catch {
    return undefined
  }
}

/** 仅接受完整、形状正确的宿主快照；其它值按缺失投影处理。 */
function validateSnapshot(raw: unknown): HistorySnapshot | undefined {
  if (!isRecord(raw)) return undefined
  if (
    typeof raw.available !== 'boolean' ||
    typeof raw.limit !== 'number' ||
    !Number.isFinite(raw.limit) ||
    !Array.isArray(raw.records)
  ) {
    return undefined
  }
  // 快照由 Host 投影生成，保留原引用以便界面按引用比较避免重复渲染。
  return raw as unknown as HistorySnapshot
}

function releaseReference(reference: unknown): void {
  if (reference === undefined || reference === null) return
  try {
    const release = propertyOf(reference, 'release')
    if (typeof release === 'function') {
      Reflect.apply(release as (...args: unknown[]) => unknown, reference, [])
      return
    }
    const dispose = propertyOf(reference, 'dispose')
    if (typeof dispose === 'function') {
      Reflect.apply(dispose as (...args: unknown[]) => unknown, reference, [])
    }
  } catch {
    // 释放宿主引用失败不阻断句柄清理。
  }
}

/**
 * 创建审批历史投影端口。open(sessionId) 同步返回句柄；无会话服务、无绑定
 * 且无法保留、或投影服务缺失时返回 undefined，绝不向调用方抛错。
 */
export function createHistoryProjectionPort(ctx: unknown): HistoryProjectionPort {
  return {
    open(sessionId: string): HistoryProjectionHandle | undefined {
      if (typeof sessionId !== 'string' || sessionId.length === 0) return undefined
      const sessions = serviceOf(ctx, 'sessions')
      if (!isObjectLike(sessions)) return undefined

      const listeners = new Set<() => void>()
      let disposed = false
      let face: ProjectionFaceLike | undefined
      let faceOff: (() => void) | undefined
      let ownedReference: unknown
      let lastPublished: unknown = NO_VALUE

      const readSnapshot = (): HistorySnapshot | undefined => {
        if (disposed || face === undefined) return undefined
        try {
          return validateSnapshot(face.getSnapshot())
        } catch {
          return undefined
        }
      }

      const notify = (): void => {
        if (disposed) return
        for (const listener of [...listeners]) {
          try {
            listener()
          } catch {
            // 单个订阅者异常不影响其它界面刷新与清理。
          }
        }
      }

      const publishIfChanged = (): void => {
        if (disposed) return
        const next = readSnapshot()
        if (lastPublished !== NO_VALUE && next === lastPublished) return
        lastPublished = next
        notify()
      }

      const detachFace = (): void => {
        face = undefined
        const off = faceOff
        faceOff = undefined
        if (off === undefined) return
        try {
          off()
        } catch {
          // 宿主投影退订异常不阻断释放。
        }
      }

      const detachFaceSubscription = (): void => {
        const off = faceOff
        faceOff = undefined
        if (off === undefined) return
        try {
          off()
        } catch {
          // 宿主投影退订异常不阻断清理。
        }
      }

      const attachFaceSubscription = (): void => {
        if (disposed || face === undefined || faceOff !== undefined) return
        if (face.subscribe === undefined) return
        try {
          const off = face.subscribe(() => {
            publishIfChanged()
          })
          if (typeof off === 'function') faceOff = off as () => void
        } catch {
          // 宿主投影订阅不可用时仍可只读 getSnapshot。
          faceOff = undefined
        }
      }

      const attachFace = (candidate: unknown): boolean => {
        if (disposed) return false
        const nextFace = resolveFace(candidate)
        if (nextFace === undefined) return false
        if (face === nextFace) return true
        detachFaceSubscription()
        face = nextFace
        lastPublished = NO_VALUE
        if (listeners.size > 0) {
          attachFaceSubscription()
          publishIfChanged()
        } else {
          lastPublished = readSnapshot()
        }
        return true
      }

      const releaseOwned = (): void => {
        const reference = ownedReference
        ownedReference = undefined
        if (reference !== undefined) releaseReference(reference)
      }

      const readBinding = (reference: unknown): unknown => {
        try {
          return propertyOf(reference, 'binding')
        } catch {
          return undefined
        }
      }

      const watchReady = (reference: unknown): void => {
        const ready = propertyOf(reference, 'ready')
        if (!isThenable(ready)) return
        void Promise.resolve(ready)
          .then(
            () => {
              if (disposed) return
              if (face === undefined) {
                const binding = readBinding(reference)
                if (binding !== undefined && attachFace(binding)) {
                  publishIfChanged()
                } else {
                  // ready 兑现后仍无法绑定投影：释放临时引用，避免保留泄漏。
                  releaseOwned()
                }
              } else {
                // 基线可能在 ready 兑现前已写入快照但没有触发订阅回调。
                publishIfChanged()
              }
            },
            () => {
              // 打开失败时保留已经可读的投影（例如归档历史的缓存视图）；
              // 无投影可用时句柄保持 undefined 快照，不产生未处理拒绝。
            },
          )
          .catch(() => {})
      }

      const acceptReference = (reference: unknown): boolean => {
        if (reference === undefined || reference === null) return false
        if (disposed) {
          releaseReference(reference)
          return false
        }
        ownedReference = reference
        const binding = readBinding(reference)
        if (binding !== undefined) {
          if (attachFace(binding)) {
            watchReady(reference)
            return true
          }
          // 已绑定会话仍缺少投影服务时按端口约定返回 undefined 并释放引用。
          releaseOwned()
          return false
        }
        // 绑定尚未就绪（或 getter 暂时抛错）时等待 ready 到达后再绑定。
        const ready = propertyOf(reference, 'ready')
        if (isThenable(ready)) {
          watchReady(reference)
          return true
        }
        releaseOwned()
        return false
      }

      const handle: HistoryProjectionHandle = {
        getSnapshot(): HistorySnapshot | undefined {
          return readSnapshot()
        },
        subscribe(listener: () => void): () => void {
          if (disposed || typeof listener !== 'function') return noop
          listeners.add(listener)
          attachFaceSubscription()
          publishIfChanged()
          let active = true
          return () => {
            if (!active) return
            active = false
            if (!listeners.delete(listener)) return
            if (listeners.size === 0) detachFaceSubscription()
          }
        },
        dispose(): void {
          if (disposed) return
          disposed = true
          listeners.clear()
          detachFace()
          releaseOwned()
          lastPublished = NO_VALUE
        },
      }

      const tryExistingBinding = (): boolean => {
        const getBinding = methodOf(sessions, 'binding')
        if (getBinding === undefined) return false
        try {
          const binding = Reflect.apply(getBinding, sessions, [sessionId])
          if (binding === undefined || binding === null) return false
          return attachFace(binding)
        } catch {
          return false
        }
      }

      const retain = methodOf(sessions, 'retain')
      if (retain !== undefined) {
        let retained: unknown
        let retainedThrow = false
        try {
          // 保留一个独立引用使归档或非主视图会话在句柄存活期间持续可读。
          retained = Reflect.apply(retain, sessions, [
            sessionId,
            { source: 'workspaceAutoReview' },
          ])
        } catch {
          retainedThrow = true
        }
        if (!retainedThrow && isThenable(retained)) {
          // 兼容异步 retain 实现：先同步返回句柄，引用到达后再绑定或释放。
          void Promise.resolve(retained)
            .then(
              (reference) => {
                if (disposed) {
                  releaseReference(reference)
                  return
                }
                if (!acceptReference(reference)) {
                  // 迟到引用不可用时不保留资源。
                  releaseReference(reference)
                }
              },
              () => {},
            )
            .catch(() => {})
          return handle
        }
        if (!retainedThrow && retained !== undefined && retained !== null) {
          if (acceptReference(retained)) return handle
          if (tryExistingBinding()) return handle
          return undefined
        }
      }
      if (tryExistingBinding()) return handle
      return undefined
    },
  }
}
