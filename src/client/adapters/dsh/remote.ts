/**
 * DSH Client 远程权限目录与模型目录适配器。
 * 仅本模块读取 ctx.remote/ctx.connection 及其结果封装；端口与界面只看到
 * 规范化后的目录或可展示的 Error。DSH 的目录事件只携带失效通知，
 * 读取方收到通知后应重新调用 list()。
 */

import type {
  ModelCatalog,
  ModelCatalogEntry,
  ModelCatalogPort,
  ModelReasoning,
  ModelReasoningEffortOption,
  PermissionCatalog,
  PermissionClientPort,
  PermissionOption,
} from '../../ports.js'

const CATALOG_CHANGED_EVENT = 'permission-presets/catalog-changed'

const noop = (): void => {}

function isObjectLike(value: unknown): value is Record<string, unknown> {
  return value !== null && (typeof value === 'object' || typeof value === 'function')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function hasOwn(target: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(target, key)
}

function propertyOf(target: unknown, name: string): unknown {
  if (!isObjectLike(target)) return undefined
  try {
    return target[name]
  } catch {
    return undefined
  }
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

function errorDetail(error: unknown): string {
  if (isObjectLike(error)) {
    const message = propertyOf(error, 'message')
    if (typeof message === 'string' && message.length > 0) return message
    const code = propertyOf(error, 'code')
    if (typeof code === 'string' && code.length > 0) return code
  }
  if (error instanceof Error && error.message.length > 0) return error.message
  if (typeof error === 'string' && error.length > 0) return error
  return 'remote request failed'
}

function errorCode(error: unknown): string | undefined {
  if (!isObjectLike(error)) return undefined
  const code = propertyOf(error, 'code')
  return typeof code === 'string' && code.length > 0 ? code : undefined
}

/** 可展示的适配器错误；code 区分不可用、传输失败、宿主拒绝与畸形响应。 */
export class RemoteAdapterError extends Error {
  readonly code: string
  readonly operation: string

  constructor(code: string, operation: string, message: string, cause?: unknown) {
    super(
      `${operation}: ${message}`,
      cause === undefined ? undefined : { cause },
    )
    this.name = 'RemoteAdapterError'
    this.code = code
    this.operation = operation
  }
}

function invalidResponse(operation: string, detail: string): RemoteAdapterError {
  return new RemoteAdapterError('invalid-response', operation, detail)
}

function hasRemoteEnvelope(value: Record<string, unknown>): boolean {
  return hasOwn(value, 'ok') && typeof value.ok === 'boolean'
}

/**
 * 解包 DSH RemoteResult（{ ok: true, value } / { ok: false, error }），
 * 同时容忍直接返回的载荷与仅包一层 result 的传输包装。失败分支转成带
 * 宿主错误码的 RemoteAdapterError，保留宿主提供的可展示消息。
 */
function unwrapRemoteResult(input: unknown, operation: string): unknown {
  let current = input
  for (let depth = 0; depth < 4; depth += 1) {
    if (!isRecord(current)) break
    if (hasRemoteEnvelope(current)) {
      if (current.ok === true) {
        if (hasOwn(current, 'value')) {
          current = current.value
          continue
        }
        return undefined
      }
      const error = current.error
      throw new RemoteAdapterError(
        errorCode(error) ?? 'remote-error',
        operation,
        errorDetail(error),
      )
    }
    if (hasOwn(current, 'result')) {
      const wrapped = current.result
      if (isRecord(wrapped) && hasRemoteEnvelope(wrapped)) {
        current = wrapped
        continue
      }
    }
    break
  }
  return current
}

async function invokeRemote(
  ctx: unknown,
  namespaceName: 'permissionPresets' | 'models',
  methodName: 'catalog' | 'set',
  args: unknown[],
): Promise<unknown> {
  const operation = `${namespaceName}.${methodName}`
  const remote = serviceOf(ctx, 'remote')
  if (!isObjectLike(remote)) {
    throw new RemoteAdapterError('unavailable', operation, 'DSH remote service is unavailable')
  }
  const namespace = propertyOf(remote, namespaceName)
  if (!isObjectLike(namespace)) {
    throw new RemoteAdapterError(
      'unavailable',
      operation,
      `DSH remote namespace "${namespaceName}" is unavailable`,
    )
  }
  const method = propertyOf(namespace, methodName)
  if (typeof method !== 'function') {
    throw new RemoteAdapterError(
      'unavailable',
      operation,
      `DSH remote method "${operation}" is unavailable`,
    )
  }
  let raw: unknown
  try {
    raw = await Reflect.apply(method as (...values: unknown[]) => unknown, namespace, args)
  } catch (error) {
    if (error instanceof RemoteAdapterError) throw error
    throw new RemoteAdapterError('transport', operation, errorDetail(error), error)
  }
  return unwrapRemoteResult(raw, operation)
}

function normalizedDescription(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null
}

function normalizePermissionOption(raw: unknown, operation: string): PermissionOption {
  if (!isRecord(raw)) {
    throw invalidResponse(operation, 'permission catalog option must be an object')
  }
  const value = raw.value
  if (typeof value !== 'string' || value.length === 0) {
    throw invalidResponse(operation, 'permission catalog option value must be a non-empty string')
  }
  const rawName = raw.name
  const name = typeof rawName === 'string' && rawName.trim().length > 0 ? rawName : value
  return {
    value,
    name,
    description: normalizedDescription(raw.description),
  }
}

function normalizePermissionOptions(raw: unknown, operation: string): PermissionOption[] {
  if (!Array.isArray(raw)) return []
  const options: PermissionOption[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    const option = normalizePermissionOption(item, operation)
    // 稳定键按 value 去重；宿主顺序与首项标签保持不变。
    if (seen.has(option.value)) continue
    seen.add(option.value)
    options.push(option)
  }
  return options
}

function normalizePermissionCatalog(raw: unknown, operation: string): PermissionCatalog {
  if (!isRecord(raw) || !Array.isArray(raw.options)) {
    throw invalidResponse(operation, 'permission catalog options must be an array')
  }
  return {
    options: normalizePermissionOptions(raw.options, operation),
    defaultOptions: normalizePermissionOptions(raw.defaultOptions, operation),
    defaultPreset: typeof raw.defaultPreset === 'string' ? raw.defaultPreset : '',
  }
}

function normalizeReasoning(raw: unknown): ModelReasoning | null {
  if (!isRecord(raw)) return null
  const efforts: ModelReasoningEffortOption[] = []
  const seen = new Set<string>()
  if (Array.isArray(raw.efforts)) {
    for (const item of raw.efforts) {
      let id: string
      let name: string
      let description: string | null
      if (typeof item === 'string') {
        const trimmed = item.trim()
        if (trimmed.length === 0) continue
        id = trimmed
        name = trimmed
        description = null
      } else if (isRecord(item)) {
        const rawId = item.id
        if (typeof rawId !== 'string' || rawId.trim().length === 0) continue
        id = rawId.trim()
        const rawName = item.name
        name = typeof rawName === 'string' && rawName.trim().length > 0 ? rawName.trim() : id
        description = normalizedDescription(item.description)
      } else {
        continue
      }
      if (seen.has(id)) continue
      seen.add(id)
      efforts.push({ id, name, description })
    }
  }
  const rawDefault = raw.defaultEffort
  const defaultEffort =
    typeof rawDefault === 'string' && rawDefault.trim().length > 0 ? rawDefault.trim() : null
  return { efforts, defaultEffort }
}

function normalizeModel(raw: unknown, operation: string): ModelCatalogEntry | undefined {
  if (!isRecord(raw)) {
    throw invalidResponse(operation, 'model catalog entry must be an object')
  }
  const rawId = raw.id
  if (typeof rawId !== 'string') return undefined
  const id = rawId.trim()
  if (id.length === 0) return undefined
  const rawName = raw.name
  const name = typeof rawName === 'string' && rawName.trim().length > 0 ? rawName.trim() : id
  return {
    id,
    name,
    description: normalizedDescription(raw.description),
    reasoning: normalizeReasoning(raw.reasoning),
  }
}

function normalizeModelCatalog(raw: unknown, operation: string): ModelCatalog {
  if (!isRecord(raw)) {
    throw invalidResponse(operation, 'model catalog must be an object')
  }
  const groups = Array.isArray(raw.groups)
    ? raw.groups
    : Array.isArray(raw.providers)
      ? raw.providers
      : undefined
  if (groups === undefined) {
    throw invalidResponse(operation, 'model catalog groups must be an array')
  }
  type MutableProvider = {
    id: string
    name: string
    models: ModelCatalogEntry[]
  }
  const providers: MutableProvider[] = []
  const byProvider = new Map<string, MutableProvider>()
  const pairKeys = new Map<string, Set<string>>()
  for (const group of groups) {
    if (!isRecord(group)) {
      throw invalidResponse(operation, 'model catalog provider must be an object')
    }
    const rawId = group.id
    if (typeof rawId !== 'string') continue
    const providerId = rawId.trim()
    if (providerId.length === 0) continue
    if (!Array.isArray(group.models)) {
      throw invalidResponse(operation, 'model catalog provider models must be an array')
    }
    let provider = byProvider.get(providerId)
    if (provider === undefined) {
      const rawName = group.name
      const name =
        typeof rawName === 'string' && rawName.trim().length > 0 ? rawName.trim() : providerId
      provider = { id: providerId, name, models: [] }
      byProvider.set(providerId, provider)
      providers.push(provider)
    }
    let seenPairs = pairKeys.get(providerId)
    if (seenPairs === undefined) {
      seenPairs = new Set<string>()
      pairKeys.set(providerId, seenPairs)
    }
    for (const modelRaw of group.models) {
      const model = normalizeModel(modelRaw, operation)
      if (model === undefined) continue
      if (seenPairs.has(model.id)) continue
      seenPairs.add(model.id)
      provider.models.push(model)
    }
  }
  return { providers: providers.filter((provider) => provider.models.length > 0) }
}

export interface PermissionClientAdapter extends PermissionClientPort {
  /** 释放宿主目录/连接监听；幂等，释放后订阅为无操作。 */
  dispose(): void
}

/**
 * 创建权限目录客户端。list/setPreset 每次调用都重新解析 ctx.remote，
 * 任何缺失或抛错都转成 rejected Promise；订阅在首个监听者出现时挂载，
 * 最后一个监听者退订或 dispose 时调用宿主返回的退订器。
 */
export function createPermissionClient(ctx: unknown): PermissionClientAdapter {
  const listeners = new Set<() => void>()
  let hostOffs: Array<() => void> = []
  let attached = false
  let disposed = false

  const notify = (): void => {
    if (disposed) return
    for (const listener of [...listeners]) {
      try {
        listener()
      } catch {
        // 单个界面订阅者异常不得阻断其他刷新。
      }
    }
  }

  const detachHost = (): void => {
    if (!attached) return
    attached = false
    const offs = hostOffs
    hostOffs = []
    for (const off of offs.reverse()) {
      try {
        off()
      } catch {
        // 单个清理异常不阻断其余宿主退订。
      }
    }
  }

  const attachHost = (): void => {
    if (attached || disposed) return
    attached = true
    const offs: Array<() => void> = []
    const remote = serviceOf(ctx, 'remote')
    if (isObjectLike(remote)) {
      const on = propertyOf(remote, '$on')
      if (typeof on === 'function') {
        try {
          const off = Reflect.apply(on as (...args: unknown[]) => unknown, remote, [
            CATALOG_CHANGED_EVENT,
            notify,
          ])
          if (typeof off === 'function') offs.push(off as () => void)
        } catch {
          // 事件通道不可用时仍尝试连接代际回退。
        }
      }
    }
    const connection = serviceOf(ctx, 'connection')
    if (isObjectLike(connection)) {
      const generation = propertyOf(connection, 'generation')
      if (isObjectLike(generation)) {
        const subscribe = propertyOf(generation, 'subscribe')
        if (typeof subscribe === 'function') {
          try {
            const off = Reflect.apply(subscribe as (...args: unknown[]) => unknown, generation, [
              notify,
            ])
            if (typeof off === 'function') offs.push(off as () => void)
          } catch {
            // 连接代际订阅失败不影响目录读取本身。
          }
        }
      }
    }
    hostOffs = offs
  }

  return {
    async list(): Promise<PermissionCatalog> {
      const raw = await invokeRemote(ctx, 'permissionPresets', 'catalog', [])
      return normalizePermissionCatalog(raw, 'permissionPresets.catalog')
    },
    async setPreset(sessionId: string, preset: string): Promise<void> {
      await invokeRemote(ctx, 'permissionPresets', 'set', [{ sessionId, preset }])
    },
    subscribe(listener: () => void): () => void {
      if (disposed || typeof listener !== 'function') return noop
      listeners.add(listener)
      if (!attached) attachHost()
      let active = true
      return () => {
        if (!active) return
        active = false
        if (!listeners.delete(listener)) return
        if (listeners.size === 0) detachHost()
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

/**
 * 创建模型目录客户端。DSH 0.3 remote.models.catalog() 返回按 provider
 * 分组的 groups；这里规范化成端口要求的 providers，并保留模型/提供方
 * 名称、说明、推理强度列表与默认强度，不因目录暂时不可用而丢弃已存值。
 */
export function createModelCatalog(ctx: unknown): ModelCatalogPort {
  return {
    async list(): Promise<ModelCatalog> {
      const raw = await invokeRemote(ctx, 'models', 'catalog', [])
      return normalizeModelCatalog(raw, 'models.catalog')
    },
  }
}

/** 组合入口可选的一次性装配辅助；与分别调用两个工厂等价。 */
export function createRemoteAdapters(ctx: unknown): {
  readonly permissionClient: PermissionClientAdapter
  readonly modelCatalog: ModelCatalogPort
} {
  return {
    permissionClient: createPermissionClient(ctx),
    modelCatalog: createModelCatalog(ctx),
  }
}
