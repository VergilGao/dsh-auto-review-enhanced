import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactElement,
  type ReactNode,
} from 'react'
import {
  permissionPresentation,
  selectionAction,
  type PermissionIcon,
} from '../../domain/permissions.js'
import type {
  LocalePort,
  PermissionCatalog,
  PermissionClientPort,
  PermissionOption,
  UiPort,
  UiState,
} from '../../ports.js'
import { useClientServices } from '../../services.js'
import { Portal } from '../../ui/portal.js'
import { StyleSheet } from '../../ui/style-sheet.js'
import { useAsyncAction } from '../../ui/use-async-action.js'
import { errorMessage, translate } from '../../ui/translate.js'
import { PresetDialog, type PresetDialogKind } from './preset-dialog.js'

const EMPTY_OPTIONS: readonly PermissionOption[] = []
const EMPTY_UI_STATE: UiState = {
  portalHost: null,
  theme: 'light',
  viewport: { width: 0, height: 0 },
}

// 盾牌几何取自 DSH UI primitives（MIT，DSH 0.3.0-rc.4），避免额外运行时依赖。
const GLYPH_PATHS: Readonly<Record<PermissionIcon, readonly string[]>> = {
  shield: [
    'M6.59624 2.14853C7.50155 1.80917 8.49914 1.80919 9.40444 2.14859L14 4V7.11961C14 11.6089 10.5565 13.5975 8.00035 14.5779C5.44423 13.5975 2 11.6089 2 7.11961V4L6.59624 2.14853Z',
    'M5.75 10.15L8 4.95L10.25 10.15M6.5 8.5H9.5',
  ],
  'read-only': [
    'M6.59624 2.14853C7.50155 1.80917 8.49914 1.80919 9.40444 2.14859L14 4V7.11961C14 11.6089 10.5565 13.5975 8.00035 14.5779C5.44423 13.5975 2 11.6089 2 7.11961V4L6.59624 2.14853Z',
    'M5.08545 8.13775L7.18455 10.2368C7.26636 10.3187 7.4003 10.3142 7.47649 10.2271L11.5148 5.61194',
  ],
  'workspace-write': [
    'M14 6.68994V4L9.40444 2.14859C8.49914 1.80919 7.50155 1.80917 6.59624 2.14853L2 4V7.11961C2 11.6089 5.44423 13.5975 8.00035 14.5779C8.404 14.4231 8.8303 14.2432 9.264 14.035',
    'M5.5 6.5H10.5M5.5 10H8.5',
    'M10.37865 13.47795L14.23015 8.23882M12.5 13H15.5',
  ],
  'full-access': [
    'M6.59624 2.14853C7.50155 1.80917 8.49914 1.80919 9.40444 2.14859L14 4V7.11961C14 11.6089 10.5565 13.5975 8.00035 14.5779C5.44423 13.5975 2 11.6089 2 7.11961V4L6.59624 2.14853Z',
    'M8 4.5V10',
    'M8 11V12',
  ],
}

function PermissionGlyph({
  kind,
  size,
  strokeWidth,
}: {
  readonly kind: PermissionIcon
  readonly size: number
  readonly strokeWidth: number
}): ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      aria-hidden="true"
      focusable="false"
    >
      {GLYPH_PATHS[kind].map((d) => (
        <path
          key={d}
          d={d}
          strokeLinecap="round"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
      ))}
    </svg>
  )
}

function Chevron(): ReactElement {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 12 12"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M2.5 4.25L6 7.75L9.5 4.25" />
    </svg>
  )
}

type CatalogStatus = 'loading' | 'ready' | 'error'

type CatalogFailure =
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'thrown'; readonly message: string }

interface OptionView {
  readonly label: string
  readonly description: string | null
  readonly icon: PermissionIcon | null
  readonly badge: string | null
}

export interface PermissionControlTrailingState {
  readonly busy: boolean
  readonly confirming: boolean
  /** 锁定、提交中或确认框打开时为 true；审批历史入口应据此禁用。 */
  readonly disabled: boolean
}

