/**
 * DSH Client 生命周期、界面宿主与运行时服务容器适配器。
 * 只在此处读取 ctx.effect/on/theme 等宿主形状；端口与组件不接触 DSH 对象。
 * 所有注册都返回幂等释放函数，缺失宿主能力时安全降级为本地空实现。
 */

import type { ClientServices } from '../../services.js'
import type { ThemeScheme, UiPort, UiState, UiViewport } from '../../ports.js'
import {
  CLIENT_LOCALE_DICTIONARIES,
  createClientLocale,
  type ClientLocale,
  type ClientLocaleOptions,
  type LocaleDictionaries,
} from './locale.js'

const noop = (): void => {}
const LOCALE_EFFECT_LABEL = 'workspace-auto-review: locale dictionaries'
const RUNTIME_EFFECT_LABEL = 'workspace-auto-review: client runtime'

function isObjectLike(value: unknown): value is Record<string, unknown> {
  return value !== null && (typeof value === 'object' || typeof value === 'function')
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  if (!isObjectLike(value)) return false
  try {
    return typeof value.then === 'function'
  } catch {
    return false
  }
}

function methodOf(
  target: unknown,
  name: string,
): ((...args: unknown[]) => unknown) | undefined {
  if (!isObjectLike(target)) return undefined
  try {
    const value = target[name]
    return typeof value === 'function' ? (value as (...args: unknown[]) => unknown) : undefined
  } catch {
    return undefined
  }
}

function serviceOf(ctx: unknown, name: string): unknown {
  if (!isObjectLike(ctx)) return undefined
  try {
    const getter = ctx.get
    if (typeof getter === 'function') {
      const value = Reflect.apply(getter, ctx, [name])
      if (value !== undefined && value !== null) return value
    }
  } catch {
    // ctx.get 失败时仍尝试直接属性；桥接对象可能只实现其中一种访问方式。
  }
  try {
    return ctx[name]
  } catch {
    return undefined
  }
}

function runCleanup(cleanup: unknown): void {
  if (typeof cleanup !== 'function') return
  try {
    const result = Reflect.apply(cleanup as (...args: unknown[]) => unknown, undefined, [])
    if (isThenable(result)) void Promise.resolve(result).catch(() => {})
  } catch {
    // 单个清理失败不能阻断其余资源释放。
  }
}

export interface ClientLifecycle {
  /** 经 ctx.effect 注册副作用；返回幂等释放。已释放的生命周期上为空操作。 */
  effect(register: () => void | (() => void), label?: string): () => void
  /** 经 ctx.on 注册事件监听并包装异常；返回幂等退订。 */
  listen(event: string, listener: (...args: unknown[]) => void): () => void
  /** 登记任意清理函数，按登记逆序在 dispose 时执行。 */
  add(disposer: () => void): () => void
  /** 逆序、幂等地释放全部副作用与监听；并发调用共享同一 Promise。 */
  dispose(): Promise<void>
  readonly disposed: boolean
}

/**
 * 从 DSH Client ctx 建立生命周期容器。
 * 若 ctx.effect 存在，所有 effect 都经它登记，使宿主卸载时也能自动清理；
 * 若宿主缺少 effect/on，则退回本地登记，dispose 仍会释放全部资源。
 */
