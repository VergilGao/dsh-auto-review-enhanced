/**
 * DSH Client 唯一组合入口。
 * 这里只做四件事：建立生命周期与 DSH adaptor、注入 React 端口上下文、
 * 在 ctx.effect 中注册 locale 字典与四个固定 slot、返回幂等卸载函数。
 * 模块不导出任何内部辅助函数；功能组件只通过端口与 ClientServices 工作。
 */

import {
  useCallback,
  useEffect,
  useRef,
  type ComponentType,
  type ReactElement,
  type ReactNode,
} from 'react'
import {
  CONFIG_KEY,
  HISTORY_VIEW_ID,
  LOCALE_NAMESPACE,
  PLUGIN_ROW_ID,
  PRESET_KEY,
} from '../shared/identity.js'
import { createConversationPort } from './adapters/dsh/conversation.js'
import { createHistoryProjectionPort } from './adapters/dsh/history-projection.js'
import { createRemoteAdapters } from './adapters/dsh/remote.js'
import {
  createClientRuntime,
  createPortalHostRegistry,
  type PortalHostRegistry,
} from './adapters/dsh/runtime.js'
import { createSettingsFormPort } from './adapters/dsh/settings-form.js'
import {
  ApprovalHistoryButton,
  HistoryView,
  PermissionControl,
  SettingsPage,
} from './features/index.js'
import type {
  ConversationPort,
  HistoryProjectionPort,
  LocalePort,
  ModelCatalogPort,
  PermissionClientPort,
  SettingsFormPort,
  UiPort,
} from './ports.js'
import { ClientServicesProvider, type ClientServices } from './services.js'

/** DSH Client 0.3 的必需服务；远程子服务必须逐一声明，避免拿到未注入的命名空间。 */
const CLIENT_INJECT = [
  'slots',
  'locale',
  'sessions',
  'remote',
  'remote.permissionPresets',
  'remote.models',
  'configForms',
  'uiConversation',
]

type DshDocumentPortal = ComponentType<{ readonly children?: ReactNode }>
/** DSH slot 标准 prop useDocumentPortal() 的返回值在运行时收窄，不信任畸形宿主对象。 */
type UseDocumentPortalHook = () => unknown

interface SlotPortalProps {
  readonly useDocumentPortal?: UseDocumentPortalHook | undefined
}

/**
 * 把 DSH 提供的 DocumentPortal 作为唯一弹层宿主来源：
 * 在其中渲染一个不占布局的 div，并由 PortalHostRegistry 交给 UiPort。
 * 未提供该标准 prop 时整个桥不渲染，界面按 UiPort.portalHost === null 原位退化。
 */
function SlotPortalHost(props: {
  readonly useDocumentPortal: UseDocumentPortalHook | undefined
  readonly registry: PortalHostRegistry
}): ReactElement | null {
  const { useDocumentPortal, registry } = props
  if (useDocumentPortal === undefined) return null
  return <DshPortalHost useDocumentPortal={useDocumentPortal} registry={registry} />
}

function DshPortalHost(props: {
  readonly useDocumentPortal: UseDocumentPortalHook
  readonly registry: PortalHostRegistry
}): ReactElement | null {
  const { useDocumentPortal, registry } = props
  // Hook 必须无条件调用；全部 Hook 之后再判断 DSH 返回值是否可渲染。
  const candidate = useDocumentPortal()
  const detachRef = useRef<(() => void) | null>(null)
  const setHost = useCallback(
    (node: HTMLDivElement | null): void => {
      const detach = detachRef.current
      detachRef.current = null
      detach?.()
      if (node !== null) detachRef.current = registry.attach(node)
    },
    [registry],
  )
  useEffect(
    () => () => {
      const detach = detachRef.current
      detachRef.current = null
      detach?.()
    },
    [],
  )
  if (
    typeof candidate !== 'function' &&
    (typeof candidate !== 'object' || candidate === null)
  ) {
    return null
  }
  const Portal = candidate as DshDocumentPortal
  return (
    <Portal>
      <div ref={setHost} data-war-portal-host="" style={{ display: 'contents' }} />
    </Portal>
  )
}

interface SlotWiring {
  /** 完整端口集合，含 runtime 提供的 locale 与 ui；供嵌套子组件从上下文读取。 */
  readonly services: ClientServices
  readonly permissionClient: PermissionClientPort
  readonly modelCatalog: ModelCatalogPort
  readonly settingsForm: SettingsFormPort
  readonly historyProjection: HistoryProjectionPort
  readonly conversation: ConversationPort
  readonly locale: LocalePort
  readonly ui: UiPort
  readonly portalHosts: PortalHostRegistry
  /** 当前会话的权限投影是否选择本插件预设；由权限 slot 同步到审批标签注册。 */
  readonly setHistoryTabPresence: (sessionId: string, visible: boolean) => void
}

