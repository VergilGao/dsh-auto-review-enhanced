import { describe, expect, it, vi } from 'vitest'
import {
  CLIENT_LOCALE_DICTIONARIES,
  createClientLocale,
  type LocaleDiagnostic,
} from '../../src/client/adapters/dsh/locale'
import {
  createClientLifecycle,
  createClientRuntime,
  createUiPort,
} from '../../src/client/adapters/dsh/runtime'
import type { PermissionClientPort } from '../../src/client/ports'
import { LOCALE_NAMESPACE } from '../../src/shared/identity'

type EffectCall = {
  label: string | undefined
  cleanup: (() => void) | undefined
}

/** 模拟 Cordis Client ctx 的 effect/on 注册与卸载语义。 */
class FakeEffectContext {
  readonly effectCalls: EffectCall[] = []
  readonly listeners = new Map<string, Set<(...args: unknown[]) => unknown>>()

  effect(register: () => unknown, label?: string): () => void {
    const call: EffectCall = { label, cleanup: undefined }
    const returned = register()
    if (typeof returned === 'function') call.cleanup = returned as () => void
    this.effectCalls.push(call)
    let active = true
    return () => {
      if (!active) return
      active = false
      call.cleanup?.()
    }
  }

  on(event: string, listener: (...args: unknown[]) => unknown): () => void {
    let set = this.listeners.get(event)
    if (set === undefined) {
      set = new Set()
      this.listeners.set(event, set)
    }
    set.add(listener)
    let active = true
    return () => {
      if (!active) return
      active = false
      set.delete(listener)
    }
  }

  emit(event: string, ...args: unknown[]): void {
    const set = this.listeners.get(event)
    if (set === undefined) return
    for (const listener of [...set]) listener(...args)
  }

  unload(): void {
    for (const call of [...this.effectCalls].reverse()) {
      try {
        call.cleanup?.()
      } catch {
        // 宿主卸载时会隔离单个清理失败；夹具保持同样语义。
      }
    }
    this.effectCalls.length = 0
    this.listeners.clear()
  }
}

type RegistrationMode = 'multi' | 'single-only' | 'always-throw'

class FakeLocaleService {
  active = 'zh'
  revision = 0
  mode: RegistrationMode = 'multi'
  readonly registerCalls: Array<{ ns: string; second: unknown; third?: unknown }> = []
  readonly registerDisposals: string[] = []
  readonly snapshotListeners = new Set<() => void>()
  subscribeCalls = 0
  unsubscribeCalls = 0

  register(ns: string, second: unknown, third?: unknown): () => void {
    this.registerCalls.push(third === undefined ? { ns, second } : { ns, second, third })
    if (this.mode === 'always-throw') throw new Error('locale register failed')
    if (this.mode === 'single-only' && third === undefined) {
      throw new TypeError('multi-locale register is unsupported')
    }
    const dict = third === undefined ? second : third
    if (dict === null || typeof dict !== 'object') throw new TypeError('invalid dictionary')
    if (third !== undefined && typeof second !== 'string') {
      throw new TypeError('locale tag must be a string')
    }
    let active = true
    return () => {
      if (!active) return
      active = false
      this.registerDisposals.push(ns)
    }
  }

  getSnapshot(): {
    active: string
    locales: readonly { id: string; label: string }[]
    revision: number
  } {
    return {
      active: this.active,
      locales: [
        { id: 'zh', label: '中文' },
        { id: 'en', label: 'English' },
      ],
      revision: this.revision,
    }
  }

  subscribe(listener: () => void): () => void {
    this.subscribeCalls += 1
    this.snapshotListeners.add(listener)
    let active = true
    return () => {
      if (!active) return
      active = false
      this.unsubscribeCalls += 1
      this.snapshotListeners.delete(listener)
    }
  }

  setActive(active: string): void {
    this.active = active
    this.revision += 1
    for (const listener of [...this.snapshotListeners]) listener()
  }
}

function localeContext(service: FakeLocaleService): FakeEffectContext & { locale: FakeLocaleService } {
  return Object.assign(new FakeEffectContext(), { locale: service })
}