export function createClientLifecycle(ctx: unknown): ClientLifecycle {
  const entries = new Set<{ release: () => void }>()
  let disposed = false
  let disposal: Promise<void> | undefined
  const ctxObject = isObjectLike(ctx) ? ctx : undefined
  const ctxEffect = methodOf(ctxObject, 'effect')
  const ctxOn = methodOf(ctxObject, 'on')

  const effect = (
    register: () => void | (() => void),
    label?: string,
  ): (() => void) => {
    if (disposed) return noop
    let cleanup: unknown
    let released = false
    let ctxDisposer: unknown
    let ctxDisposed = false
    const entry = { release: (): void => releaseFromLifecycle() }
    const entryValue = entry
    function releaseCore(): void {
      if (released) return
      released = true
      entries.delete(entryValue)
      const fn = cleanup
      cleanup = undefined
      runCleanup(fn)
    }
    function releaseFromLifecycle(): void {
      if (released) return
      if (typeof ctxDisposer === 'function' && !ctxDisposed) {
        ctxDisposed = true
        try {
          Reflect.apply(ctxDisposer as (...args: unknown[]) => unknown, undefined, [])
        } catch {
          // 即使宿主释放器抛错也继续本地清理。
        }
      }
      releaseCore()
    }
    const run = (): (() => void) => {
      if (released || disposed) return releaseCore
      try {
        const result = register()
        if (typeof result === 'function') cleanup = result
      } catch (error) {
        entries.delete(entryValue)
        released = true
        cleanup = undefined
        throw error
      }
      return releaseCore
    }
    entries.add(entryValue)
    if (ctxEffect !== undefined) {
      try {
        const maybe = Reflect.apply(ctxEffect, ctxObject, [run, label])
        if (typeof maybe === 'function') ctxDisposer = maybe
      } catch (error) {
        ctxDisposed = true
        releaseCore()
        entries.delete(entryValue)
        throw error
      }
    } else {
      try {
        run()
      } catch (error) {
        entries.delete(entryValue)
        throw error
      }
    }
    return releaseCore
  }

  const listen = (event: string, listener: (...args: unknown[]) => void): (() => void) => {
    if (disposed || ctxOn === undefined) return noop
    let released = false
    let hostOff: unknown
    const entry = { release: (): void => releaseListener() }
    const entryValue = entry
    function releaseListener(): void {
      if (released) return
      released = true
      entries.delete(entryValue)
      const off = hostOff
      hostOff = undefined
      if (typeof off === 'function') {
        try {
          Reflect.apply(off as (...args: unknown[]) => unknown, undefined, [])
        } catch {
          // 宿主退订异常不阻止本地状态清理。
        }
      }
    }
    const wrapped = (...args: unknown[]): void => {
      if (released || disposed) return
      try {
        const result = Reflect.apply(listener, undefined, args)
        if (isThenable(result)) void Promise.resolve(result).catch(() => {})
      } catch {
        // 事件回调异常由适配器隔离，不影响宿主事件分发与其他监听。
      }
    }
    try {
      const off = Reflect.apply(ctxOn, ctxObject, [event, wrapped])
      if (typeof off === 'function') hostOff = off
    } catch {
      return noop
    }
    entries.add(entryValue)
    return releaseListener
  }

  const add = (disposer: () => void): (() => void) => {
    if (disposed) return noop
    let released = false
    let cleanup: unknown = disposer
    const entry = { release: (): void => releaseAdder() }
    const entryValue = entry
    function releaseAdder(): void {
      if (released) return
      released = true
      entries.delete(entryValue)
      const fn = cleanup
      cleanup = undefined
      runCleanup(fn)
    }
    entries.add(entryValue)
    return releaseAdder
  }

  const dispose = (): Promise<void> => {
    if (disposal !== undefined) return disposal
    disposed = true
    const pending = [...entries].reverse()
    entries.clear()
    disposal = (async () => {
      for (const entry of pending) {
        try {
          entry.release()
        } catch {
          // 继续释放其余条目。
        }
      }
    })()
    return disposal
  }

  return {
    effect,
    listen,
    add,
    dispose,
    get disposed(): boolean {
      return disposed
    },
  }
}

/** 可由测试或组合入口注入的最小浏览器窗口形状。 */
export interface UiWindowLike {
  readonly innerWidth?: number | undefined
  readonly innerHeight?: number | undefined
  addEventListener?: ((type: string, listener: () => void) => void) | undefined
  removeEventListener?: ((type: string, listener: () => void) => void) | undefined
}

/** 可由测试或组合入口注入的最小 document 形状；只用于宿主捕获阶段的 keydown 订阅。 */
export interface UiDocumentLike {
  readonly addEventListener?:
    | ((type: string, listener: (event: KeyboardEvent) => void, capture?: boolean) => void)
    | undefined
  readonly removeEventListener?:
    | ((type: string, listener: (event: KeyboardEvent) => void, capture?: boolean) => void)
    | undefined
}