export interface PermissionControlProps {
  readonly sessionId: string
  /** 当前活动会话的权限预设值；尚未解析时传 null/undefined。 */
  readonly currentValue?: string | null | undefined
  /** 权限目录与切换端口；缺省读取 ClientServices.permissionClient。 */
  readonly permissionClient?: PermissionClientPort | undefined
  /** 切换回调；缺省调用 permissionClient.setPreset(sessionId, preset)。 */
  readonly onSwitchPreset?: ((preset: string) => Promise<void> | void) | undefined
  /** 缺省读取 ClientServices.locale。 */
  readonly locale?: LocalePort | undefined
  /** 缺省读取 ClientServices.ui 的 portalHost。 */
  readonly ui?: UiPort | undefined
  /** 显式传入时覆盖 UiPort.portalHost；null 强制原位退化。 */
  readonly portalTarget?: Element | null | undefined
  readonly locked?: boolean | undefined
  /**
   * 权限按钮右侧插槽（Task 16 在此注入审批历史按钮）。
   * 函数形式会收到当前忙碌/确认状态，便于同步禁用历史入口。
   */
  readonly trailing?:
    | ReactNode
    | ((state: PermissionControlTrailingState) => ReactNode)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function sanitizeOptions(raw: unknown): PermissionOption[] | null {
  if (!Array.isArray(raw)) return null
  const result: PermissionOption[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (!isRecord(item)) continue
    const value = item.value
    if (typeof value !== 'string' || value.length === 0 || seen.has(value)) continue
    seen.add(value)
    const rawName = item.name
    const name = typeof rawName === 'string' && rawName.length > 0 ? rawName : value
    const rawDescription = item.description
    const description =
      typeof rawDescription === 'string' && rawDescription.length > 0 ? rawDescription : null
    result.push({ value, name, description })
  }
  return result
}

function sanitizeCatalog(raw: unknown): PermissionCatalog | null {
  if (!isRecord(raw)) return null
  const options = sanitizeOptions(raw.options)
  if (options === null) return null
  const defaultOptions = Array.isArray(raw.defaultOptions)
    ? sanitizeOptions(raw.defaultOptions) ?? []
    : []
  const rawDefault = raw.defaultPreset
  const defaultPreset = typeof rawDefault === 'string' ? rawDefault : ''
  return { options, defaultOptions, defaultPreset }
}

function describeOption(
  option: PermissionOption,
  locale: LocalePort | undefined,
): OptionView {
  const presentation = permissionPresentation(option)
  const label =
    presentation.labelKey !== null
      ? translate(locale, presentation.labelKey)
      : option.name.length > 0
        ? option.name
        : option.value
  const description =
    presentation.descriptionKey !== null
      ? translate(locale, presentation.descriptionKey)
      : option.description
  const badge = option.value === 'auto' ? translate(locale, 'auto.badge') : null
  return { label, description, icon: presentation.icon, badge }
}

function failureText(
  failure: CatalogFailure | null,
  locale: LocalePort | undefined,
): string {
  if (failure === null) return translate(locale, 'permission.unavailable')
  switch (failure.kind) {
    case 'unavailable':
      return translate(locale, 'permission.unavailable')
    case 'invalid':
      return translate(locale, 'permission.invalidCatalog')
    case 'thrown':
      return translate(locale, 'permission.loadFailed', { message: failure.message })
  }
}

/** 读取并订阅 UiPort 快照；端口缺失或抛错时退回安全空快照。 */
function useUiSnapshot(ui: UiPort | undefined): UiState {
  const [snapshot, setSnapshot] = useState<UiState>(() => {
    if (ui === undefined) return EMPTY_UI_STATE
    try {
      return ui.getSnapshot()
    } catch {
      return EMPTY_UI_STATE
    }
  })

  useEffect(() => {
    if (ui === undefined) return undefined
    let active = true
    let off: (() => void) | undefined
    const read = (): void => {
      if (!active) return
      try {
        setSnapshot(ui.getSnapshot())
      } catch {
        // 宿主读取失败时保留上一个安全快照。
      }
    }
    read()
    try {
      off = ui.subscribe(read)
    } catch {
      off = undefined
    }
    return () => {
      active = false
      if (typeof off === 'function') {
        try {
          off()
        } catch {
          // 宿主退订异常不影响组件清理。
        }
      }
    }
  }, [ui])

  return ui === undefined ? EMPTY_UI_STATE : snapshot
}

/** 语言或字典变化时触发重渲染；卸载时退订。 */
function useLocaleSubscription(locale: LocalePort | undefined): void {
  const [, setRevision] = useState(0)
  useEffect(() => {
    if (locale === undefined || typeof locale.subscribe !== 'function') return undefined
    let active = true
    let off: (() => void) | undefined
    try {
      off = locale.subscribe(() => {
        if (active) setRevision((value) => value + 1)
      })
    } catch {
      off = undefined
    }
    return () => {
      active = false
      if (typeof off === 'function') {
        try {
          off()
        } catch {
          // 忽略宿主退订异常。
        }
      }
    }
  }, [locale])
}

/**
 * 权限预设入口：
 * - 目录从注入的 PermissionClientPort 加载，覆盖加载中、失败重试、空目录与畸形条目；
 * - 原生预设、官方 auto 与本插件工作区预设同列；本插件预设带盾牌图标与自有文案；
 * - 本插件预设与完全权限先弹风险确认，其余目标直接切换；
 * - 菜单与确认框经 Portal 使用 UiPort 注入的宿主，宿主缺失时原位退化；
 * - 提交由 useAsyncAction 保护：忙碌时禁用控件、重复点击不二次调用、卸载后忽略迟到结果。
 */
export function PermissionControl(props: PermissionControlProps): ReactElement {
  const { sessionId, currentValue, locked = false } = props
  const services = useClientServices()
  const permissionClient = props.permissionClient ?? services?.permissionClient
  const locale = props.locale ?? services?.locale
  const ui = props.ui ?? services?.ui

  useLocaleSubscription(locale)
  const uiState = useUiSnapshot(ui)
  const portalHost = props.portalTarget !== undefined ? props.portalTarget : uiState.portalHost

  const [catalog, setCatalog] = useState<PermissionCatalog | null>(null)
  const [status, setStatus] = useState<CatalogStatus>('loading')
  const [failure, setFailure] = useState<CatalogFailure | null>(null)
  const [reloadToken, setReloadToken] = useState(0)
  const [menuOpen, setMenuOpen] = useState(false)
  const [focusRestoreToken, setFocusRestoreToken] = useState(0)
  const [pendingConfirm, setPendingConfirm] = useState<{
    readonly kind: PresetDialogKind
    readonly preset: string
    readonly sessionId: string
  } | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const requestIdRef = useRef(0)
  const restoreFocusRef = useRef(false)

  const options = catalog?.options ?? EMPTY_OPTIONS

  // 目录加载：请求序号与 active 标记共同丢弃过期响应，卸载后不提交状态。
  useEffect(() => {
    let active = true
    const requestId = ++requestIdRef.current
    setCatalog(null)
    setStatus('loading')
    setFailure(null)
    if (permissionClient === undefined || typeof permissionClient.list !== 'function') {
      setStatus('error')
      setFailure({ kind: 'unavailable' })
      return () => {
        active = false
      }
    }
    let pending: Promise<PermissionCatalog>
    try {
      pending = Promise.resolve(permissionClient.list())
    } catch (error) {
      pending = Promise.reject(error)
    }
    pending.then(
      (raw) => {
        if (!active || requestId !== requestIdRef.current) return
        const next = sanitizeCatalog(raw)
        if (next === null) {
          setCatalog(null)
          setStatus('error')
          setFailure({ kind: 'invalid' })
          return
        }
        setCatalog(next)
        setStatus('ready')
        setFailure(null)
      },
      (error: unknown) => {
        if (!active || requestId !== requestIdRef.current) return
        setCatalog(null)
        setStatus('error')
        setFailure({ kind: 'thrown', message: errorMessage(error) })
      },
    )
    return () => {
      active = false
    }
  }, [permissionClient, reloadToken])

  // 宿主预设目录变化（增删/连接代际变化）时重新加载。
  useEffect(() => {
    if (permissionClient === undefined || typeof permissionClient.subscribe !== 'function') {
      return undefined
    }
    let active = true
    let off: (() => void) | undefined
    try {
      off = permissionClient.subscribe(() => {
        if (!active) return
        setCatalog(null)
        setStatus('loading')
        setFailure(null)
        setReloadToken((value) => value + 1)
      })
    } catch {
      off = undefined
    }
    return () => {
      active = false
      if (typeof off === 'function') {
        try {
          off()
        } catch {
          // 忽略宿主退订异常。
        }
      }
    }
  }, [permissionClient])

  useEffect(() => {
    setMenuOpen(false)
  }, [currentValue])

  useEffect(() => {
    if (!locked) return
    setMenuOpen(false)
    setPendingConfirm(null)
    restoreFocusRef.current = false
  }, [locked])

  // 菜单打开或内容更新时把焦点放到当前项/首项/重试按钮；无按钮时聚焦菜单容器。
  useEffect(() => {
    if (!menuOpen) return
    const menu = menuRef.current
    if (menu === null) return
    const target =
      menu.querySelector<HTMLElement>('[role="menuitemradio"][aria-checked="true"]') ??
      menu.querySelector<HTMLElement>('[role="menuitemradio"]') ??
      menu.querySelector<HTMLElement>('button:not(:disabled)') ??
      menu
    target.focus()
  }, [menuOpen, status, options.length])

  async function runSetPreset(targetSessionId: string, preset: string): Promise<void> {
    if (props.onSwitchPreset !== undefined) {
      await props.onSwitchPreset(preset)
      return
    }
    if (permissionClient === undefined || typeof permissionClient.setPreset !== 'function') {
      throw new Error(translate(locale, 'permission.unavailable'))
    }
    await permissionClient.setPreset(targetSessionId, preset)
  }

  const action = useAsyncAction(runSetPreset, {
    formatError: (error) =>
      translate(locale, 'permission.switchFailed', { message: errorMessage(error) }),
  })
  const { reset: resetAction } = action

  // 会话切换时取消未确认的弹窗、清空错误并让旧会话的在途结果失效；
  // 之后即使旧 Promise 才落定，也不会让新会话的控件进入忙碌或显示错误。
  useEffect(() => {
    setMenuOpen(false)
    setPendingConfirm(null)
    restoreFocusRef.current = false
    resetAction()
  }, [sessionId, resetAction])

  const currentValueString =
    typeof currentValue === 'string' && currentValue.length > 0 ? currentValue : null
  const hasCurrent = currentValueString !== null
  const currentOption: PermissionOption | null =
    currentValueString === null
      ? null
      : options.find((option) => option.value === currentValueString) ?? {
          value: currentValueString,
          name: currentValueString,
          description: null,
        }
  const currentView = currentOption === null ? null : describeOption(currentOption, locale)
  const currentLabel = currentView?.label ?? '—'
  const currentDescription = currentView?.description ?? null
  const currentIcon = currentView?.icon ?? null
  const activeConfirm =
    pendingConfirm !== null && pendingConfirm.sessionId === sessionId ? pendingConfirm : null
  const confirming = activeConfirm !== null
  const triggerDisabled = locked || action.busy || confirming || !hasCurrent

  // 提交结束（成功或失败）后，如果焦点因触发器禁用/菜单移除而掉到 body，
  // 等触发器重新可用时把焦点确定地还给触发器；用户主动聚焦别处则不抢占。
  useEffect(() => {
    if (!restoreFocusRef.current || action.busy || confirming || triggerDisabled) return
    const trigger = triggerRef.current
    if (trigger === null || trigger.disabled) return
    const active = document.activeElement
    if (active === null || active === document.body || !active.isConnected) {
      trigger.focus()
    }
    // 焦点已回到触发器，或用户主动移到了其他元素：本次还原意图结束。
    restoreFocusRef.current = false
  }, [action.busy, confirming, triggerDisabled, sessionId, focusRestoreToken])

  function retry(): void {
    setCatalog(null)
    setStatus('loading')
    setFailure(null)
    setReloadToken((value) => value + 1)
  }

  function focusTrigger(): void {
    const trigger = triggerRef.current
    if (trigger !== null && !trigger.disabled) trigger.focus()
  }

  function requestFocusRestore(): void {
    restoreFocusRef.current = true
    setFocusRestoreToken((value) => value + 1)
  }

  function openMenu(): void {
    if (triggerDisabled) return
    if (menuOpen) {
      setMenuOpen(false)
      return
    }
    // 出错后重新打开菜单时先刷新一次，让失败态可直接恢复。
    if (status === 'error' && failure !== null && failure.kind !== 'unavailable') retry()
    setMenuOpen(true)
  }

  function chooseOption(option: PermissionOption): void {
    setMenuOpen(false)
    if (locked || action.busy || confirming) return
    const next = selectionAction(currentValue, option.value)
    if (next === 'none') {
      focusTrigger()
      return
    }
    if (next === 'switch') {
      requestFocusRestore()
      void action.run(sessionId, option.value)
      return
    }
    if (next === 'confirm-full') {
      setPendingConfirm({ kind: 'full', preset: option.value, sessionId })
      return
    }
    setPendingConfirm({ kind: 'workspace', preset: option.value, sessionId })
  }

  function handleMenuKeyDown(event: ReactKeyboardEvent<HTMLDivElement>): void {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      setMenuOpen(false)
      focusTrigger()
      return
    }
    if (event.key === 'Tab') {
      setMenuOpen(false)
      return
    }
    const menu = menuRef.current
    if (menu === null) return
    const items = Array.from(
      menu.querySelectorAll<HTMLElement>('[role="menuitemradio"]:not([disabled])'),
    )
    if (items.length === 0) return
    const active = document.activeElement
    const index = active instanceof HTMLElement ? items.indexOf(active) : -1
    let next: number
    if (event.key === 'ArrowDown') next = index < 0 ? 0 : (index + 1) % items.length
    else if (event.key === 'ArrowUp') next = index <= 0 ? items.length - 1 : index - 1
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = items.length - 1
    else return
    event.preventDefault()
    items[next]?.focus()
  }