class FakeWindow {
  innerWidth = 1024
  innerHeight = 768
  readonly resizeListeners = new Set<() => void>()

  addEventListener(type: string, listener: () => void): void {
    if (type === 'resize') this.resizeListeners.add(listener)
  }

  removeEventListener(type: string, listener: () => void): void {
    if (type === 'resize') this.resizeListeners.delete(listener)
  }

  resize(width: number, height: number): void {
    this.innerWidth = width
    this.innerHeight = height
    for (const listener of [...this.resizeListeners]) listener()
  }
}

class FakeThemeService {
  scheme: 'light' | 'dark' = 'light'

  getTheme(): { active: { colorScheme: 'light' | 'dark' } } {
    return { active: { colorScheme: this.scheme } }
  }
}

describe('client lifecycle adapter', () => {
  it('registers effects through ctx.effect and releases them once in reverse order', async () => {
    const ctx = new FakeEffectContext()
    const events: string[] = []
    const lifecycle = createClientLifecycle(ctx)
    const releaseFirst = lifecycle.effect(() => {
      events.push('first:on')
      return () => {
        events.push('first:off')
      }
    }, 'first')
    lifecycle.effect(() => {
      events.push('second:on')
      return () => {
        events.push('second:off')
      }
    }, 'second')

    expect(events).toEqual(['first:on', 'second:on'])
    expect(ctx.effectCalls.map((call) => call.label)).toEqual(['first', 'second'])

    releaseFirst()
    releaseFirst()
    expect(events).toEqual(['first:on', 'second:on', 'first:off'])

    const disposeA = lifecycle.dispose()
    const disposeB = lifecycle.dispose()
    expect(disposeB).toBe(disposeA)
    await disposeA
    expect(events).toEqual(['first:on', 'second:on', 'first:off', 'second:off'])
    expect(lifecycle.disposed).toBe(true)
    await lifecycle.dispose()
    expect(events.filter((event) => event === 'second:off')).toHaveLength(1)
  })

  it('releases remaining effects newest-first and isolates cleanup failures', async () => {
    const lifecycle = createClientLifecycle({})
    const events: string[] = []
    lifecycle.effect(() => () => {
      events.push('first:off')
    }, 'first')
    lifecycle.effect(() => () => {
      events.push('second:off')
      throw new Error('cleanup failed')
    }, 'second')
    lifecycle.add(() => {
      events.push('added:off')
    })

    await expect(lifecycle.dispose()).resolves.toBeUndefined()
    expect(events).toEqual(['added:off', 'second:off', 'first:off'])
  })

  it('does not leak a registration when ctx.effect or the callback throws', async () => {
    const ctx = new FakeEffectContext()
    const lifecycle = createClientLifecycle(ctx)
    expect(() =>
      lifecycle.effect(() => {
        throw new Error('register failed')
      }, 'broken'),
    ).toThrow('register failed')
    expect(ctx.effectCalls).toHaveLength(0)

    const throwingCtx = {
      effect(register: () => unknown): never {
        register()
        throw new Error('host effect failed')
      },
    }
    const second = createClientLifecycle(throwingCtx)
    const events: string[] = []
    expect(() =>
      second.effect(() => {
        events.push('on')
        return () => {
          events.push('off')
        }
      }, 'host-broken'),
    ).toThrow('host effect failed')
    expect(events).toEqual(['on', 'off'])
    await second.dispose()
  })

  it('degrades safely when ctx is missing or lacks effect/on', async () => {
    const lifecycle = createClientLifecycle(undefined)
    const events: string[] = []
    lifecycle.effect(() => {
      events.push('on')
      return () => {
        events.push('off')
      }
    }, 'fallback')
    const offListener = lifecycle.listen('event', () => {
      events.push('listener')
    })
    expect(events).toEqual(['on'])
    offListener()
    await lifecycle.dispose()
    expect(events).toEqual(['on', 'off'])
    await lifecycle.dispose()
    expect(events).toEqual(['on', 'off'])
  })

  it('tracks ctx.on listeners, isolates callback failures, and cleans up on host unload', async () => {
    const ctx = new FakeEffectContext()
    const lifecycle = createClientLifecycle(ctx)
    const seen: string[] = []
    const other = vi.fn()
    ctx.on('catalog-changed', other)
    const off = lifecycle.listen('catalog-changed', () => {
      seen.push('own')
    })
    lifecycle.listen('catalog-changed', () => {
      throw new Error('listener failed')
    })
    lifecycle.listen('catalog-changed', () => {
      seen.push('after')
    })

    ctx.emit('catalog-changed')
    expect(seen).toEqual(['own', 'after'])
    expect(other).toHaveBeenCalledTimes(1)

    off()
    off()
    ctx.emit('catalog-changed')
    expect(seen).toEqual(['own', 'after', 'after'])
    expect(other).toHaveBeenCalledTimes(2)

    lifecycle.effect(() => () => {
      seen.push('effect-off')
    }, 'effect')
    ctx.unload()
    ctx.emit('catalog-changed')
    expect(seen).toEqual(['own', 'after', 'after', 'effect-off'])
    await lifecycle.dispose()
    expect(seen).toEqual(['own', 'after', 'after', 'effect-off'])
  })

  it('stops forwarding callbacks after the lifecycle is disposed', async () => {
    const ctx = new FakeEffectContext()
    const lifecycle = createClientLifecycle(ctx)
    const listener = vi.fn()
    lifecycle.listen('event', listener)
    await lifecycle.dispose()
    expect(ctx.listeners.get('event')?.size ?? 0).toBe(0)
    ctx.emit('event')
    expect(listener).not.toHaveBeenCalled()
    expect(typeof lifecycle.listen('event', listener)).toBe('function')
    expect(typeof lifecycle.effect(() => () => {})).toBe('function')
    expect(typeof lifecycle.add(() => {})).toBe('function')
  })
})