export interface CreateUiPortOptions {
  /** 显式传入 null 可禁用窗口访问（例如非浏览器运行）。 */
  readonly window?: UiWindowLike | null | undefined
  /** 显式传入 null 可禁用全局捕获阶段 keydown 订阅；默认使用浏览器 document。 */
  readonly document?: UiDocumentLike | null | undefined
  /**
   * 由组合入口注入的 DSH portal 宿主；未注入时为 null，绝不回退到 document.body。
   * 显式传 null 与未注入等价，界面必须原位安全退化。
   */
  readonly portalHost?: Element | null | undefined
  readonly getPortalHost?: (() => Element | null) | undefined
  /**
   * 组合入口注入的 DSH 宿主目标出现/消失时通知 UiPort 重新计算快照；
   * 返回幂等退订。缺失时只在已有刷新触发点（主题、resize、getSnapshot）读取。
   */
  readonly subscribePortalHost?: ((listener: () => void) => () => void) | undefined
  readonly getTheme?: (() => unknown) | undefined
  readonly subscribeTheme?: ((listener: () => void) => () => void) | undefined
}

/**
 * 组合入口持有的 DSH 文档宿主登记表。
 * 该表只记录由 DSH portal 渲染出的实际 DOM 宿主，不查询 document.body、
 * 不创建元素，也不拥有 React 根；宿主缺失时 current() 返回 null。
 */
export interface PortalHostRegistry {
  /** 当前最先挂载的 DSH 宿主目标；未挂载或已释放时为 null。 */
  current(): Element | null
  /** 登记一个 DSH portal 渲染出的宿主；返回幂等的注销函数。 */
  attach(host: Element): () => void
  /** 订阅宿主登记变化；返回幂等退订。 */
  subscribe(listener: () => void): () => void
  /** 释放全部登记与订阅；之后的 attach/subscribe 为无操作。 */
  dispose(): void
}

export function createPortalHostRegistry(): PortalHostRegistry {
  const hosts = new Set<Element>()
  const listeners = new Set<() => void>()
  let disposed = false

  const notify = (): void => {
    for (const listener of [...listeners]) {
      try {
        listener()
      } catch {
        // 单个 UiPort 订阅异常不得阻断其他宿主切换通知。
      }
    }
  }

  return {
    current(): Element | null {
      if (disposed) return null
      for (const host of hosts) return host
      return null
    },
    attach(host: Element): () => void {
      if (disposed) return noop
      hosts.add(host)
      notify()
      let active = true
      return () => {
        if (!active) return
        active = false
        if (hosts.delete(host)) notify()
      }
    },
    subscribe(listener: () => void): () => void {
      if (disposed || typeof listener !== 'function') return noop
      listeners.add(listener)
      let active = true
      return () => {
        if (!active) return
        active = false
        listeners.delete(listener)
      }
    },
    dispose(): void {
      if (disposed) return
      disposed = true
      hosts.clear()
      listeners.clear()
    },
  }
}

export interface ClientUiPort extends UiPort {
  dispose(): void
}

function asPortalHost(value: unknown): Element | null {
  if (!isObjectLike(value)) return null
  try {
    const nodeType = value.nodeType
    return typeof nodeType === 'number' && nodeType > 0 ? (value as unknown as Element) : null
  } catch {
    return null
  }
}

function resolveWindow(options: CreateUiPortOptions): UiWindowLike | undefined {
  if (Object.prototype.hasOwnProperty.call(options, 'window')) return options.window ?? undefined
  if (typeof window !== 'undefined') return window as unknown as UiWindowLike
  return undefined
}

function resolveDocument(options: CreateUiPortOptions): UiDocumentLike | undefined {
  if (Object.prototype.hasOwnProperty.call(options, 'document')) return options.document ?? undefined
  if (typeof document !== 'undefined') return document as unknown as UiDocumentLike
  return undefined
}

function readDimension(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0
}

