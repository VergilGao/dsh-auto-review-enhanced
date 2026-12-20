/**
 * DSH Client 配置表单适配器。
 * 仅本模块读取 ctx.configForms 的宿主快照/修订号/boolean 写入结果；
 * 草稿永远由上层保存，这里不缓存未确认的值。DSH 0.3 的
 * ConfigForm.mutate 只有 boolean 结果（false 同时涵盖拒绝、冲突与跳过），
 * 因此写入失败后结合恢复后的宿主修订号与可写状态区分原因；宿主抛出的
 * 传输异常原样拒绝。带有明确冲突/拒绝/不可用标记的异常或结果对象会被
 * 映射为对应结果，以便上层保留草稿并按原因提示。
 */

import { PLUGIN_ROW_ID } from '../../../shared/identity.js'
import {
  SETTINGS_FIELDS,
  validateSettings,
  type Settings,
} from '../../../shared/settings.js'
import type {
  FormOperation,
  SettingsFormPort,
  SettingsFormSnapshot,
  SettingsMutationFailureReason,
  SettingsMutationResult,
} from '../../ports.js'

const noop = (): void => {}
const UNAVAILABLE_MESSAGE = 'settings form is unavailable'

const UNAVAILABLE_SNAPSHOT: SettingsFormSnapshot = Object.freeze({
  status: 'unavailable',
  value: null,
  revision: null,
  writable: false,
})

