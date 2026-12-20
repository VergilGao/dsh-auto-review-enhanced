import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'
import {
  CONFIG_KEY,
  HISTORY_VIEW_ID,
  LOCALE_NAMESPACE,
  PACKAGE_NAME,
  PLUGIN_ROW_ID,
} from '../../src/shared/identity.js'

interface ModuleRegistration {
  id: string
  factory: (require: (specifier: string) => unknown) => unknown
}

interface LoadedPlugin {
  inject: string[]
  apply(ctx: unknown): unknown
}

type SlotCallback = () => (() => void) | Iterable<() => void>

interface FakeSlotInjection {
  readonly name: string
  readonly dispose: ReturnType<typeof vi.fn>
}

interface FakeCtx {
  readonly ctx: Record<string, unknown>
  readonly registered: Array<{ options: Record<string, unknown>; component: unknown }>
  readonly registerOffs: Array<ReturnType<typeof vi.fn>>
  readonly injections: FakeSlotInjection[]
  readonly localeRegistrations: Array<{
    namespace: string
    dictionaries: Record<string, Record<string, string>>
    dispose: ReturnType<typeof vi.fn>
  }>
  readonly effects: Array<{
    label: string | undefined
    dispose: ReturnType<typeof vi.fn>
    active: boolean
  }>
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const clientEntry = path.join(repoRoot, 'dist', 'client', 'index.js')
const nodeRequire = createRequire(import.meta.url)

const allowedRequires = [
  'react',
  'react/jsx-runtime',
  'react-dom',
  'react-dom/client',
]

function loadBuiltClient(): { loaded: LoadedPlugin; requested: string[] } {
  const source = readFileSync(clientEntry, 'utf8')
  let registration: ModuleRegistration | undefined
  runInNewContext(source, {
    window: {
      __ModuleLoader__: {
        load(value: ModuleRegistration) {
          registration = value
        },
      },
    },
  })
  if (registration === undefined) throw new Error('client bundle did not register')
  expect(registration.id).toBe(PACKAGE_NAME)
  const requested: string[] = []
  const loaded = registration.factory((specifier: string) => {
    requested.push(specifier)
    if (!allowedRequires.includes(specifier)) {
      throw new Error(`unexpected loader require: ${specifier}`)
    }
    return nodeRequire(specifier)
  }) as LoadedPlugin
  return { loaded, requested }
}

function createFakeCtx(): FakeCtx {
  const registered: FakeCtx['registered'] = []
  const registerOffs: FakeCtx['registerOffs'] = []
  const injections: FakeCtx['injections'] = []
  const localeRegistrations: FakeCtx['localeRegistrations'] = []
  const effects: FakeCtx['effects'] = []

  const slots = {
    inject(name: string, callback: SlotCallback): () => void {
      let inner: (() => void) | undefined
      let active = true
      const result = callback()
      if (typeof result === 'function') inner = result
      else {
        const cleanups = [...result]
        inner = () => {
          for (const cleanup of cleanups.reverse()) cleanup()
        }
      }
      const dispose = vi.fn(() => {
        if (!active) return
        active = false
        inner?.()
      })
      injections.push({ name, dispose })
      return dispose
    },
    register(options: Record<string, unknown>, component: unknown): () => void {
      registered.push({ options, component })
      const dispose = vi.fn()
      registerOffs.push(dispose)
      return dispose
    },
  }

  const locale = {
    register(namespace: string, dictionaries: Record<string, Record<string, string>>) {
      const dispose = vi.fn()
      localeRegistrations.push({ namespace, dictionaries, dispose })
      return dispose
    },
    getSnapshot() {
      return { active: 'en' }
    },
    getLocale() {
      return { active: 'en' }
    },
    subscribe() {
      return vi.fn()
    },
  }

  const services: Record<string, unknown> = {
    slots,
    locale,
    remote: {},
    configForms: {},
    sessions: {},
    uiConversation: {},
    theme: {},
  }

  const ctx: Record<string, unknown> = {
    slots,
    locale,
    get(name: string): unknown {
      return services[name]
    },
    effect(register: () => void | (() => void), label?: string): () => void {
      const cleanup = register()
      const record = {
        label,
        active: true,
        dispose: vi.fn(() => {
          if (!record.active) return
          record.active = false
          if (typeof cleanup === 'function') cleanup()
        }),
      }
      effects.push(record)
      return record.dispose
    },
    on() {
      return vi.fn()
    },
  }

  return {
    ctx,
    registered,
    registerOffs,
    injections,
    localeRegistrations,
    effects,
  }
}

describe('built client bundle registration', () => {
  it('registers the package id and requires only React runtime modules', () => {
    const { loaded, requested } = loadBuiltClient()
    expect(requested.length).toBeGreaterThan(0)
    expect(requested.every((specifier) => allowedRequires.includes(specifier))).toBe(true)
    expect(loaded).toBeTypeOf('object')
    expect(loaded).not.toBeNull()
    // 模块只交出插件对象，不暴露任何内部辅助函数或测试钩子。
    expect(Object.keys(loaded).sort()).toEqual(['apply', 'inject'])
    expect(typeof loaded.apply).toBe('function')
  })

  it('declares the exact client service dependencies', () => {
    const { loaded } = loadBuiltClient()
    expect(loaded.inject).toEqual([
      'slots',
      'locale',
      'sessions',
      'remote',
      'remote.permissionPresets',
      'remote.models',
      'configForms',
      'uiConversation',
    ])
  })
})

describe('client composition entry', () => {
  it('registers the four fixed slots with the shared locale namespace', () => {
    const { loaded } = loadBuiltClient()
    const fake = createFakeCtx()
    const dispose = loaded.apply(fake.ctx)
    expect(typeof dispose).toBe('function')

    expect(fake.injections.map((item) => item.name)).toEqual([
      'conversation.input.permission',
      'plugins.row.config',
      'settings.section',
      'conversation.view',
    ])
    expect(fake.registered).toHaveLength(4)
    expect(fake.registered[0]?.options).toEqual({
      name: 'conversation.input.permission',
      priority: -1,
      locale: LOCALE_NAMESPACE,
    })
    expect(fake.registered[1]?.options).toEqual({
      name: 'plugins.row.config',
      key: CONFIG_KEY,
      locale: LOCALE_NAMESPACE,
    })
    expect(fake.registered[2]?.options).toMatchObject({
      name: 'settings.section',
      id: PLUGIN_ROW_ID,
      order: 80,
      locale: LOCALE_NAMESPACE,
    })
    expect(fake.registered[2]?.options.label).toBeTypeOf('function')
    expect(fake.registered[3]?.options).toMatchObject({
      name: 'conversation.view',
      id: HISTORY_VIEW_ID,
      order: 20,
      locale: LOCALE_NAMESPACE,
    })
    expect(fake.registered[3]?.options.label).toBeTypeOf('function')
    for (const entry of fake.registered) {
      expect(entry.component).toBeTypeOf('function')
    }
    expect(fake.localeRegistrations).toHaveLength(1)
    expect(fake.localeRegistrations[0]?.namespace).toBe(LOCALE_NAMESPACE)
    expect(fake.localeRegistrations[0]?.dictionaries.zh).toBeTypeOf('object')
    expect(fake.localeRegistrations[0]?.dictionaries.en).toBeTypeOf('object')
  })

  it('disposes every registration, effect and dictionary idempotently and supports re-apply', async () => {
    const { loaded } = loadBuiltClient()
    const fake = createFakeCtx()
    const firstDispose = loaded.apply(fake.ctx)
    if (typeof firstDispose !== 'function') throw new Error('apply must return a disposer')
    expect(fake.registered).toHaveLength(4)

    firstDispose()
    firstDispose()
    await Promise.resolve()

    for (const off of fake.registerOffs) expect(off).toHaveBeenCalledTimes(1)
    for (const injection of fake.injections) expect(injection.dispose).toHaveBeenCalledTimes(1)
    expect(fake.localeRegistrations[0]?.dispose).toHaveBeenCalledTimes(1)
    for (const effect of fake.effects) {
      expect(effect.dispose).toHaveBeenCalledTimes(1)
      expect(effect.active).toBe(false)
    }
    expect(fake.effects.length).toBeGreaterThan(0)

    const secondDispose = loaded.apply(fake.ctx)
    if (typeof secondDispose !== 'function') throw new Error('apply must return a disposer')
    expect(fake.registered).toHaveLength(8)
    expect(fake.localeRegistrations).toHaveLength(2)
    secondDispose()
    secondDispose()
    await Promise.resolve()
    for (const off of fake.registerOffs) expect(off).toHaveBeenCalledTimes(1)
    for (const effect of fake.effects) expect(effect.active).toBe(false)
  })
})