function readThemeValue(raw: unknown): ThemeScheme | undefined {
  if (!isObjectLike(raw)) return undefined
  try {
    const active = raw.active
    if (isObjectLike(active)) {
      const scheme = active.colorScheme
      if (scheme === 'light' || scheme === 'dark') return scheme
    }
    if (raw.colorScheme === 'light' || raw.colorScheme === 'dark') return raw.colorScheme
    if (raw.theme === 'light' || raw.theme === 'dark') return raw.theme
    if (active === 'light' || active === 'dark') return active
  } catch {
    return undefined
  }
  return undefined
}

/**
 * 创建 DSH 界面宿主端口。portal 宿主只接受组合入口显式注入的 DSH 目标
 * （portalHost / getPortalHost）；未注入时返回 null，绝不回退 document.body，
 * 也绝不自行创建第二个 React 根。主题来自 DSH theme 服务（或注入），窗口
 * 尺寸来自注入窗口的 resize 事件；任一来源缺失时返回安全默认值。
 */
export function createUiPort(ctx: unknown, options: CreateUiPortOptions = {}): ClientUiPort {
  const ctxObject = isObjectLike(ctx) ? ctx : undefined
  const ctxOn = methodOf(ctxObject, 'on')
  const listeners = new Set<() => void>()
  let disposed = false
  let attached = false
  let themeOff: (() => void) | undefined
  let portalHostOff: (() => void) | undefined
  let resizeTarget: UiWindowLike | undefined
  let resizeListener: (() => void) | undefined
  let keyDownAttached = false
  let keyDownTarget: UiDocumentLike | undefined
  const keyListeners = new Set<(event: KeyboardEvent) => void>()

  // 全局捕获阶段 keydown：保证最上层弹层先于 React 根/Dialog 的冒泡处理消费 Escape。
  const handleKeyDown = (event: KeyboardEvent): void => {
    if (disposed) return
    for (const listener of [...keyListeners]) {
      try {
        listener(event)
      } catch {
        // 单个订阅者异常不阻断其他弹层与宿主界面。
      }
    }
  }

  const detachKeyDown = (): void => {
    const target = keyDownTarget
    keyDownTarget = undefined
    if (!keyDownAttached) return
    keyDownAttached = false
    if (target === undefined) return
    const remove = methodOf(target, 'removeEventListener')
    if (remove === undefined) return
    try {
      Reflect.apply(remove, target, ['keydown', handleKeyDown, true])
    } catch {
      // 宿主退订异常不阻断 UiPort 清理。
    }
  }

  const readCurrentTheme = (): ThemeScheme => {
    try {
      if (typeof options.getTheme === 'function') {
        const scheme = readThemeValue(options.getTheme())
        if (scheme !== undefined) return scheme
      }
    } catch {
      // 注入主题读取失败时继续尝试 DSH theme 服务。
    }
    const themeService = serviceOf(ctx, 'theme')
    if (isObjectLike(themeService)) {
      for (const methodName of ['getTheme', 'getSnapshot'] as const) {
        try {
          const method = themeService[methodName]
          if (typeof method === 'function') {
            const scheme = readThemeValue(Reflect.apply(method, themeService, []))
            if (scheme !== undefined) return scheme
          }
        } catch {
          // 畸形主题快照继续尝试其他入口。
        }
      }
      const direct = readThemeValue(themeService)
      if (direct !== undefined) return direct
    }
    return 'light'
  }

  const resolvePortalHost = (): Element | null => {
    if (Object.prototype.hasOwnProperty.call(options, 'portalHost')) {
      return asPortalHost(options.portalHost)
    }
    if (typeof options.getPortalHost === 'function') {
      try {
        return asPortalHost(options.getPortalHost())
      } catch {
        return null
      }
    }
    // 没有组合入口注入的 DSH 宿主目标时安全降级；禁止回退到 document.body。
    return null
  }

  const computeState = (): UiState => {
    const win = resolveWindow(options)
    const viewport: UiViewport = {
      width: readDimension(win?.innerWidth),
      height: readDimension(win?.innerHeight),
    }
    return {
      portalHost: resolvePortalHost(),
      theme: readCurrentTheme(),
      viewport,
    }
  }

  const sameState = (left: UiState, right: UiState): boolean =>
    left.portalHost === right.portalHost &&
    left.theme === right.theme &&
    left.viewport.width === right.viewport.width &&
    left.viewport.height === right.viewport.height

  let state = computeState()

  const notify = (): void => {
    for (const listener of [...listeners]) {
      try {
        listener()
      } catch {
        // 单个界面订阅异常不影响其他订阅者。
      }
    }
  }

  const refresh = (shouldNotify: boolean): void => {
    if (disposed) return
    const next = computeState()
    if (sameState(state, next)) return
    state = next
    if (shouldNotify) notify()
  }

  const getSnapshot = (): UiState => {
    if (disposed) return state
    const next = computeState()
    if (!sameState(state, next)) {
      state = next
      notify()
    }
    return state
  }

  const detachUnderlying = (): void => {
    const offTheme = themeOff
    themeOff = undefined
    if (offTheme !== undefined) {
      try {
        offTheme()
      } catch {
        // 主题退订异常不阻断窗口监听清理。
      }
    }
    const offPortalHost = portalHostOff
    portalHostOff = undefined
    if (offPortalHost !== undefined) {
      try {
        offPortalHost()
      } catch {
        // 宿主登记退订异常不阻断其余监听清理。
      }
    }
    const target = resizeTarget
    const listener = resizeListener
    resizeTarget = undefined
    resizeListener = undefined
    if (target !== undefined && listener !== undefined) {
      const remove = methodOf(target, 'removeEventListener')
      if (remove !== undefined) {
        try {
          Reflect.apply(remove, target, ['resize', listener])
        } catch {
          // 窗口监听清理失败时仍可安全 dispose。
        }
      }
    }
    attached = false
  }

  const attachUnderlying = (): void => {
    if (attached || disposed) return
    attached = true
    const onThemeChange = (): void => refresh(true)
    if (typeof options.subscribeTheme === 'function') {
      try {
        const off = options.subscribeTheme(onThemeChange)
        if (typeof off === 'function') themeOff = off
      } catch {
        // 主题订阅失败时无主题通知，但读取仍安全。
      }
    } else {
      const themeService = serviceOf(ctx, 'theme')
      const subscribe = methodOf(themeService, 'subscribe')
      if (subscribe !== undefined) {
        try {
          const off = Reflect.apply(subscribe, themeService, [onThemeChange])
          if (typeof off === 'function') themeOff = off as () => void
        } catch {
          // 退回 ctx.on('theme/change')。
        }
      }
      if (themeOff === undefined && ctxOn !== undefined) {
        try {
          const off = Reflect.apply(ctxOn, ctxObject, ['theme/change', onThemeChange])
          if (typeof off === 'function') themeOff = off as () => void
        } catch {
          // 没有主题订阅能力时仍可由读取与窗口事件驱动。
        }
      }
    }
    if (typeof options.subscribePortalHost === 'function') {
      try {
        const off = options.subscribePortalHost(onThemeChange)
        if (typeof off === 'function') portalHostOff = off
      } catch {
        // 宿主登记订阅失败时仍可按需读取 portal host。
      }
    }

    const win = resolveWindow(options)
    if (win !== undefined) {
      const add = methodOf(win, 'addEventListener')
      if (add !== undefined) {
        const listener = (): void => refresh(true)
        try {
          Reflect.apply(add, win, ['resize', listener])
          resizeTarget = win
          resizeListener = listener
        } catch {
          resizeTarget = undefined
          resizeListener = undefined
        }
      }
    }
    refresh(true)
  }

  return {
    getSnapshot,
    subscribe(listener: () => void): () => void {
      if (disposed) return noop
      listeners.add(listener)
      if (!attached) attachUnderlying()
      let active = true
      return () => {
        if (!active) return
        active = false
        if (!listeners.delete(listener)) return
        if (listeners.size === 0) detachUnderlying()
      }
    },
    subscribeKeyDown(listener: (event: KeyboardEvent) => void): () => void {
      if (disposed || typeof listener !== 'function') return noop
      keyListeners.add(listener)
      if (!keyDownAttached) {
        const target = resolveDocument(options)
        if (target !== undefined) {
          const add = methodOf(target, 'addEventListener')
          if (add !== undefined) {
            try {
              Reflect.apply(add, target, ['keydown', handleKeyDown, true])
              keyDownAttached = true
              keyDownTarget = target
            } catch {
              keyDownAttached = false
              keyDownTarget = undefined
            }
          }
        }
      }
      let active = true
      return () => {
        if (!active) return
        active = false
        if (!keyListeners.delete(listener)) return
        if (keyListeners.size === 0) detachKeyDown()
      }
    },
    dispose(): void {
      if (disposed) return
      disposed = true
      detachUnderlying()
      keyListeners.clear()
      detachKeyDown()
      listeners.clear()
    },
  }
}