type ProjectionHook = (key: string) => unknown

interface PermissionSlotProps extends SlotPortalProps {
  readonly sessionId?: unknown
  readonly locked?: unknown
  /** DSH session slot 标准 prop：读取当前会话的只读投影。 */
  readonly useProjection?: ProjectionHook | undefined
}

interface SettingsSlotProps extends SlotPortalProps {
  readonly view?: unknown
}

interface HistoryViewSlotProps extends SlotPortalProps {
  readonly sessionId?: unknown
}

interface PermissionViewProps {
  readonly sessionId: string
  readonly locked: boolean
  readonly currentValue: string | undefined
  readonly wiring: SlotWiring
  readonly useDocumentPortal: UseDocumentPortalHook | undefined
}

interface ProjectedPermissionProps extends Omit<PermissionViewProps, 'currentValue'> {
  readonly useProjection: ProjectionHook
}

/** 读取 DSH `permissions` 投影的当前值；Owner 只提供 locked，当前值来自会话投影。 */
function ProjectedPermissionSlot(props: ProjectedPermissionProps): ReactElement {
  const projected = props.useProjection('permissions')
  let currentValue: string | undefined
  if (projected !== null && typeof projected === 'object') {
    const raw = (projected as { readonly currentValue?: unknown }).currentValue
    if (typeof raw === 'string' && raw.length > 0) currentValue = raw
  }
  return (
    <PermissionSlotView
      sessionId={props.sessionId}
      locked={props.locked}
      currentValue={currentValue}
      wiring={props.wiring}
      useDocumentPortal={props.useDocumentPortal}
    />
  )
}

function PermissionSlotView(props: PermissionViewProps): ReactElement {
  const { wiring } = props
  const hideHistory = props.currentValue !== PRESET_KEY
  useEffect(() => {
    wiring.setHistoryTabPresence(props.sessionId, !hideHistory)
  }, [wiring, props.sessionId, hideHistory])
  useEffect(
    () => () => {
      wiring.setHistoryTabPresence(props.sessionId, false)
    },
    [wiring, props.sessionId],
  )
  return (
    <ClientServicesProvider services={wiring.services}>
      <PermissionControl
        sessionId={props.sessionId}
        currentValue={props.currentValue}
        locked={props.locked}
        permissionClient={wiring.permissionClient}
        locale={wiring.locale}
        ui={wiring.ui}
        trailing={(state) => (
          <>
            {hideHistory ? null : (
              <ApprovalHistoryButton
                disabled={state.disabled}
                locale={wiring.locale}
                historyProjection={wiring.historyProjection}
                conversation={wiring.conversation}
                ui={wiring.ui}
              />
            )}
          </>
        )}
      />
      <SlotPortalHost
        useDocumentPortal={props.useDocumentPortal}
        registry={wiring.portalHosts}
      />
    </ClientServicesProvider>
  )
}

interface SettingsViewProps {
  readonly view: string | undefined
  readonly wiring: SlotWiring
  readonly useDocumentPortal: UseDocumentPortalHook | undefined
}

function SettingsPageView(props: SettingsViewProps): ReactElement {
  const { wiring } = props
  return (
    <ClientServicesProvider services={wiring.services}>
      <SettingsPage
        view={props.view}
        settingsForm={wiring.settingsForm}
        modelCatalog={wiring.modelCatalog}
        locale={wiring.locale}
      />
      <SlotPortalHost
        useDocumentPortal={props.useDocumentPortal}
        registry={wiring.portalHosts}
      />
    </ClientServicesProvider>
  )
}

interface HistoryViewFrameProps {
  readonly sessionId: string
  readonly wiring: SlotWiring
  readonly useDocumentPortal: UseDocumentPortalHook | undefined
}

function HistoryViewFrame(props: HistoryViewFrameProps): ReactElement {
  const { wiring } = props
  return (
    <ClientServicesProvider services={wiring.services}>
      <HistoryView
        sessionId={props.sessionId}
        locale={wiring.locale}
        historyProjection={wiring.historyProjection}
        conversation={wiring.conversation}
        ui={wiring.ui}
      />
      <SlotPortalHost
        useDocumentPortal={props.useDocumentPortal}
        registry={wiring.portalHosts}
      />
    </ClientServicesProvider>
  )
}

interface SlotComponents {
  readonly PermissionSlot: (props: PermissionSlotProps) => ReactElement
  readonly SettingsSlot: (props: SettingsSlotProps) => ReactElement
  readonly SettingsSection: (props: SlotPortalProps) => ReactElement
  readonly ApprovalHistoryView: (props: HistoryViewSlotProps) => ReactElement
}

