/**
 * 工作区审查权限预设：只管理本插件自己的键，不复制或改写 DSH 原生预设。
 * 该文件集中封装 permissionPresets 服务的私有可写表面与能力探测。
 */

export interface WorkspacePresetSpec {
  readonly sandbox: 'workspace-write'
  readonly approval: 'ask'
  readonly name: string
  readonly description: string
}

const WORKSPACE_PRESET_NAME = 'Auto review (workspace)'
const WORKSPACE_PRESET_DESCRIPTION =
  'Use the native workspace sandbox and review approval requests with the configured independent read-only reviewer.'

export const WORKSPACE_PRESET_SPEC: WorkspacePresetSpec = Object.freeze({
  sandbox: 'workspace-write',
  approval: 'ask',
  name: WORKSPACE_PRESET_NAME,
  description: WORKSPACE_PRESET_DESCRIPTION,
})

/**
 * 每次登记可使用独立冻结规格，便于清理时用对象身份确认该键仍由本插件拥有。
 * 目录展示文案使用英文回退值；Client 按 PRESET_KEY 与 locale 键本地化自建预设。
 */
export function createWorkspacePresetSpec(): WorkspacePresetSpec {
  return Object.freeze({
    sandbox: 'workspace-write',
    approval: 'ask',
    name: WORKSPACE_PRESET_NAME,
    description: WORKSPACE_PRESET_DESCRIPTION,
  })
}

function isObjectLike(value: unknown): value is Record<string, unknown> {
  return value !== null && (typeof value === 'object' || typeof value === 'function')
}

function inspectService(service: unknown): {
  presets: Record<string, unknown>
  notify: () => unknown
} {
  const unsupported = (): Error =>
    new Error('workspace-auto-review: unsupported permission preset service')
  if (!isObjectLike(service) || Array.isArray(service)) {
    throw unsupported()
  }
  let presets: unknown
  let notify: unknown
  try {
    presets = service.presets
    notify = service.emitCatalogChanged
  } catch (error) {
    throw new Error('workspace-auto-review: unsupported permission preset service', { cause: error })
  }
  if (
    !isObjectLike(presets) ||
    Array.isArray(presets) ||
    !Object.isExtensible(presets) ||
    typeof notify !== 'function'
  ) {
    throw unsupported()
  }
  const notifyMethod = notify as (this: unknown) => unknown
  return { presets, notify: () => notifyMethod.call(service) }
}

/**
 * 把本插件预设写入服务自己的 presets 表并通知目录刷新一次。
 * 已存在同名自有键时拒绝覆盖；通知失败会回滚本次插入，避免遗留无人管理的键。
 * 清理函数幂等，只删除仍指向本次 spec 的自有键，并在真正删除后通知一次。
 */
export function registerWorkspacePreset(
  service: unknown,
  key: string,
  spec: WorkspacePresetSpec = WORKSPACE_PRESET_SPEC,
): () => void {
  if (typeof key !== 'string' || key.length === 0) {
    throw new TypeError('workspace-auto-review: permission preset key must be a non-empty string')
  }
  const candidateSpec: unknown = spec
  if (
    candidateSpec === null ||
    typeof candidateSpec !== 'object' ||
    Array.isArray(candidateSpec)
  ) {
    throw new TypeError('workspace-auto-review: permission preset spec must be an object')
  }

  const { presets, notify } = inspectService(service)
  if (Object.hasOwn(presets, key)) {
    throw new Error(`workspace-auto-review: permission preset "${key}" is already registered`)
  }

  Object.defineProperty(presets, key, {
    value: spec,
    writable: true,
    enumerable: true,
    configurable: true,
  })
  try {
    notify()
  } catch (error) {
    // 本次登记未完成：仅撤销仍指向本次 spec 的键，不误删并发替换的条目。
    try {
      if (Object.hasOwn(presets, key) && presets[key] === spec) {
        Reflect.deleteProperty(presets, key)
      }
    } catch {
      // 回滚失败不能掩盖原始通知错误。
    }
    throw error
  }

  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    if (!Object.hasOwn(presets, key) || presets[key] !== spec) return
    if (!Reflect.deleteProperty(presets, key)) return
    notify()
  }
}

/**
 * 实时查询会话当前预设；能力缺失或抛出时返回 undefined，调用方按“未选中本预设”
 * 转回原生人工审批，不缓存旧选择。
 */
export function currentPreset(service: unknown, session: unknown): string | undefined {
  if (!isObjectLike(service)) return undefined
  try {
    const current = service.current
    if (typeof current !== 'function') return undefined
    const value = current.call(service, session)
    return typeof value === 'string' ? value : undefined
  } catch {
    return undefined
  }
}

export type CurrentPresetLookup =
  | { readonly ok: true; readonly preset: string }
  | { readonly ok: false }

const PRESET_LOOKUP_UNAVAILABLE: CurrentPresetLookup = Object.freeze({ ok: false })

/**
 * 严格查询会话当前预设，区分“确认的预设名”与“无法查询”。
 * 权限服务/current 方法缺失、抛错或返回值不是字符串都返回 `{ ok: false }`；
 * 审批边界必须据此失败关闭，绝不能把查询失败当成已确认的非本预设而转回原生人工审批。
 * 与 `currentPreset` 不同，本函数不把异常折叠为 undefined。
 */
export function lookupCurrentPreset(service: unknown, session: unknown): CurrentPresetLookup {
  if (!isObjectLike(service)) return PRESET_LOOKUP_UNAVAILABLE
  try {
    const current = service.current
    if (typeof current !== 'function') return PRESET_LOOKUP_UNAVAILABLE
    const value = Reflect.apply(current as (...args: unknown[]) => unknown, service, [session])
    return typeof value === 'string' ? { ok: true, preset: value } : PRESET_LOOKUP_UNAVAILABLE
  } catch {
    return PRESET_LOOKUP_UNAVAILABLE
  }
}

/**
 * 启动时的能力探测：没有可调用的 current 就无法判断会话是否选中本预设，
 * 应在登记预设与监听器之前失败并回滚，避免安装一个永远无法接管审批的预设。
 */
export function supportsCurrentPresetLookup(service: unknown): boolean {
  if (!isObjectLike(service)) return false
  try {
    return typeof service.current === 'function'
  } catch {
    return false
  }
}
