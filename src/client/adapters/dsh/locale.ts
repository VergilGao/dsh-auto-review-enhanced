/**
 * DSH Client locale 适配器。
 * 字典只由组合入口在 ctx.effect 中调用 registerDictionaries 注册，并在卸载时
 * 通过返回的幂等释放函数撤销；本模块没有模块级注册副作用。
 * 翻译始终保留本地字典副本：宿主 locale 服务缺失或注册失败时仍能按当前语言
 * 与 en 回退显示 key，而不是崩溃；缺失 key 通过诊断回调可见。
 */

import { LOCALE_NAMESPACE } from '../../../shared/identity.js'
import enMessages from '../../../../locale/en.json'
import zhMessages from '../../../../locale/zh.json'
import type { LocaleParams, LocalePort } from '../../ports.js'

export type LocaleDictionary = Readonly<Record<string, string>>
export type LocaleDictionaries = Readonly<Record<string, LocaleDictionary>>

type RawLocaleFile = Readonly<Record<string, unknown>>

/** 根 locale/*.json 顶层的 meta 是 DSH 插件管理器元数据，不属于界面翻译字典。 */
function uiDictionary(raw: RawLocaleFile): LocaleDictionary {
  const entries: Array<[string, string]> = []
  for (const [key, value] of Object.entries(raw)) {
    if (key !== 'meta' && typeof value === 'string') entries.push([key, value])
  }
  return Object.freeze(Object.fromEntries(entries))
}

/** 界面最终字典：直接派生自随包导出的 locale JSON，保持单一事实来源。 */
export const CLIENT_LOCALE_DICTIONARIES: LocaleDictionaries = Object.freeze({
  zh: uiDictionary(zhMessages as RawLocaleFile),
  en: uiDictionary(enMessages as RawLocaleFile),
})

export type LocaleDiagnostic =
  | {
      readonly kind: 'missing-key'
      readonly namespace: string
      readonly key: string
      readonly language: string
    }
  | { readonly kind: 'locale-service-missing'; readonly namespace: string }
  | { readonly kind: 'register-failed'; readonly namespace: string; readonly message: string }

export interface ClientLocaleOptions {
  readonly namespace?: string | undefined
  readonly fallbackLanguage?: string | undefined
  /** 诊断接收器；默认 console.warn。测试与组合入口可注入收集器。 */
  readonly onDiagnostic?: ((diagnostic: LocaleDiagnostic) => void) | undefined
}

export interface ClientLocale extends LocalePort {
  readonly namespace: string
  /**
   * 向 DSH locale 服务注册整套字典并更新本地副本；返回幂等释放函数，
   * 只撤销本次注册。再次调用会先撤销上一次注册。
   */
  registerDictionaries(dictionaries: LocaleDictionaries): () => void
  /** 释放宿主监听与当前字典注册；幂等，之后 t 返回 key。 */
  dispose(): void
}

const noop = (): void => {}

function isObjectLike(value: unknown): value is Record<string, unknown> {
  return value !== null && (typeof value === 'object' || typeof value === 'function')
}

function normalizeTag(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) return error.message
  return 'locale registration failed'
}

function defaultDiagnostic(diagnostic: LocaleDiagnostic): void {
  if (typeof console === 'undefined' || typeof console.warn !== 'function') return
  if (diagnostic.kind === 'missing-key') {
    console.warn(
      `[${diagnostic.namespace}] missing locale key "${diagnostic.key}" for "${diagnostic.language}"`,
    )
  } else if (diagnostic.kind === 'locale-service-missing') {
    console.warn(`[${diagnostic.namespace}] DSH locale service is unavailable`)
  } else {
    console.warn(`[${diagnostic.namespace}] locale registration failed: ${diagnostic.message}`)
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

function once(disposer: () => void): () => void {
  let released = false
  return () => {
    if (released) return
    released = true
    try {
      disposer()
    } catch {
      // 宿主释放异常不能阻断本地清理。
    }
  }
}

function normalizeDictionaries(input: LocaleDictionaries): Map<string, Map<string, string>> {
  const normalized = new Map<string, Map<string, string>>()
  if (!isObjectLike(input)) return normalized
  for (const [rawLocale, dictionary] of Object.entries(input)) {
    const locale = normalizeTag(rawLocale)
    if (locale.length === 0 || !isObjectLike(dictionary)) continue
    const entries = new Map<string, string>()
    for (const [key, value] of Object.entries(dictionary)) {
      if (key.length > 0 && typeof value === 'string') entries.set(key, value)
    }
    normalized.set(locale, entries)
  }
  return normalized
}

function toPlainDictionaries(
  dictionaries: Map<string, Map<string, string>>,
): Record<string, Record<string, string>> {
  return Object.fromEntries(
    [...dictionaries].map(([locale, entries]) => [locale, Object.fromEntries(entries)]),
  )
}

function interpolate(template: string, params: LocaleParams | undefined): string {
  if (params === undefined || params === null || !isObjectLike(params)) return template
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    if (!Object.prototype.hasOwnProperty.call(params, name)) return match
    const value = params[name]
    if (value === undefined) return match
    try {
      return String(value)
    } catch {
      return match
    }
  })
}