function createSlotComponents(wiring: SlotWiring): SlotComponents {
  // 组件在每次 apply 内创建一次，身份在本次注册生命周期内保持稳定。
  function PermissionSlot(props: PermissionSlotProps): ReactElement {
    const sessionId = typeof props.sessionId === 'string' ? props.sessionId : ''
    const locked = props.locked === true
    const useDocumentPortal =
      typeof props.useDocumentPortal === 'function' ? props.useDocumentPortal : undefined
    if (typeof props.useProjection === 'function') {
      return (
        <ProjectedPermissionSlot
          sessionId={sessionId}
          locked={locked}
          wiring={wiring}
          useDocumentPortal={useDocumentPortal}
          useProjection={props.useProjection}
        />
      )
    }
    return (
      <PermissionSlotView
        sessionId={sessionId}
        locked={locked}
        currentValue={undefined}
        wiring={wiring}
        useDocumentPortal={useDocumentPortal}
      />
    )
  }

  function SettingsSlot(props: SettingsSlotProps): ReactElement {
    const view = typeof props.view === 'string' ? props.view : undefined
    return (
      <SettingsPageView
        view={view}
        wiring={wiring}
        useDocumentPortal={
          typeof props.useDocumentPortal === 'function' ? props.useDocumentPortal : undefined
        }
      />
    )
  }

  function SettingsSection(props: SlotPortalProps): ReactElement {
    return (
      <SettingsPageView
        view={undefined}
        wiring={wiring}
        useDocumentPortal={
          typeof props.useDocumentPortal === 'function' ? props.useDocumentPortal : undefined
        }
      />
    )
  }

  function ApprovalHistoryView(props: HistoryViewSlotProps): ReactElement {
    return (
      <HistoryViewFrame
        sessionId={typeof props.sessionId === 'string' ? props.sessionId : ''}
        wiring={wiring}
        useDocumentPortal={
          typeof props.useDocumentPortal === 'function' ? props.useDocumentPortal : undefined
        }
      />
    )
  }

  return { PermissionSlot, SettingsSlot, SettingsSection, ApprovalHistoryView }
}

interface ClientSlotsService {
  inject(name: string, callback: () => (() => void) | Iterable<() => void>): () => void
  register(options: Record<string, unknown>, component: unknown): () => void
}

function readSlots(ctx: unknown): ClientSlotsService | undefined {
  if (ctx === null || (typeof ctx !== 'object' && typeof ctx !== 'function')) return undefined
  let slots: unknown
  try {
    const getter = (ctx as { readonly get?: unknown }).get
    if (typeof getter === 'function') slots = Reflect.apply(getter, ctx, ['slots'])
  } catch {
    // ctx.get 失败时仍尝试直接属性；桥接对象可能只实现其中一种访问方式。
  }
  if (slots === undefined || slots === null) {
    try {
      slots = (ctx as { readonly slots?: unknown }).slots
    } catch {
      return undefined
    }
  }
  if (slots === null || (typeof slots !== 'object' && typeof slots !== 'function')) {
    return undefined
  }
  let injectMethod: unknown
  let registerMethod: unknown
  try {
    injectMethod = (slots as { readonly inject?: unknown }).inject
    registerMethod = (slots as { readonly register?: unknown }).register
  } catch {
    return undefined
  }
  if (typeof injectMethod !== 'function' || typeof registerMethod !== 'function') return undefined
  const target = slots
  return {
    inject(name, callback) {
      return Reflect.apply(injectMethod, target, [name, callback]) as () => void
    },
    register(options, component) {
      return Reflect.apply(registerMethod, target, [options, component]) as () => void
    },
  }
}

function releaseAll(disposers: readonly (() => void)[]): void {
  for (const dispose of [...disposers].reverse()) {
    try {
      dispose()
    } catch {
      // 单个 slot 释放失败不得阻止其余注册与运行时清理。
    }
  }
}