describe('client locale adapter', () => {
  it('registers dictionaries through ctx.locale, translates, interpolates, and falls back to en', () => {
    const service = new FakeLocaleService()
    const diagnostics: LocaleDiagnostic[] = []
    const locale = createClientLocale(localeContext(service), {
      onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    })
    const release = locale.registerDictionaries({
      zh: {
        greeting: '你好，{name}',
        items: '共 {count} 项',
        onlyZh: '仅中文',
      },
      en: {
        greeting: 'Hello, {name}',
        items: '{count} items',
        onlyZh: 'English only',
        fallbackOnly: 'Fallback value',
      },
    })

    expect(service.registerCalls).toHaveLength(1)
    expect(service.registerCalls[0]).toEqual({
      ns: LOCALE_NAMESPACE,
      second: {
        zh: { greeting: '你好，{name}', items: '共 {count} 项', onlyZh: '仅中文' },
        en: {
          greeting: 'Hello, {name}',
          items: '{count} items',
          onlyZh: 'English only',
          fallbackOnly: 'Fallback value',
        },
      },
    })
    expect(locale.getLanguage()).toBe('zh')
    expect(locale.t('greeting', { name: '小明' })).toBe('你好，小明')
    expect(locale.t('greeting', { name: 42 })).toBe('你好，42')
    expect(locale.t('greeting')).toBe('你好，{name}')
    expect(locale.t('items', { count: 3, ignored: true })).toBe('共 3 项')
    expect(locale.t('items', { count: 3, missing: undefined })).toBe('共 3 项')
    expect(locale.t('fallbackOnly')).toBe('Fallback value')
    expect(locale.t('onlyZh')).toBe('仅中文')
    expect(diagnostics).toEqual([])

    release()
    release()
    expect(service.registerDisposals).toEqual([LOCALE_NAMESPACE])
    expect(locale.t('greeting')).toBe('greeting')
    locale.dispose()
    locale.dispose()
  })

  it('tracks the DSH language service, notifies subscribers, and releases the underlying watch', () => {
    const service = new FakeLocaleService()
    const locale = createClientLocale(localeContext(service), { onDiagnostic: () => {} })
    locale.registerDictionaries({
      zh: { greeting: '你好，{name}', onlyZh: '仅中文' },
      en: { greeting: 'Hello, {name}', onlyZh: 'English only' },
    })
    const notified = vi.fn()
    const unsubscribe = locale.subscribe(notified)
    expect(service.subscribeCalls).toBe(1)

    service.setActive('en')
    expect(notified).toHaveBeenCalledTimes(1)
    expect(locale.getLanguage()).toBe('en')
    expect(locale.t('greeting', { name: 'Ada' })).toBe('Hello, Ada')
    expect(locale.t('onlyZh')).toBe('English only')

    service.setActive('zh')
    expect(notified).toHaveBeenCalledTimes(2)
    expect(locale.getLanguage()).toBe('zh')
    expect(locale.t('greeting', { name: 'Ada' })).toBe('你好，Ada')

    unsubscribe()
    unsubscribe()
    expect(service.unsubscribeCalls).toBe(1)
    service.setActive('en')
    expect(notified).toHaveBeenCalledTimes(2)
    locale.dispose()
    expect(service.unsubscribeCalls).toBe(1)
  })

  it('returns the key for missing translations and reports one visible diagnostic per key/language', () => {
    const service = new FakeLocaleService()
    const diagnostics: LocaleDiagnostic[] = []
    const locale = createClientLocale(localeContext(service), {
      onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    })
    const release = locale.registerDictionaries({
      zh: { known: '已知' },
      en: { known: 'Known' },
    })

    expect(locale.t('missing.key', { name: 'x' })).toBe('missing.key')
    locale.t('missing.key')
    const missing = diagnostics.filter((item) => item.kind === 'missing-key')
    expect(missing).toHaveLength(1)
    expect(missing[0]).toEqual({
      kind: 'missing-key',
      namespace: LOCALE_NAMESPACE,
      key: 'missing.key',
      language: 'zh',
    })

    service.setActive('en')
    expect(locale.t('missing.key')).toBe('missing.key')
    const allMissing = diagnostics.filter((item) => item.kind === 'missing-key')
    expect(allMissing).toHaveLength(2)
    expect(allMissing[1]?.language).toBe('en')

    // 字典更新后重新报告：缺失状态可能已被新字典修复。
    release()
    expect(locale.t('known')).toBe('known')
    expect(diagnostics.filter((item) => item.kind === 'missing-key')).toHaveLength(3)
    locale.dispose()
  })

  it('replaces an active registration cleanly and allows re-registration after release', () => {
    const service = new FakeLocaleService()
    const locale = createClientLocale(localeContext(service), { onDiagnostic: () => {} })
    const first = locale.registerDictionaries({ zh: { word: '一' }, en: { word: 'one' } })
    expect(locale.t('word')).toBe('一')
    const second = locale.registerDictionaries({ zh: { word: '二' }, en: { word: 'two' } })
    expect(service.registerDisposals).toHaveLength(1)
    expect(locale.t('word')).toBe('二')
    first()
    expect(locale.t('word')).toBe('二')
    second()
    expect(service.registerDisposals).toHaveLength(2)
    expect(locale.t('word')).toBe('word')

    const third = locale.registerDictionaries({ zh: { word: '三' }, en: { word: 'three' } })
    expect(locale.t('word')).toBe('三')
    third()
    locale.dispose()
  })

  it('works with local dictionaries when the DSH locale service is missing', () => {
    const diagnostics: LocaleDiagnostic[] = []
    const locale = createClientLocale(undefined, {
      onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    })
    const notified = vi.fn()
    const unsubscribe = locale.subscribe(notified)
    const release = locale.registerDictionaries({
      zh: { hello: '你好 {name}' },
      en: { hello: 'Hello {name}' },
    })
    expect(notified).toHaveBeenCalledTimes(1)
    expect(locale.getLanguage()).toBe('en')
    expect(locale.t('hello', { name: 'DSH' })).toBe('Hello DSH')
    expect(diagnostics.some((item) => item.kind === 'locale-service-missing')).toBe(true)
    release()
    expect(notified).toHaveBeenCalledTimes(2)
    unsubscribe()
    locale.dispose()
    locale.dispose()
  })

  it('falls back to per-locale registration and keeps local dictionaries usable when host registration fails', () => {
    const single = new FakeLocaleService()
    single.mode = 'single-only'
    const singleDiagnostics: LocaleDiagnostic[] = []
    const singleLocale = createClientLocale(localeContext(single), {
      onDiagnostic: (diagnostic) => singleDiagnostics.push(diagnostic),
    })
    const singleRelease = singleLocale.registerDictionaries({
      zh: { word: '中' },
      en: { word: 'EN' },
    })
    expect(single.registerCalls.filter((call) => typeof call.second === 'string')).toHaveLength(2)
    expect(singleLocale.t('word')).toBe('中')
    expect(singleDiagnostics.filter((item) => item.kind === 'register-failed')).toHaveLength(0)
    singleRelease()
    expect(single.registerDisposals).toHaveLength(2)

    const broken = new FakeLocaleService()
    broken.mode = 'always-throw'
    const brokenDiagnostics: LocaleDiagnostic[] = []
    const brokenLocale = createClientLocale(localeContext(broken), {
      onDiagnostic: (diagnostic) => brokenDiagnostics.push(diagnostic),
    })
    const brokenRelease = brokenLocale.registerDictionaries({
      zh: { word: '中' },
      en: { word: 'EN' },
    })
    expect(brokenDiagnostics.filter((item) => item.kind === 'register-failed')).toHaveLength(1)
    expect(brokenLocale.t('word')).toBe('中')
    expect(() => brokenRelease()).not.toThrow()
    brokenLocale.dispose()
    singleLocale.dispose()
  })

  it('reads language via getLocale and falls back when the locale service is malformed', () => {
    const viaGetLocale = createClientLocale(
      {
        locale: {
          getLocale: () => ({ active: 'zh' }),
          register: () => () => {},
        },
      },
      { onDiagnostic: () => {} },
    )
    expect(viaGetLocale.getLanguage()).toBe('zh')
    expect(viaGetLocale.t('nothing')).toBe('nothing')

    const malformed = createClientLocale(
      {
        locale: {
          getSnapshot: () => {
            throw new Error('malformed snapshot')
          },
        },
      },
      { onDiagnostic: () => {} },
    )
    expect(malformed.getLanguage()).toBe('en')
    expect(malformed.t('nothing')).toBe('nothing')
    malformed.dispose()
    viaGetLocale.dispose()
  })
})