/**
 * 创建与 DSH locale 服务协作的 LocalePort。
 * 语言读取优先 DSH 当前活动语言，缺失/畸形时回退 fallbackLanguage（默认 en）。
 */
export function createClientLocale(
  ctx: unknown,
  options: ClientLocaleOptions = {},
): ClientLocale {
  const namespace =
    typeof options.namespace === 'string' && options.namespace.length > 0
      ? options.namespace
      : LOCALE_NAMESPACE
  const fallbackLanguage = normalizeTag(options.fallbackLanguage) || 'en'
  const report = typeof options.onDiagnostic === 'function' ? options.onDiagnostic : defaultDiagnostic
  const listeners = new Set<() => void>()
  const reportedMissing = new Set<string>()
  let dictionaries = new Map<string, Map<string, string>>()
  let activeRegistration:
    | { active: boolean; disposeHost: (() => void) | undefined }
    | undefined
  let watchOff: (() => void) | undefined
  let watchAttached = false
  let disposed = false

  const emitDiagnostic = (diagnostic: LocaleDiagnostic): void => {
    try {
      report(diagnostic)
    } catch {
      // 诊断接收器异常不影响翻译。
    }
  }

  const getLocaleService = (): unknown => serviceOf(ctx, 'locale')

  const readLanguage = (): string => {
    if (disposed) return fallbackLanguage
    const service = getLocaleService()
    if (isObjectLike(service)) {
      for (const methodName of ['getSnapshot', 'getLocale'] as const) {
        try {
          const method = service[methodName]
          if (typeof method === 'function') {
            const snapshot = Reflect.apply(method, service, [])
            const active = isObjectLike(snapshot) ? snapshot.active : undefined
            if (typeof active === 'string' && active.trim().length > 0) return active.trim()
          }
        } catch {
          // 畸形快照继续尝试其他读取入口并最终回退。
        }
      }
      try {
        const active = service.active
        if (typeof active === 'string' && active.trim().length > 0) return active.trim()
      } catch {
        // 属性读取失败按缺失语言处理。
      }
    }
    return fallbackLanguage
  }

  const notify = (): void => {
    if (disposed) return
    for (const listener of [...listeners]) {
      try {
        listener()
      } catch {
        // 单个订阅者异常不得阻断其他界面刷新。
      }
    }
  }

  const languageChain = (active: string): string[] => {
    const chain: string[] = []
    const add = (tag: string): void => {
      const normalized = normalizeTag(tag)
      if (normalized.length === 0) return
      if (!chain.includes(normalized)) chain.push(normalized)
      const primary = normalized.split('-')[0]
      if (primary !== undefined && primary.length > 0 && !chain.includes(primary)) {
        chain.push(primary)
      }
    }
    add(active)
    add(fallbackLanguage)
    return chain
  }

  const lookup = (key: string): { found: boolean; value: string; language: string } => {
    const active = readLanguage()
    for (const language of languageChain(active)) {
      const value = dictionaries.get(language)?.get(key)
      if (value !== undefined) return { found: true, value, language: active }
    }
    return { found: false, value: key, language: active }
  }

  const registerWithHost = (
    plain: Record<string, Record<string, string>>,
  ): (() => void) | undefined => {
    const service = getLocaleService()
    if (!isObjectLike(service)) {
      emitDiagnostic({ kind: 'locale-service-missing', namespace })
      return undefined
    }
    let registerMethod: unknown
    try {
      registerMethod = service.register
    } catch {
      registerMethod = undefined
    }
    if (typeof registerMethod !== 'function') {
      emitDiagnostic({ kind: 'locale-service-missing', namespace })
      return undefined
    }
    const invoke = (args: unknown[]): (() => void) | undefined => {
      const result = Reflect.apply(registerMethod as (...values: unknown[]) => unknown, service, args)
      return typeof result === 'function' ? once(result as () => void) : undefined
    }
    try {
      // DSH 0.3 的整套字典形式：(namespace, { zh, en, ... })。函数本身返回释放器。
      return invoke([namespace, plain])
    } catch (multiError) {
      // 兼容仅接受单语言 (namespace, locale, dict) 的宿主；部分成功要回滚。
      const disposers: Array<() => void> = []
      try {
        const locales = Object.entries(plain)
        if (locales.length === 0) throw multiError
        for (const [locale, dictionary] of locales) {
          const off = invoke([namespace, locale, dictionary])
          if (off !== undefined) disposers.push(off)
        }
        return once(() => {
          for (const off of [...disposers].reverse()) off()
        })
      } catch (singleError) {
        for (const off of [...disposers].reverse()) off()
        emitDiagnostic({
          kind: 'register-failed',
          namespace,
          message: errorMessage(singleError ?? multiError),
        })
        return undefined
      }
    }
  }

  const releaseActive = (shouldNotify: boolean): void => {
    const current = activeRegistration
    if (current === undefined) return
    activeRegistration = undefined
    current.active = false
    dictionaries = new Map()
    reportedMissing.clear()
    const disposeHost = current.disposeHost
    current.disposeHost = undefined
    disposeHost?.()
    if (shouldNotify) notify()
  }

  const registerDictionaries = (input: LocaleDictionaries): (() => void) => {
    if (disposed) return noop
    if (activeRegistration !== undefined) releaseActive(false)
    const normalized = normalizeDictionaries(input)
    dictionaries = normalized
    reportedMissing.clear()
    const record = {
      active: true,
      disposeHost: registerWithHost(toPlainDictionaries(normalized)),
    }
    activeRegistration = record
    notify()
    let released = false
    return () => {
      if (released) return
      released = true
      if (record.active && activeRegistration === record) {
        releaseActive(true)
      } else {
        record.active = false
        record.disposeHost = undefined
      }
    }
  }

  const attachWatch = (): void => {
    if (watchAttached || disposed) return
    const service = getLocaleService()
    const notifyChange = (): void => {
      if (!disposed) notify()
    }
    if (isObjectLike(service)) {
      try {
        const subscribe = service.subscribe
        if (typeof subscribe === 'function') {
          const off = Reflect.apply(subscribe, service, [notifyChange])
          if (typeof off === 'function') {
            watchOff = once(off as () => void)
            watchAttached = true
            return
          }
        }
      } catch {
        // 宿主订阅失败时退回 ctx.on('locale/change')。
      }
    }
    if (!isObjectLike(ctx)) return
    try {
      const on = ctx.on
      if (typeof on !== 'function') return
      const off = Reflect.apply(on, ctx, ['locale/change', notifyChange])
      if (typeof off === 'function') {
        watchOff = once(off as () => void)
        watchAttached = true
      }
    } catch {
      // 无可用语言订阅时仍可由显式 register/subscribe 驱动本地通知。
    }
  }

  const detachWatch = (): void => {
    const off = watchOff
    watchOff = undefined
    watchAttached = false
    off?.()
  }

  const locale: ClientLocale = {
    namespace,
    t(key: string, params?: LocaleParams): string {
      if (typeof key !== 'string' || key.length === 0) return ''
      const resolved = lookup(key)
      if (resolved.found) return interpolate(resolved.value, params)
      if (!disposed) {
        const diagnosticKey = `${resolved.language.toLowerCase()}\u0000${key}`
        if (!reportedMissing.has(diagnosticKey)) {
          reportedMissing.add(diagnosticKey)
          emitDiagnostic({
            kind: 'missing-key',
            namespace,
            key,
            language: resolved.language,
          })
        }
      }
      return key
    },
    getLanguage(): string {
      return readLanguage()
    },
    subscribe(listener: () => void): () => void {
      if (disposed) return noop
      listeners.add(listener)
      attachWatch()
      let active = true
      return () => {
        if (!active) return
        active = false
        if (!listeners.delete(listener)) return
        if (listeners.size === 0) detachWatch()
      }
    },
    registerDictionaries,
    dispose(): void {
      if (disposed) return
      disposed = true
      releaseActive(false)
      dictionaries = new Map()
      reportedMissing.clear()
      detachWatch()
      listeners.clear()
    },
  }
  return locale
}