function apply(ctx: unknown): () => void {
  const portalHosts = createPortalHostRegistry()
  const remote = createRemoteAdapters(ctx)
  const settingsForm = createSettingsFormPort(ctx)
  const historyProjection = createHistoryProjectionPort(ctx)
  const conversation = createConversationPort(ctx)
  let syncHistoryTabPresence: (sessionId: string, visible: boolean) => void = () => {}

  const runtime = createClientRuntime(ctx, {
    services: {
      permissionClient: remote.permissionClient,
      modelCatalog: remote.modelCatalog,
      settingsForm,
      historyProjection,
      conversation,
    },
    ui: {
      getPortalHost: () => portalHosts.current(),
      subscribePortalHost: (listener) => portalHosts.subscribe(listener),
    },
  })

  // 适配器释放都挂在宿主 ctx.effect 上；runtime.dispose 逆序触发，重复调用幂等。
  runtime.lifecycle.effect(
    () => () => {
      remote.permissionClient.dispose()
    },
    'workspace-auto-review: permission client',
  )
  runtime.lifecycle.effect(
    () => () => {
      settingsForm.dispose()
    },
    'workspace-auto-review: settings form',
  )
  runtime.lifecycle.effect(
    () => () => {
      conversation.dispose()
    },
    'workspace-auto-review: conversation navigation',
  )
  runtime.lifecycle.effect(
    () => () => {
      portalHosts.dispose()
    },
    'workspace-auto-review: document portal hosts',
  )

  const wiring: SlotWiring = {
    services: runtime.services,
    permissionClient: remote.permissionClient,
    modelCatalog: remote.modelCatalog,
    settingsForm,
    historyProjection,
    conversation,
    locale: runtime.locale,
    ui: runtime.ui,
    portalHosts,
    setHistoryTabPresence: (sessionId, visible) => {
      syncHistoryTabPresence(sessionId, visible)
    },
  }
  const slots = readSlots(ctx)
  if (slots !== undefined) {
    const components = createSlotComponents(wiring)
    try {
      runtime.lifecycle.effect(() => {
        const registered: Array<() => void> = []
        const mount = (
          slotName: string,
          options: Record<string, unknown>,
          component: unknown,
        ): (() => void) => {
          const injected = slots.inject(slotName, () => slots.register(options, component))
          let released = false
          const release = (): void => {
            if (released) return
            released = true
            try {
              injected()
            } catch {
              // 单个 slot 释放失败不阻断其余注册与订阅清理。
            }
          }
          registered.push(release)
          return release
        }
        try {
          mount(
            'conversation.input.permission',
            {
              name: 'conversation.input.permission',
              priority: -1,
              locale: LOCALE_NAMESPACE,
            },
            components.PermissionSlot,
          )
          mount(
            'plugins.row.config',
            {
              name: 'plugins.row.config',
              key: CONFIG_KEY,
              locale: LOCALE_NAMESPACE,
            },
            components.SettingsSlot,
          )
          mount(
            'settings.section',
            {
              name: 'settings.section',
              id: PLUGIN_ROW_ID,
              order: 80,
              label: () => runtime.locale.t('settings.title'),
              locale: LOCALE_NAMESPACE,
            },
            components.SettingsSection,
          )
        } catch (error) {
          releaseAll(registered)
          throw error
        }

        const selectedSessions = new Map<string, number>()
        let stopHistoryView: (() => void) | undefined
        const shouldShowHistoryView = (): boolean => {
          let current: string | null = null
          try {
            current = conversation.getCurrentSessionId()
          } catch {
            current = null
          }
          return current !== null && (selectedSessions.get(current) ?? 0) > 0
        }
        const reconcileHistoryView = (): void => {
          const show = shouldShowHistoryView()
          if (show && stopHistoryView === undefined) {
            try {
              stopHistoryView = mount(
                'conversation.view',
                {
                  name: 'conversation.view',
                  id: HISTORY_VIEW_ID,
                  order: 20,
                  label: () => runtime.locale.t('history.tabLabel'),
                  locale: LOCALE_NAMESPACE,
                },
                components.ApprovalHistoryView,
              )
            } catch {
              stopHistoryView = undefined
            }
          } else if (!show && stopHistoryView !== undefined) {
            const stop = stopHistoryView
            stopHistoryView = undefined
            stop()
          }
        }
        syncHistoryTabPresence = (sessionId, visible) => {
          if (typeof sessionId !== 'string' || sessionId.length === 0) return
          if (visible) {
            selectedSessions.set(sessionId, (selectedSessions.get(sessionId) ?? 0) + 1)
          } else {
            const remaining = (selectedSessions.get(sessionId) ?? 0) - 1
            if (remaining > 0) selectedSessions.set(sessionId, remaining)
            else selectedSessions.delete(sessionId)
          }
          reconcileHistoryView()
        }
        let stopConversation = (): void => {}
        try {
          stopConversation = conversation.subscribe(() => {
            reconcileHistoryView()
          })
        } catch {
          stopConversation = () => {}
        }
        reconcileHistoryView()
        return () => {
          syncHistoryTabPresence = () => {}
          try {
            stopConversation()
          } catch {
            // 会话退订失败仍继续释放 slot。
          }
          const stop = stopHistoryView
          stopHistoryView = undefined
          stop?.()
          releaseAll(registered)
        }
      }, 'workspace-auto-review: slot registrations')
    } catch (error) {
      void runtime.dispose()
      throw error
    }
  }

  let released = false
  return () => {
    if (released) return
    released = true
    void runtime.dispose()
  }
}

export default {
  inject: [...CLIENT_INJECT],
  apply,
}