function isObjectLike(value: unknown): value is Record<string, unknown> {
  return value !== null && (typeof value === 'object' || typeof value === 'function')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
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

function validRevision(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

const unavailableWith = (revision: number | null): SettingsFormSnapshot =>
  revision === null
    ? UNAVAILABLE_SNAPSHOT
    : Object.freeze({ status: 'unavailable', value: null, revision, writable: false })

function normalizeSnapshot(raw: unknown): SettingsFormSnapshot {
  if (!isRecord(raw)) return UNAVAILABLE_SNAPSHOT
  const revision = validRevision(raw.revision)
  const rawStatus = raw.status
  let status: SettingsFormSnapshot['status']
  if (rawStatus === 'loading' || rawStatus === 'ready' || rawStatus === 'unavailable') {
    status = rawStatus
  } else if (rawStatus === undefined) {
    // 接受只提供 value/writable 的桥接形状；真实 DSH 0.3 始终带 status。
    status = raw.value !== undefined ? 'ready' : 'loading'
  } else {
    return unavailableWith(revision)
  }

  if (status !== 'ready') {
    return Object.freeze({
      status,
      value: null,
      revision,
      writable: false,
    })
  }

  if (raw.value === undefined || raw.value === null) {
    return unavailableWith(revision)
  }
  try {
    // 共享校验是唯一取值规则；宿主值非法时不得进入可写 ready 状态。
    const value = validateSettings(raw.value)
    return Object.freeze({
      status: 'ready',
      value,
      revision,
      writable: raw.writable === true,
    })
  } catch {
    return unavailableWith(revision)
  }
}

function sameSettings(left: Settings | null, right: Settings | null): boolean {
  if (left === right) return true
  if (left === null || right === null) return false
  for (const field of SETTINGS_FIELDS) {
    if (left[field] !== right[field]) return false
  }
  return true
}

function sameSnapshot(left: SettingsFormSnapshot, right: SettingsFormSnapshot): boolean {
  return (
    left.status === right.status &&
    left.revision === right.revision &&
    left.writable === right.writable &&
    sameSettings(left.value, right.value)
  )
}

function normalizeFailureReason(value: unknown): SettingsMutationFailureReason | undefined {
  return value === 'conflict' || value === 'rejected' || value === 'unavailable'
    ? value
    : undefined
}

function messageOf(value: unknown): string | null {
  if (!isRecord(value)) return typeof value === 'string' && value.length > 0 ? value : null
  const message = propertyOf(value, 'message')
  if (typeof message === 'string' && message.length > 0) return message
  return null
}

function errorCodeOf(value: unknown): string | undefined {
  if (!isObjectLike(value)) return undefined
  const direct = propertyOf(value, 'code')
  if (typeof direct === 'string' && direct.length > 0) return direct
  const nested = propertyOf(value, 'error')
  if (isObjectLike(nested)) {
    const code = propertyOf(nested, 'code')
    if (typeof code === 'string' && code.length > 0) return code
  }
  return undefined
}

function httpStatusOf(value: unknown): number | undefined {
  if (!isObjectLike(value)) return undefined
  for (const key of ['status', 'statusCode'] as const) {
    const status = propertyOf(value, key)
    if (typeof status === 'number' && Number.isFinite(status)) return status
  }
  return undefined
}

/**
 * 仅在错误带明确分类标记时转换成端口结果；普通传输异常返回 undefined，
 * 由调用方原样拒绝，保留原始错误类型。
 */
function classifyRefusalValue(error: unknown): SettingsMutationResult | undefined {
  if (!isObjectLike(error) && typeof error !== 'string') return undefined
  const code = (errorCodeOf(error) ?? '').toLowerCase()
  const name = error instanceof Error ? error.name.toLowerCase() : ''
  const status = httpStatusOf(error)
  const message = messageOf(error)
  if (
    status === 409 ||
    code.includes('conflict') ||
    name.includes('conflict') ||
    code === 'stale-revision' ||
    code === 'stale_revision'
  ) {
    return { ok: false, reason: 'conflict', message }
  }
  if (code.includes('unavailable')) {
    return { ok: false, reason: 'unavailable', message: message ?? UNAVAILABLE_MESSAGE }
  }
  if (
    code.includes('rejected') ||
    code.includes('validation') ||
    code === 'invalid' ||
    code === 'forbidden'
  ) {
    return { ok: false, reason: 'rejected', message }
  }
  return undefined
}

export interface SettingsFormAdapter extends SettingsFormPort {
  /** 释放宿主表单订阅；幂等。之后 mutate 返回 unavailable，订阅为无操作。 */
  dispose(): void
}

function resolveForm(ctx: unknown): unknown {
  const service = serviceOf(ctx, 'configForms')
  const get = methodOf(service, 'get')
  if (get === undefined) return undefined
  try {
    const form = Reflect.apply(get, service, [PLUGIN_ROW_ID])
    // 缺少快照或写入方法的表单按不可用处理，避免界面展示可写却无法保存。
    if (!isObjectLike(form)) return undefined
    return methodOf(form, 'getSnapshot') !== undefined && methodOf(form, 'mutate') !== undefined
      ? form
      : undefined
  } catch {
    return undefined
  }
}

function rawSnapshotOf(form: unknown): unknown {
  const getSnapshot = methodOf(form, 'getSnapshot')
  if (getSnapshot === undefined) return undefined
  try {
    return Reflect.apply(getSnapshot, form, [])
  } catch {
    return undefined
  }
}

/**
 * 创建配置表单端口。getSnapshot 在宿主快照语义未变时返回同一引用；
 * subscribe 在所有本地监听者离开或 dispose 时退订宿主。
 */
export function createSettingsFormPort(ctx: unknown): SettingsFormAdapter {
  const listeners = new Set<() => void>()
  let hostOff: (() => void) | undefined
  let currentSnapshot: SettingsFormSnapshot | undefined
  let disposed = false

  const refreshSnapshot = (): SettingsFormSnapshot => {
    const form = resolveForm(ctx)
    const next = normalizeSnapshot(form === undefined ? undefined : rawSnapshotOf(form))
    if (currentSnapshot !== undefined && sameSnapshot(currentSnapshot, next)) {
      return currentSnapshot
    }
    currentSnapshot = next
    return next
  }

  const notifyListeners = (): void => {
    if (disposed) return
    for (const listener of [...listeners]) {
      try {
        listener()
      } catch {
        // 单个订阅者异常不影响其余界面刷新。
      }
    }
  }

  const onHostChange = (): void => {
    if (disposed) return
    const previous = currentSnapshot
    const next = refreshSnapshot()
    if (previous !== next) notifyListeners()
  }

  const detachHost = (): void => {
    const off = hostOff
    hostOff = undefined
    if (off === undefined) return
    try {
      off()
    } catch {
      // 宿主退订异常不阻断本地清理。
    }
  }

  const attachHost = (): void => {
    if (hostOff !== undefined || disposed) return
    const form = resolveForm(ctx)
    const subscribe = methodOf(form, 'subscribe')
    if (subscribe === undefined) return
    try {
      const off = Reflect.apply(subscribe, form, [onHostChange])
      if (typeof off === 'function') hostOff = off as () => void
    } catch {
      hostOff = undefined
    }
  }

  const refreshAndNotify = (): void => {
    const previous = currentSnapshot
    const next = refreshSnapshot()
    if (previous !== next && listeners.size > 0) notifyListeners()
  }

  const classifyBooleanRefusal = (
    form: unknown,
    before: SettingsFormSnapshot,
    revision: number | undefined,
    message: string | null,
  ): SettingsMutationResult => {
    const after = normalizeSnapshot(rawSnapshotOf(form))
    if (after.status !== 'ready' || after.value === null || !after.writable) {
      return {
        ok: false,
        reason: 'unavailable',
        message: message ?? (after.status === 'unavailable' ? UNAVAILABLE_MESSAGE : null),
      }
    }
    if (revision !== undefined) {
      // 恢复后的宿主修订号仍等于写入栅栏：版本未前移，不是冲突。
      if (after.revision === null) {
        return { ok: false, reason: 'unavailable', message: message ?? UNAVAILABLE_MESSAGE }
      }
      if (after.revision !== revision) {
        return { ok: false, reason: 'conflict', message }
      }
      return { ok: false, reason: 'rejected', message }
    }
    // 未显式给 revision 时，比较调用前后的宿主修订号判断是否发生版本竞争。
    if (
      before.revision !== null &&
      after.revision !== null &&
      after.revision !== before.revision
    ) {
      return { ok: false, reason: 'conflict', message }
    }
    return { ok: false, reason: 'rejected', message }
  }

  return {
    getSnapshot(): SettingsFormSnapshot {
      return refreshSnapshot()
    },
    subscribe(listener: () => void): () => void {
      if (disposed || typeof listener !== 'function') return noop
      listeners.add(listener)
      if (hostOff === undefined) attachHost()
      let active = true
      return () => {
        if (!active) return
        active = false
        if (!listeners.delete(listener)) return
        if (listeners.size === 0) detachHost()
      }
    },
    async mutate(
      operations: readonly FormOperation[],
      revision: number | undefined,
    ): Promise<SettingsMutationResult> {
      if (disposed) {
        return { ok: false, reason: 'unavailable', message: UNAVAILABLE_MESSAGE }
      }
      const form = resolveForm(ctx)
      const mutate = methodOf(form, 'mutate')
      if (form === undefined || mutate === undefined) {
        return { ok: false, reason: 'unavailable', message: UNAVAILABLE_MESSAGE }
      }
      const before = normalizeSnapshot(rawSnapshotOf(form))
      let result: unknown
      try {
        result = await Reflect.apply(mutate, form, [operations, revision])
      } catch (error) {
        const classified = classifyRefusalValue(error)
        if (classified !== undefined) {
          refreshAndNotify()
          return classified
        }
        // 传输失败保留原始异常类型与堆栈，供上层按普通失败处理。
        throw error
      }
      refreshAndNotify()

      if (result === true) return { ok: true }
      if (result === false) return classifyBooleanRefusal(form, before, revision, null)

      if (isRecord(result) && result.ok === true) return { ok: true }
      if (isRecord(result) && result.ok === false) {
        const explicitReason = normalizeFailureReason(result.reason)
        const explicitMessage =
          typeof result.message === 'string' ? result.message : messageOf(result.error)
        if (explicitReason !== undefined) {
          return {
            ok: false,
            reason: explicitReason,
            message:
              explicitMessage ??
              (explicitReason === 'unavailable' ? UNAVAILABLE_MESSAGE : null),
          }
        }
        const classified = classifyRefusalValue(result.error)
        if (classified !== undefined) return classified
        return classifyBooleanRefusal(form, before, revision, explicitMessage)
      }
      return {
        ok: false,
        reason: 'unavailable',
        message: 'settings mutation returned an invalid result',
      }
    },
    dispose(): void {
      if (disposed) return
      disposed = true
      detachHost()
      listeners.clear()
    },
  }
}