  function cancelConfirm(): void {
    if (action.busy) return
    setPendingConfirm(null)
  }

  function confirmPending(): void {
    if (pendingConfirm === null || action.busy) return
    if (pendingConfirm.sessionId !== sessionId) {
      setPendingConfirm(null)
      return
    }
    const { preset, sessionId: targetSessionId } = pendingConfirm
    requestFocusRestore()
    setPendingConfirm(null)
    void action.run(targetSessionId, preset)
  }

  function menuStyle(): CSSProperties {
    const rect = triggerRef.current?.getBoundingClientRect()
    const width = Math.max(240, Math.min(Math.max(rect?.width ?? 0, 280), 332))
    const viewport = uiState.viewport
    if (viewport.width > 0 && viewport.height > 0) {
      return {
        left: `${Math.max(8, Math.min(rect?.left ?? 0, viewport.width - width - 8))}px`,
        bottom: `${Math.max(8, viewport.height - (rect?.top ?? 0) + 6)}px`,
        minWidth: `${width}px`,
      }
    }
    return {
      left: `${Math.max(8, rect?.left ?? 0)}px`,
      bottom: '8px',
      minWidth: `${width}px`,
    }
  }

  const trailingState: PermissionControlTrailingState = {
    busy: action.busy,
    confirming,
    disabled: triggerDisabled,
  }
  const trailingContent =
    typeof props.trailing === 'function' ? props.trailing(trailingState) : props.trailing

