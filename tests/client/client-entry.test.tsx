// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  createElement,
  useLayoutEffect,
  useState,
  type ComponentType,
  type ReactElement,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  HISTORY_PROJECTION_KEY,
  HISTORY_VIEW_ID,
  PACKAGE_NAME,
  PLUGIN_ROW_ID,
  PRESET_KEY,
} from '../../src/shared/identity.js'
import { DEFAULTS } from '../../src/shared/settings.js'

interface ModuleRegistration {
  id: string
  factory: (require: (specifier: string) => unknown) => unknown
}

interface LoadedPlugin {
  inject: string[]
  apply(ctx: unknown): unknown
}

interface CapturedSlot {
  options: Record<string, unknown>
  component: ComponentType<Record<string, unknown>>
  active: boolean
}

interface EffectRecord {
  label: string | undefined
  active: boolean
  dispose: () => void
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const clientEntry = path.join(repoRoot, 'dist', 'client', 'index.js')
const nodeRequire = createRequire(import.meta.url)

type WindowWithLoader = Window & {
  __ModuleLoader__?: { load(registration: ModuleRegistration): void }
}

function loadBuiltPlugin(): LoadedPlugin {
  const source = readFileSync(clientEntry, 'utf8')
  let registration: ModuleRegistration | undefined
  const target = window as unknown as WindowWithLoader
  const previous = target.__ModuleLoader__
  target.__ModuleLoader__ = {
    load(value: ModuleRegistration) {
      registration = value
    },
  }
  try {
    // 在 jsdom 窗口中执行经典浏览器脚本，factory 的 require 映射到测试环境的同一份 React。
    new Function('window', source)(window)
  } finally {
    if (previous === undefined) delete target.__ModuleLoader__
    else target.__ModuleLoader__ = previous
  }
  if (registration === undefined) throw new Error('client bundle did not register')
  expect(registration.id).toBe(PACKAGE_NAME)
  return registration.factory((specifier: string) => {
    if (!['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client'].includes(specifier)) {
      throw new Error(`unexpected loader require: ${specifier}`)
    }
    return nodeRequire(specifier) as unknown
  }) as LoadedPlugin
}

/** 模拟 DSH 的 useDocumentPortal 实现：把内容渲染到 body 下的专用宿主层。 */
function TestDocumentPortal({ children }: { readonly children?: ReactNode }): ReactElement {
  const [layer] = useState(() => {
    const element = document.createElement('div')
    element.setAttribute('data-document-portal', '')
    return element
  })
  useLayoutEffect(() => {
    document.body.appendChild(layer)
    return () => {
      layer.remove()
    }
  }, [layer])
  return createPortal(<>{children}</>, layer)
}

const useTestDocumentPortal = (): ComponentType<{ readonly children?: ReactNode }> =>
  TestDocumentPortal

interface RenderHarness {
  readonly ctx: Record<string, unknown>
  readonly registered: CapturedSlot[]
  readonly catalog: ReturnType<typeof vi.fn>
  readonly setPreset: ReturnType<typeof vi.fn>
  readonly remoteOn: ReturnType<typeof vi.fn>
  readonly catalogOff: ReturnType<typeof vi.fn>
  readonly generationSubscribe: ReturnType<typeof vi.fn>
  readonly generationOff: ReturnType<typeof vi.fn>
  readonly modelCatalog: ReturnType<typeof vi.fn>
  readonly configFormsGet: ReturnType<typeof vi.fn>
  readonly formSubscribe: ReturnType<typeof vi.fn>
  readonly formSubscribeOff: ReturnType<typeof vi.fn>
  readonly sessionsRetain: ReturnType<typeof vi.fn>
  readonly sessionsBinding: ReturnType<typeof vi.fn>
  readonly faceOf: ReturnType<typeof vi.fn>
  readonly faceSubscribe: ReturnType<typeof vi.fn>
  readonly faceSubscribeOff: ReturnType<typeof vi.fn>
  readonly sessionSubscribe: ReturnType<typeof vi.fn>
  readonly sessionOff: ReturnType<typeof vi.fn>
  readonly localeSubscribeOff: ReturnType<typeof vi.fn>
  readonly themeSubscribeOff: ReturnType<typeof vi.fn>
  readonly localeRegistrationOff: ReturnType<typeof vi.fn>
  readonly effects: EffectRecord[]
  slot(index: number): ComponentType<Record<string, unknown>>
  slotByName(name: string): CapturedSlot | undefined
}

function createRenderHarness(): RenderHarness {
  const registered: CapturedSlot[] = []
  const effects: EffectRecord[] = []
  const localeRegistrationOff = vi.fn()
  const catalogOff = vi.fn()
  const generationOff = vi.fn()
  const formSubscribeOff = vi.fn()
  const faceSubscribeOff = vi.fn()
  const sessionOff = vi.fn()
  const localeSubscribeOff = vi.fn()
  const themeSubscribeOff = vi.fn()

  const catalog = vi.fn(async () => ({
    ok: true,
    value: {
      options: [
        { value: PRESET_KEY, name: 'Workspace auto review', description: 'Read-only review' },
        { value: 'auto', name: 'Auto' },
      ],
      defaultOptions: [{ value: PRESET_KEY, name: 'Workspace auto review' }],
      defaultPreset: PRESET_KEY,
    },
  }))
  const setPreset = vi.fn(async () => ({ ok: true, value: { currentValue: PRESET_KEY } }))
  const remoteOn = vi.fn(() => catalogOff)
  const generationSubscribe = vi.fn(() => generationOff)
  const modelCatalog = vi.fn(async () => ({
    ok: true,
    value: {
      groups: [
        {
          id: 'deepseek',
          name: 'DeepSeek',
          models: [{ id: 'deepseek-chat', name: 'DeepSeek Chat', reasoning: null }],
        },
      ],
    },
  }))

  const formSubscribe = vi.fn(() => formSubscribeOff)
  const form = {
    getSnapshot: vi.fn(() => ({
      status: 'ready',
      value: { ...DEFAULTS },
      revision: 7,
      writable: true,
    })),
    subscribe: formSubscribe,
    mutate: vi.fn(async () => true),
  }
  const configFormsGet = vi.fn((rowId: string) => (rowId === PLUGIN_ROW_ID ? form : undefined))

  const faceSubscribe = vi.fn(() => faceSubscribeOff)
  const face = {
    getSnapshot: vi.fn(() => ({ available: true, limit: 256, records: [] })),
    subscribe: faceSubscribe,
  }
  const faceOf = vi.fn((key: string) => (key === HISTORY_PROJECTION_KEY ? face : undefined))
  const binding = { session: { projections: { faceOf } } }
  const sessionsRetain = vi.fn(() => undefined)
  const sessionsBinding = vi.fn((sessionId: string) =>
    sessionId === 'session-1' ? binding : undefined,
  )

  const sessionSubscribe = vi.fn(() => sessionOff)
  const currentObservable = {
    getSnapshot: () => ({ key: 'session-1' }),
    subscribe: sessionSubscribe,
  }

  const localeService = {
    register(_namespace: string) {
      if (_namespace.length === 0) throw new Error('namespace required')
      return localeRegistrationOff
    },
    getSnapshot: () => ({ active: 'en' }),
    getLocale: () => ({ active: 'en' }),
    subscribe: vi.fn(() => localeSubscribeOff),
  }
  const themeService = {
    getTheme: () => ({ active: { colorScheme: 'dark' } }),
    subscribe: vi.fn(() => themeSubscribeOff),
  }

  const slots = {
    inject(_name: string, callback: () => (() => void) | Iterable<() => void>): () => void {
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
      return () => {
        if (!active) return
        active = false
        inner?.()
      }
    },
    register(options: Record<string, unknown>, component: unknown): () => void {
      const captured: CapturedSlot = {
        options,
        component: component as ComponentType<Record<string, unknown>>,
        active: true,
      }
      registered.push(captured)
      return vi.fn(() => {
        captured.active = false
      })
    },
  }

  const services: Record<string, unknown> = {
    slots,
    locale: localeService,
    theme: themeService,
    remote: {
      permissionPresets: { catalog, set: setPreset },
      models: { catalog: modelCatalog },
      $on: remoteOn,
    },
    connection: { generation: { subscribe: generationSubscribe } },
    configForms: { get: configFormsGet },
    sessions: { retain: sessionsRetain, binding: sessionsBinding },
    uiConversation: {},
    uiSession: { adapter: { current: currentObservable } },
  }

  const ctx: Record<string, unknown> = {
    ...services,
    get(name: string): unknown {
      return services[name]
    },
    effect(register: () => void | (() => void), label?: string): () => void {
      const cleanup = register()
      const record: EffectRecord = {
        label,
        active: true,
        dispose: vi.fn(() => {
          if (!record.active) return
          record.active = false
          if (typeof cleanup === 'function') cleanup()
        }),
      }
      effects.push(record)
      return () => {
        record.dispose()
      }
    },
    on() {
      return vi.fn()
    },
  }

  return {
    ctx,
    registered,
    catalog,
    setPreset,
    remoteOn,
    catalogOff,
    generationSubscribe,
    generationOff,
    modelCatalog,
    configFormsGet,
    formSubscribe,
    formSubscribeOff,
    sessionsRetain,
    sessionsBinding,
    faceOf,
    faceSubscribe,
    faceSubscribeOff,
    sessionSubscribe,
    sessionOff,
    localeSubscribeOff,
    themeSubscribeOff,
    localeRegistrationOff,
    effects,
    slot(index: number): ComponentType<Record<string, unknown>> {
      const entry = registered[index]
      if (entry === undefined) throw new Error(`slot ${index} is not registered`)
      return entry.component
    },
    slotByName(name: string): CapturedSlot | undefined {
      return registered.find((entry) => entry.active && entry.options.name === name)
    },
  }
}

function clearDocumentPortals(): void {
  for (const node of document.querySelectorAll('[data-document-portal]')) node.remove()
}

beforeAll(() => {
  loadedPlugin = loadBuiltPlugin()
})

let loadedPlugin: LoadedPlugin

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  cleanup()
  clearDocumentPortals()
})