export type ClientRuntimePorts = Omit<ClientServices, 'locale' | 'ui'>

export interface CreateClientRuntimeOptions {
  /** Task 12 适配器装配的端口集合；未提供的端口保持缺失。 */
  readonly services?: ClientRuntimePorts | undefined
  /**
   * 通过 ctx.effect 注册的字典；默认使用占位字典。
   * 传 null 可禁用自动注册，之后由组合入口显式调用 registerDictionaries。
   */
  readonly dictionaries?: LocaleDictionaries | null | undefined
  readonly locale?: ClientLocaleOptions | undefined
  readonly ui?: CreateUiPortOptions | undefined
}

export interface ClientRuntime {
  readonly lifecycle: ClientLifecycle
  readonly locale: ClientLocale
  readonly ui: ClientUiPort
  /** 已装配的端口集合：含 options.services 与 runtime 提供的 locale/ui。 */
  readonly services: ClientServices
  /** 在 ctx.effect 中注册字典；返回幂等释放函数。 */
  registerDictionaries(dictionaries?: LocaleDictionaries): () => void
  /** 释放 locale/ui 宿主订阅、字典注册与全部生命周期；幂等。 */
  dispose(): Promise<void>
}

/**
 * 从 DSH Client ctx 建立生命周期与端口容器。
 * 字典注册与运行时清理都经 ctx.effect 持有：宿主卸载 ctx 或调用 dispose 都会
 * 撤销字典、locale/theme/resize 监听；重复 dispose 共享同一 Promise。
 */