describe('client UI adapter', () => {
  it('returns a safe empty snapshot when environment and services are missing', () => {
    const port = createUiPort(undefined)
    const snapshot = port.getSnapshot()
    expect(snapshot).toEqual({
      portalHost: null,
      theme: 'light',
      viewport: { width: 0, height: 0 },
    })
    expect(port.getSnapshot()).toBe(snapshot)
    const listener = vi.fn()
    const off = port.subscribe(listener)
    expect(typeof off).toBe('function')
    off()
    off()
    port.dispose()
    port.dispose()
    expect(listener).not.toHaveBeenCalled()
    expect(port.getSnapshot()).toEqual(snapshot)
  })

  it('resolves the injected portal host, theme, and viewport and subscribes to both sources', () => {
    const themeService = new FakeThemeService()
    const ctx = Object.assign(new FakeEffectContext(), { theme: themeService })
    const fakeWindow = new FakeWindow()
    const host = { nodeType: 1 } as unknown as Element
    const port = createUiPort(ctx, {
      window: fakeWindow,
      portalHost: host,
    })

    const initial = port.getSnapshot()
    expect(initial.portalHost).toBe(host)
    expect(initial.theme).toBe('light')
    expect(initial.viewport).toEqual({ width: 1024, height: 768 })
    expect(port.getSnapshot()).toBe(initial)

    const listener = vi.fn()
    const off = port.subscribe(listener)
    expect(fakeWindow.resizeListeners.size).toBe(1)
    expect(ctx.listeners.get('theme/change')?.size ?? 0).toBe(1)

    fakeWindow.resize(800, 600)
    expect(listener).toHaveBeenCalledTimes(1)
    expect(port.getSnapshot()).not.toBe(initial)
    expect(port.getSnapshot().viewport).toEqual({ width: 800, height: 600 })

    // 未改变状态的事件不触发无意义通知或替换快照引用。
    const stable = port.getSnapshot()
    fakeWindow.resize(800, 600)
    expect(listener).toHaveBeenCalledTimes(1)
    expect(port.getSnapshot()).toBe(stable)

    themeService.scheme = 'dark'
    ctx.emit('theme/change', { active: { colorScheme: 'dark' } })
    expect(listener).toHaveBeenCalledTimes(2)
    expect(port.getSnapshot().theme).toBe('dark')

    off()
    off()
    expect(fakeWindow.resizeListeners.size).toBe(0)
    expect(ctx.listeners.get('theme/change')?.size ?? 0).toBe(0)
    fakeWindow.resize(640, 480)
    expect(listener).toHaveBeenCalledTimes(2)
    expect(port.getSnapshot().viewport).toEqual({ width: 640, height: 480 })
  })

  it('defaults to no portal host and honors explicit/injected hosts and resolver failures', () => {
    const host = { nodeType: 1 } as unknown as Element
    const fakeWindow = new FakeWindow()
    const explicit = createUiPort(undefined, {
      window: fakeWindow,
      portalHost: host,
    })
    expect(explicit.getSnapshot().portalHost).toBe(host)

    const disabled = createUiPort(undefined, {
      window: fakeWindow,
      portalHost: null,
    })
    expect(disabled.getSnapshot().portalHost).toBeNull()

    const resolved = createUiPort(undefined, {
      window: fakeWindow,
      getPortalHost: () => host,
    })
    expect(resolved.getSnapshot().portalHost).toBe(host)

    const noTarget = createUiPort(undefined, { window: fakeWindow })
    expect(noTarget.getSnapshot().portalHost).toBeNull()

    const throwing = createUiPort(undefined, {
      window: fakeWindow,
      getPortalHost: () => {
        throw new Error('portal unavailable')
      },
    })
    expect(throwing.getSnapshot().portalHost).toBeNull()

    const invalid = createUiPort(undefined, {
      window: fakeWindow,
      getPortalHost: () => ({}) as Element,
    })
    expect(invalid.getSnapshot().portalHost).toBeNull()
  })

  it('supports injected theme subscriptions and cleans up on dispose', () => {
    const fakeWindow = new FakeWindow()
    let scheme: 'light' | 'dark' = 'dark'
    let themeListener: (() => void) | undefined
    let themeDisposed = 0
    const port = createUiPort(
      {},
      {
        window: fakeWindow,
        getTheme: () => ({ active: { colorScheme: scheme } }),
        subscribeTheme: (listener) => {
          themeListener = listener
          return () => {
            themeDisposed += 1
            themeListener = undefined
          }
        },
      },
    )
    expect(port.getSnapshot().theme).toBe('dark')
    const listener = vi.fn()
    port.subscribe(listener)
    scheme = 'light'
    themeListener?.()
    expect(listener).toHaveBeenCalledTimes(1)
    expect(port.getSnapshot().theme).toBe('light')

    port.dispose()
    expect(themeDisposed).toBe(1)
    expect(fakeWindow.resizeListeners.size).toBe(0)
    port.subscribe(listener)
    expect(fakeWindow.resizeListeners.size).toBe(0)
    expect(listener).toHaveBeenCalledTimes(1)
    port.dispose()
    expect(themeDisposed).toBe(1)
  })
})