function permissionProjection(key: string): unknown {
  return key === 'permissions' ? { currentValue: PRESET_KEY } : undefined
}

describe('client entry slot rendering', () => {
  it('renders the permission slot, trailing approval history button and DSH portal-hosted menu', async () => {
    const harness = createRenderHarness()
    const dispose = loadedPlugin.apply(harness.ctx)
    if (typeof dispose !== 'function') throw new Error('apply must return a disposer')
    const PermissionSlot = harness.slot(0)

    const view = render(
      createElement(PermissionSlot, {
        sessionId: 'session-1',
        locked: false,
        useProjection: permissionProjection,
        useDocumentPortal: useTestDocumentPortal,
      }),
    )

    await waitFor(() => {
      expect(harness.catalog).toHaveBeenCalled()
      const trigger = document.querySelector<HTMLButtonElement>('.war-trigger')
      expect(trigger).not.toBeNull()
      expect(trigger).not.toBeDisabled()
    })
    await waitFor(() => {
      expect(document.querySelector('.war-history-trigger')).not.toBeNull()
    })

    // 审批历史按钮跟随 ConversationPort 的当前会话，并通过 HistoryProjectionPort 打开投影。
    expect(harness.sessionsRetain).toHaveBeenCalledWith('session-1', expect.any(Object))
    expect(harness.sessionsBinding).toHaveBeenCalledWith('session-1')
    expect(harness.faceOf).toHaveBeenCalledWith(HISTORY_PROJECTION_KEY)
    await waitFor(() => expect(harness.faceSubscribe).toHaveBeenCalled())

    const trigger = document.querySelector<HTMLButtonElement>('.war-trigger')
    if (trigger === null) throw new Error('permission trigger missing')
    fireEvent.click(trigger)

    await waitFor(() => {
      const menu = document.querySelector('.war-menu')
      expect(menu).not.toBeNull()
      const host = document.querySelector('[data-war-portal-host]')
      expect(host).not.toBeNull()
      expect(host?.closest('[data-document-portal]')).not.toBeNull()
      expect(host?.contains(menu)).toBe(true)
    })
    // 菜单没有原位渲染，也没有直接挂到 document.body。
    expect(document.querySelector('.war-permission > .war-menu')).toBeNull()
    expect(document.querySelector('[data-war-portal-host]')?.parentElement?.hasAttribute('data-document-portal')).toBe(true)

    view.unmount()
    expect(document.querySelector('[data-document-portal]')).toBeNull()
    expect(document.querySelector('[data-war-portal-host]')).toBeNull()
    // 组件卸载释放宿主目录订阅、locale/theme 订阅和历史投影订阅。
    expect(harness.catalogOff).toHaveBeenCalled()
    expect(harness.generationOff).toHaveBeenCalled()
    expect(harness.localeSubscribeOff).toHaveBeenCalledTimes(1)
    expect(harness.themeSubscribeOff).toHaveBeenCalledTimes(1)
    expect(harness.faceSubscribeOff.mock.calls.length).toBe(harness.faceSubscribe.mock.calls.length)
    expect(harness.faceSubscribeOff).toHaveBeenCalled()

    await dispose()
    await Promise.resolve()
    expect(harness.sessionOff.mock.calls.length).toBe(harness.sessionSubscribe.mock.calls.length)
    expect(harness.sessionOff).toHaveBeenCalled()
    expect(harness.localeRegistrationOff).toHaveBeenCalledTimes(1)
    expect(harness.catalogOff.mock.calls.length).toBeGreaterThanOrEqual(1)
    for (const effect of harness.effects) {
      expect(effect.active).toBe(false)
      expect(effect.dispose).toHaveBeenCalledTimes(1)
    }
  })

  it('falls back inline when the slot does not provide a DSH portal host', async () => {
    const harness = createRenderHarness()
    const dispose = loadedPlugin.apply(harness.ctx)
    if (typeof dispose !== 'function') throw new Error('apply must return a disposer')
    const PermissionSlot = harness.slot(0)

    const view = render(
      createElement(PermissionSlot, {
        sessionId: 'session-1',
        locked: false,
        useProjection: permissionProjection,
      }),
    )

    await waitFor(() => {
      const trigger = document.querySelector<HTMLButtonElement>('.war-trigger')
      expect(trigger).not.toBeNull()
      expect(trigger).not.toBeDisabled()
    })
    const trigger = document.querySelector<HTMLButtonElement>('.war-trigger')
    if (trigger === null) throw new Error('permission trigger missing')
    fireEvent.click(trigger)
    await waitFor(() => {
      expect(document.querySelector('.war-menu')).not.toBeNull()
    })
    expect(view.container.querySelector('.war-menu')).not.toBeNull()
    expect(document.querySelector('.war-menu')?.closest('[data-war-portal-host]')).toBeNull()
    expect(document.querySelector('.war-menu')?.closest('[data-document-portal]')).toBeNull()
    expect(document.querySelector('[data-war-portal-host]')).toBeNull()
    expect(document.querySelector('[data-document-portal]')).toBeNull()
    // 只有测试容器直接挂在 body 下，没有为弹层新建 body 子节点。
    const bodyChildren = [...document.body.children].filter(
      (element) => element.tagName !== 'STYLE' && element.tagName !== 'SCRIPT',
    )
    expect(bodyChildren).toEqual([view.container])

    view.unmount()
    await dispose()
  })

  it('renders the summary view alone and ignores the plugin row owner form for summary', async () => {
    const harness = createRenderHarness()
    const dispose = loadedPlugin.apply(harness.ctx)
    if (typeof dispose !== 'function') throw new Error('apply must return a disposer')
    const SettingsSlot = harness.slot(1)

    const view = render(
      createElement(SettingsSlot, {
        view: 'summary',
        form: { getSnapshot: () => 'ignored', mutate: () => 'ignored' },
        useDocumentPortal: useTestDocumentPortal,
      }),
    )

    expect(document.querySelector('.war-settings-summary')).not.toBeNull()
    expect(document.querySelector('.war-settings')).toBeNull()
    expect(harness.configFormsGet).not.toHaveBeenCalled()
    expect(harness.modelCatalog).not.toHaveBeenCalled()

    view.unmount()
    await dispose()
  })

  it('renders the full plugin configuration page through SettingsFormPort and ModelCatalogPort', async () => {
    const harness = createRenderHarness()
    const dispose = loadedPlugin.apply(harness.ctx)
    if (typeof dispose !== 'function') throw new Error('apply must return a disposer')
    const SettingsSlot = harness.slot(1)

    const view = render(
      createElement(SettingsSlot, {
        view: 'page',
        useDocumentPortal: useTestDocumentPortal,
      }),
    )

    await waitFor(() => {
      expect(document.querySelector('.war-settings')).not.toBeNull()
      expect(harness.configFormsGet).toHaveBeenCalledWith(PLUGIN_ROW_ID)
      expect(harness.modelCatalog).toHaveBeenCalled()
    })
    expect(document.querySelector('.war-settings-summary')).toBeNull()
    expect(document.querySelector('.war-settings-empty')).toBeNull()
    await waitFor(() => expect(harness.formSubscribe).toHaveBeenCalled())

    view.unmount()
    expect(harness.formSubscribeOff).toHaveBeenCalled()
    expect(harness.localeSubscribeOff).toHaveBeenCalledTimes(1)
    await dispose()
  })

  it('renders the workspace settings section as a full page with the same ports', async () => {
    const harness = createRenderHarness()
    const dispose = loadedPlugin.apply(harness.ctx)
    if (typeof dispose !== 'function') throw new Error('apply must return a disposer')
    const SettingsSection = harness.slot(2)

    const view = render(createElement(SettingsSection, { useDocumentPortal: useTestDocumentPortal }))

    await waitFor(() => {
      expect(document.querySelector('.war-settings')).not.toBeNull()
      expect(harness.configFormsGet).toHaveBeenCalledWith(PLUGIN_ROW_ID)
      expect(harness.modelCatalog).toHaveBeenCalled()
    })
    expect(document.querySelector('.war-settings-summary')).toBeNull()
    expect(document.querySelector('.war-settings-empty')).toBeNull()

    view.unmount()
    await dispose()
  })

  it('renders the session approval view through HistoryProjectionPort and ConversationPort', async () => {
    const harness = createRenderHarness()
    const dispose = loadedPlugin.apply(harness.ctx)
    if (typeof dispose !== 'function') throw new Error('apply must return a disposer')
    const PermissionSlot = harness.slot(0)
    const permissionView = render(
      createElement(PermissionSlot, {
        sessionId: 'session-1',
        locked: false,
        useProjection: permissionProjection,
        useDocumentPortal: useTestDocumentPortal,
      }),
    )
    await waitFor(() => {
      expect(harness.slotByName('conversation.view')).toBeDefined()
    })
    const ApprovalHistoryView = harness.slotByName('conversation.view')!.component
    permissionView.unmount()

    const view = render(
      createElement(ApprovalHistoryView, {
        sessionId: 'session-1',
        useDocumentPortal: useTestDocumentPortal,
      }),
    )

    await waitFor(() => {
      expect(document.querySelector('[data-war-history-view]')).not.toBeNull()
      expect(harness.sessionsRetain).toHaveBeenCalledWith('session-1', expect.any(Object))
      expect(harness.sessionsBinding).toHaveBeenCalledWith('session-1')
      expect(harness.faceOf).toHaveBeenCalledWith(HISTORY_PROJECTION_KEY)
      expect(harness.faceSubscribe).toHaveBeenCalled()
      expect(document.querySelector('.war-history-empty')).not.toBeNull()
    })
    expect(harness.sessionSubscribe).toHaveBeenCalled()

    view.unmount()
    expect(harness.faceSubscribeOff.mock.calls.length).toBe(harness.faceSubscribe.mock.calls.length)
    expect(harness.faceSubscribeOff).toHaveBeenCalled()
    expect(harness.localeSubscribeOff).toHaveBeenCalledTimes(2)
    expect(harness.themeSubscribeOff).toHaveBeenCalledTimes(2)
    await dispose()
    expect(harness.sessionOff.mock.calls.length).toBe(harness.sessionSubscribe.mock.calls.length)
    expect(harness.sessionOff).toHaveBeenCalled()
    expect(harness.localeRegistrationOff).toHaveBeenCalledTimes(1)
  })

  it('shows the history button and registers the approvals tab only while this preset is selected', async () => {
    const harness = createRenderHarness()
    const dispose = loadedPlugin.apply(harness.ctx)
    if (typeof dispose !== 'function') throw new Error('apply must return a disposer')
    const PermissionSlot = harness.slot(0)
    let projected: unknown = { currentValue: PRESET_KEY }
    const useProjection = (key: string): unknown =>
      key === 'permissions' ? projected : undefined
    const props = {
      sessionId: 'session-1',
      locked: false,
      useProjection,
      useDocumentPortal: useTestDocumentPortal,
    }
    const view = render(createElement(PermissionSlot, props))
    const show = async (currentValue: string | undefined): Promise<void> => {
      projected =
        currentValue === undefined ? { currentValue: null } : { currentValue }
      view.rerender(createElement(PermissionSlot, props))
      await waitFor(() => {
        const button = document.querySelector('.war-history-trigger')
        if (currentValue === PRESET_KEY) {
          expect(button).not.toBeNull()
          expect(harness.slotByName('conversation.view')?.options.id).toBe(HISTORY_VIEW_ID)
        } else {
          expect(button).toBeNull()
          expect(harness.slotByName('conversation.view')).toBeUndefined()
        }
      })
    }

    await show(PRESET_KEY)
    await show('workspace-write')
    await show(PRESET_KEY)
    await show('read-only')
    await show(undefined)

    view.unmount()
    await dispose()
  })
})