  let menuContent: ReactNode
  if (status === 'loading') {
    menuContent = (
      <div className="war-menu-state" role="status">
        {translate(locale, 'permission.loading')}
      </div>
    )
  } else if (status === 'error') {
    menuContent = (
      <div className="war-menu-state war-menu-error" role="alert">
        <span>{failureText(failure, locale)}</span>
        {failure !== null && failure.kind !== 'unavailable' ? (
          <div>
            <button type="button" className="war-menu-retry" onClick={retry}>
              {translate(locale, 'permission.retry')}
            </button>
          </div>
        ) : null}
      </div>
    )
  } else if (options.length === 0) {
    menuContent = (
      <div className="war-menu-state" role="status">
        {translate(locale, 'permission.empty')}
      </div>
    )
  } else {
    menuContent = options.map((option) => {
      const view = describeOption(option, locale)
      const selected = option.value === currentValue
      return (
        <button
          key={option.value}
          type="button"
          role="menuitemradio"
          aria-checked={selected}
          aria-current={selected ? 'true' : undefined}
          className={`war-menu-item${selected ? ' is-selected' : ''}`}
          onClick={() => chooseOption(option)}
        >
          <span
            className="war-menu-glyph"
            data-war-icon={view.icon ?? 'none'}
            aria-hidden="true"
          >
            {view.icon !== null ? (
              <PermissionGlyph kind={view.icon} size={16} strokeWidth={1.1} />
            ) : null}
          </span>
          <span className="war-menu-copy">
            <span className="war-menu-title">
              <span className="war-menu-label">{view.label}</span>
              {view.badge !== null ? <span className="war-badge">{view.badge}</span> : null}
            </span>
            {view.description !== null ? (
              <span className="war-menu-desc">{view.description}</span>
            ) : null}
          </span>
          {selected ? (
            <span className="war-menu-check" aria-hidden="true">
              ✓
            </span>
          ) : null}
        </button>
      )
    })
  }