describe('client runtime factory', () => {
  it('registers dictionaries through ctx.effect and releases them once on dispose', async () => {
    const service = new FakeLocaleService()
    const ctx = localeContext(service)
    const diagnostics: LocaleDiagnostic[] = []
    const runtime = createClientRuntime(ctx, {
      locale: { onDiagnostic: (diagnostic) => diagnostics.push(diagnostic) },
    })

    expect(runtime.lifecycle.disposed).toBe(false)
    expect(runtime.services.locale).toBe(runtime.locale)
    expect(runtime.services.ui).toBe(runtime.ui)
    expect(runtime.services.permissionClient).toBeUndefined()
    expect(service.registerCalls).toHaveLength(1)
    expect(service.registerCalls[0]?.ns).toBe(LOCALE_NAMESPACE)
    expect(service.registerCalls[0]?.second).toEqual(CLIENT_LOCALE_DICTIONARIES)
    expect(ctx.effectCalls.some((call) => call.label === 'workspace-auto-review: locale dictionaries')).toBe(
      true,
    )
    expect(service.registerDisposals).toEqual([])

    const first = runtime.dispose()
    const second = runtime.dispose()
    expect(second).toBe(first)
    await first
    expect(service.registerDisposals).toEqual([LOCALE_NAMESPACE])
    expect(runtime.lifecycle.disposed).toBe(true)
    await runtime.dispose()
    expect(service.registerDisposals).toHaveLength(1)
  })

  it('accepts adapter-provided ports and custom dictionaries', () => {
    const service = new FakeLocaleService()
    const ctx = localeContext(service)
    const permissionClient: PermissionClientPort = {
      list: async () => ({ options: [], defaultOptions: [], defaultPreset: '' }),
      setPreset: async () => {},
      subscribe: () => () => {},
    }
    const runtime = createClientRuntime(ctx, {
      services: { permissionClient },
      dictionaries: { zh: { ready: '就绪' }, en: { ready: 'Ready' } },
      locale: { onDiagnostic: () => {} },
    })
    expect(runtime.services.permissionClient).toBe(permissionClient)
    expect(runtime.services.locale?.t('ready')).toBe('就绪')
    expect(service.registerCalls[0]?.second).toEqual({
      zh: { ready: '就绪' },
      en: { ready: 'Ready' },
    })
    runtime.dispose()
  })

  it('allows disabling default dictionary registration and releases on host ctx unload', async () => {
    const service = new FakeLocaleService()
    const ctx = localeContext(service)
    const runtime = createClientRuntime(ctx, {
      dictionaries: null,
      locale: { onDiagnostic: () => {} },
    })
    expect(service.registerCalls).toHaveLength(0)
    const release = runtime.registerDictionaries({
      zh: { hello: '你好' },
      en: { hello: 'Hello' },
    })
    expect(service.registerCalls).toHaveLength(1)
    ctx.unload()
    expect(service.registerDisposals).toEqual([LOCALE_NAMESPACE])
    await runtime.dispose()
    expect(service.registerDisposals).toHaveLength(1)
    release()
    expect(service.registerDisposals).toHaveLength(1)
  })

  it('disposes runtime UI subscriptions with the runtime and tolerates a plain object ctx', async () => {
    const fakeWindow = new FakeWindow()
    const themeService = new FakeThemeService()
    const ctx = Object.assign(new FakeEffectContext(), { theme: themeService })
    const host = { nodeType: 1 } as unknown as Element
    const runtime = createClientRuntime(ctx, {
      dictionaries: null,
      locale: { onDiagnostic: () => {} },
      ui: { window: fakeWindow, portalHost: host },
    })
    const listener = vi.fn()
    const off = runtime.ui.subscribe(listener)
    expect(fakeWindow.resizeListeners.size).toBe(1)
    fakeWindow.resize(800, 600)
    expect(listener).toHaveBeenCalledTimes(1)
    expect(runtime.ui.getSnapshot().portalHost).toBe(host)
    await runtime.dispose()
    expect(fakeWindow.resizeListeners.size).toBe(0)
    expect(ctx.listeners.get('theme/change')?.size ?? 0).toBe(0)
    off()

    const plain = createClientRuntime({}, {
      locale: { onDiagnostic: () => {} },
      ui: { window: null },
    })
    expect(plain.services.locale?.getLanguage()).toBe('en')
    expect(plain.services.ui?.getSnapshot().portalHost).toBeNull()
    await plain.dispose()
  })
})