export function createClientRuntime(
  ctx: unknown,
  options: CreateClientRuntimeOptions = {},
): ClientRuntime {
  const lifecycle = createClientLifecycle(ctx)
  const locale = createClientLocale(ctx, options.locale)
  const ui = createUiPort(ctx, options.ui)
  let disposal: Promise<void> | undefined

  const registerDictionaries = (
    dictionaries: LocaleDictionaries = CLIENT_LOCALE_DICTIONARIES,
  ): (() => void) => {
    if (lifecycle.disposed) return noop
    return lifecycle.effect(
      () => locale.registerDictionaries(dictionaries),
      LOCALE_EFFECT_LABEL,
    )
  }

  const dispose = (): Promise<void> => {
    if (disposal !== undefined) return disposal
    disposal = (async () => {
      try {
        locale.dispose()
      } catch {
        // 继续释放 UI 与生命周期。
      }
      try {
        ui.dispose()
      } catch {
        // 继续释放生命周期。
      }
      await lifecycle.dispose()
    })()
    return disposal
  }

  const services: ClientServices = Object.freeze({
    ...(options.services ?? {}),
    locale,
    ui,
  })

  // 该清理条目同时接入宿主 ctx.effect，保证调用方只依赖 ctx 卸载时也能回收。
  lifecycle.effect(
    () => () => {
      void dispose()
    },
    RUNTIME_EFFECT_LABEL,
  )

  const dictionaries =
    options.dictionaries === undefined ? CLIENT_LOCALE_DICTIONARIES : options.dictionaries
  if (dictionaries !== null) registerDictionaries(dictionaries)

  return {
    lifecycle,
    locale,
    ui,
    services,
    registerDictionaries,
    dispose,
  }
}