  return (
    <>
      <StyleSheet />
      <div className="war-permission">
        <button
          ref={triggerRef}
          type="button"
          className="war-trigger"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          aria-busy={action.busy || undefined}
          aria-label={translate(locale, 'permission.modeAria', { name: currentLabel })}
          title={currentDescription ?? undefined}
          disabled={triggerDisabled}
          onClick={() => {
            if (menuOpen) setMenuOpen(false)
            else openMenu()
          }}
          onKeyDown={(event) => {
            if (triggerDisabled) return
            if (!menuOpen && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
              event.preventDefault()
              openMenu()
            }
          }}
        >
          {currentIcon !== null ? (
            <span className="war-trigger-icon" data-war-icon={currentIcon} aria-hidden="true">
              <PermissionGlyph kind={currentIcon} size={16} strokeWidth={1.3} />
            </span>
          ) : null}
          <span className="war-trigger-label">
            {action.busy ? translate(locale, 'permission.switching') : currentLabel}
          </span>
          <span className={`war-chevron${menuOpen ? ' is-open' : ''}`} aria-hidden="true">
            <Chevron />
          </span>
        </button>
        {trailingContent}
      </div>
      {menuOpen ? (
        <Portal target={portalHost}>
          <div
            className="war-menu-backdrop"
            data-war-menu-backdrop=""
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) setMenuOpen(false)
            }}
          />
          <div
            ref={menuRef}
            className="war-menu"
            role="menu"
            aria-label={translate(locale, 'permission.menuLabel')}
            tabIndex={-1}
            style={menuStyle()}
            onKeyDown={handleMenuKeyDown}
          >
            {menuContent}
          </div>
        </Portal>
      ) : null}
      {activeConfirm !== null ? (
        <PresetDialog
          open
          kind={activeConfirm.kind}
          busy={action.busy}
          onCancel={cancelConfirm}
          onConfirm={confirmPending}
          locale={locale}
          portalTarget={portalHost}
          returnFocusRef={triggerRef}
        />
      ) : null}
      {action.error !== null ? (
        <Portal target={portalHost}>
          <div className="war-toast" role="alert">
            {action.error}
          </div>
        </Portal>
      ) : null}
    </>
  )
}
