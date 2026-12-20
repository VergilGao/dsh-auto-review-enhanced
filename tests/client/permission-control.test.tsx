// @vitest-environment jsdom
import { createRef, useRef, useState, type ReactElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { PRESET_KEY } from '../../src/shared/identity'
import type {
  LocaleParams,
  LocalePort,
  PermissionCatalog,
  PermissionClientPort,
  PermissionOption,
  UiPort,
  UiState,
} from '../../src/client/ports'
import { ClientServicesProvider } from '../../src/client/services'
import { createUiPort } from '../../src/client/adapters/dsh/runtime'
import { Button } from '../../src/client/ui/button'
import { Dialog } from '../../src/client/ui/dialog'
import { Portal } from '../../src/client/ui/portal'
import { STYLE_PREFIX, STYLE_SCOPE, UI_STYLES } from '../../src/client/ui/styles'
import { StyleSheet } from '../../src/client/ui/style-sheet'
import { useAsyncAction } from '../../src/client/ui/use-async-action'
import {
  PermissionControl,
  type PermissionControlProps,
} from '../../src/client/features/permission-preset/permission-control'
import { PresetDialog } from '../../src/client/features/permission-preset/preset-dialog'

// 测试用英文字典：覆盖 Task 14 使用的全部 locale key，生产字典由 Task 18 提供。
const BASE_MESSAGES: Readonly<Record<string, string>> = {
  'workspaceAutoReview.label': 'Auto review (workspace)',
  'workspaceAutoReview.description':
    'Runs in the workspace sandbox with an independent read-only reviewer.',
  'auto.label': 'Auto review',
  'auto.badge': 'EXP',
  'auto.description': 'Experimental same-model auto review without a sandbox.',
  'permission.readOnly': 'Read only',
  'permission.workspaceWrite': 'Workspace write',
  'permission.fullAccess': 'Full access',
  'permission.menuLabel': 'Permission mode',
  'permission.modeAria': 'Permission mode: {name}',
  'permission.loading': 'Loading permission options…',
  'permission.loadFailed': 'Could not load permission options: {message}',
  'permission.retry': 'Retry',
  'permission.switching': 'Switching permission…',
  'permission.switchFailed': 'Permission switch failed: {message}',
  'permission.empty': 'No permission options available',
  'permission.unavailable': 'Permission options are currently unavailable.',
  'permission.invalidCatalog': 'The permission option list is invalid.',
  'confirm.full.title': 'Enable full access?',
  'confirm.full.description': 'Full access lets tools bypass the workspace sandbox.',
  'confirm.full.acknowledge': 'I understand that full access bypasses the sandbox',
  'confirm.full.enable': 'Enable full access',
  'confirm.workspace.title': 'Enable Auto review (workspace)?',
  'confirm.workspace.description':
    'Auto review (workspace) can falsely allow or deny calls and uses extra tokens.',
  'confirm.workspace.acknowledge': 'I understand the workspace auto review risks',
  'confirm.workspace.enable': 'Enable Auto review (workspace)',
  'confirm.cancel': 'Cancel',
  'confirm.close': 'Close',
}

interface FakeLocale extends LocalePort {
  setMessages(messages: Readonly<Record<string, string>>): void
  notify(): void
  listenerCount(): number
}

function formatTemplate(template: string, params: LocaleParams | undefined): string {
  if (params === undefined) return template
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => {
    const value = params[name]
    return value === undefined ? whole : String(value)
  })
}

function createFakeLocale(overrides: Readonly<Record<string, string>> = {}): FakeLocale {
  let messages: Readonly<Record<string, string>> = { ...BASE_MESSAGES, ...overrides }
  const listeners = new Set<() => void>()
  return {
    t(key, params) {
      return formatTemplate(messages[key] ?? key, params)
    },
    getLanguage: () => 'en',
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    setMessages(next) {
      messages = { ...BASE_MESSAGES, ...next }
    },
    notify() {
      for (const listener of [...listeners]) listener()
    },
    listenerCount: () => listeners.size,
  }
}

interface Deferred<T> {
  readonly promise: Promise<T>
  readonly resolve: (value: T | PromiseLike<T>) => void
  readonly reject: (reason?: unknown) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeUi(portalHost: Element | null): UiPort {
  return createUiPort(undefined, { portalHost, window: null })
}

interface MutableUi {
  readonly ui: UiPort
  readonly setHost: (host: Element | null) => void
  readonly listenerCount: () => number
}

function makeMutableUi(initialHost: Element | null): MutableUi {
  let state: UiState = {
    portalHost: initialHost,
    theme: 'light',
    viewport: { width: 1024, height: 768 },
  }
  const listeners = new Set<() => void>()
  return {
    ui: {
      getSnapshot: () => state,
      subscribe: (listener) => {
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      },
    },
    setHost: (host) => {
      state = { ...state, portalHost: host }
      for (const listener of [...listeners]) listener()
    },
    listenerCount: () => listeners.size,
  }
}

const attachedHosts: HTMLElement[] = []

function appendHost(): HTMLElement {
  const host = document.createElement('div')
  host.setAttribute('data-testid', 'portal-host')
  document.body.append(host)
  attachedHosts.push(host)
  return host
}

afterEach(() => {
  cleanup()
  for (const host of attachedHosts.splice(0)) host.remove()
})

const DEFAULT_OPTIONS: readonly PermissionOption[] = [
  { value: 'read-only', name: 'Host read only', description: 'Host read-only copy' },
  { value: 'workspace-write', name: 'Host workspace write', description: 'Host workspace-write copy' },
  { value: 'auto', name: 'Host auto', description: 'Host auto copy' },
  { value: PRESET_KEY, name: 'Host workspace preset', description: 'Host workspace preset copy' },
  { value: 'danger-full-access', name: 'Host full access', description: 'Host full-access copy' },
  { value: 'custom-preset', name: 'Custom host preset', description: 'Custom host copy' },
]

function makeCatalog(options: readonly PermissionOption[] = DEFAULT_OPTIONS): PermissionCatalog {
  return {
    options,
    defaultOptions: options.slice(0, 2),
    defaultPreset: options[0]?.value ?? '',
  }
}

interface PermissionPortHandlers {
  readonly list?: (() => Promise<PermissionCatalog>) | undefined
  readonly setPreset?: ((sessionId: string, preset: string) => Promise<void>) | undefined
}

function makePermissionPort(handlers: PermissionPortHandlers = {}) {
  const list = vi.fn<PermissionClientPort['list']>(
    handlers.list ?? (async () => makeCatalog()),
  )
  const setPreset = vi.fn<PermissionClientPort['setPreset']>(
    handlers.setPreset ?? (async () => {}),
  )
  const listeners = new Set<() => void>()
  const subscribe = vi.fn((listener: () => void): (() => void) => {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  })
  const port: PermissionClientPort = { list, setPreset, subscribe }
  return {
    port,
    list,
    setPreset,
    subscribe,
    listeners,
    emit: (): void => {
      for (const listener of [...listeners]) listener()
    },
  }
}

interface RenderControlOptions {
  readonly locale?: LocalePort | undefined
  readonly ui?: UiPort | undefined
  readonly permissionClient?: PermissionClientPort | undefined
  readonly currentValue?: string | null | undefined
  readonly sessionId?: string | undefined
  readonly locked?: boolean | undefined
  readonly trailing?: PermissionControlProps['trailing']
  readonly onSwitchPreset?: PermissionControlProps['onSwitchPreset']
  readonly includeUi?: boolean | undefined
}

function renderControl(options: RenderControlOptions = {}) {
  const locale = options.locale ?? createFakeLocale()
  const ui = options.includeUi === false
    ? undefined
    : options.ui ?? makeUi(null)
  const permissionClient = options.permissionClient ?? makePermissionPort().port
  const services = {
    locale,
    permissionClient,
    ...(ui === undefined ? {} : { ui }),
  }
  const currentValue = options.currentValue === undefined ? 'read-only' : options.currentValue
  const utils = render(
    <ClientServicesProvider services={services}>
      <PermissionControl
        sessionId={options.sessionId ?? 'session-1'}
        currentValue={currentValue}
        locked={options.locked}
        trailing={options.trailing}
        onSwitchPreset={options.onSwitchPreset}
      />
    </ClientServicesProvider>,
  )
  return { ...utils, locale, ui, permissionClient }
}

function renderSessionControl(fake: ReturnType<typeof makePermissionPort>) {
  const locale = createFakeLocale()
  const ui = makeUi(null)
  const view = (sessionId: string) => (
    <ClientServicesProvider services={{ locale, ui, permissionClient: fake.port }}>
      <PermissionControl sessionId={sessionId} currentValue="read-only" />
    </ClientServicesProvider>
  )
  const utils = render(view('session-1'))
  return {
    ...utils,
    setSession: (sessionId: string) => utils.rerender(view(sessionId)),
  }
}

describe('Button', () => {
  it('defaults to type=button, applies variant classes, and forwards ref, disabled, and click', async () => {
    const user = userEvent.setup()
    const onClick = vi.fn()
    const ref = createRef<HTMLButtonElement>()
    const { rerender } = render(<Button onClick={onClick}>Save</Button>)
    const defaultButton = screen.getByRole('button', { name: 'Save' })
    expect(defaultButton).toHaveAttribute('type', 'button')
    expect(defaultButton).toHaveClass('war-btn', 'war-btn-secondary')
    await user.click(defaultButton)
    expect(onClick).toHaveBeenCalledTimes(1)

    rerender(
      <Button ref={ref} variant="primary" type="submit" className="extra" disabled onClick={onClick}>
        Save
      </Button>,
    )
    const primary = screen.getByRole('button', { name: 'Save' })
    expect(primary).toHaveAttribute('type', 'submit')
    expect(primary).toHaveClass('war-btn', 'war-btn-primary', 'extra')
    expect(primary).toBeDisabled()
    expect(ref.current).toBe(primary)
    await user.click(primary)
    expect(onClick).toHaveBeenCalledTimes(1)
  })
})

describe('Portal', () => {
  it('renders inline without a provider and never mounts itself into document.body', () => {
    render(
      <div data-testid="inline-parent">
        <Portal>
          <span data-testid="portal-child">inline</span>
        </Portal>
      </div>,
    )
    const child = screen.getByTestId('portal-child')
    expect(child.parentElement).toBe(screen.getByTestId('inline-parent'))
    expect(Array.from(document.body.children).includes(child)).toBe(false)
  })

  it('degrades inline when the injected UiPort reports a null portal host', () => {
    const ui = makeUi(null)
    const { container } = render(
      <ClientServicesProvider services={{ ui }}>
        <Portal>
          <span data-testid="portal-child">inline</span>
        </Portal>
      </ClientServicesProvider>,
    )
    expect(container.contains(screen.getByTestId('portal-child'))).toBe(true)
  })

  it('portals into the injected host and removes its content on unmount', () => {
    const host = appendHost()
    const ui = makeUi(host)
    const { unmount } = render(
      <ClientServicesProvider services={{ ui }}>
        <Portal>
          <span data-testid="portal-child">portaled</span>
        </Portal>
      </ClientServicesProvider>,
    )
    expect(screen.getByTestId('portal-child').parentElement).toBe(host)
    unmount()
    expect(host).toBeEmptyDOMElement()
  })

  it('lets an explicit null target force inline rendering even when a host exists', () => {
    const host = appendHost()
    const ui = makeUi(host)
    render(
      <ClientServicesProvider services={{ ui }}>
        <Portal target={null}>
          <span data-testid="portal-child">inline</span>
        </Portal>
      </ClientServicesProvider>,
    )
    expect(screen.getByTestId('portal-child').parentElement).not.toBe(host)
    expect(host).toBeEmptyDOMElement()
  })

  it('subscribes to UiPort host changes, moves content to the new host, and unsubscribes on unmount', async () => {
    const hostA = appendHost()
    const hostB = appendHost()
    const mutable = makeMutableUi(hostA)
    const { container, unmount } = render(
      <ClientServicesProvider services={{ ui: mutable.ui }}>
        <Portal>
          <span data-testid="portal-child">moving</span>
        </Portal>
      </ClientServicesProvider>,
    )
    const child = screen.getByTestId('portal-child')
    expect(child.parentElement).toBe(hostA)
    expect(mutable.listenerCount()).toBe(1)

    await act(async () => {
      mutable.setHost(hostB)
    })
    expect(screen.getByTestId('portal-child').parentElement).toBe(hostB)
    expect(hostA).toBeEmptyDOMElement()

    await act(async () => {
      mutable.setHost(null)
    })
    expect(container.contains(screen.getByTestId('portal-child'))).toBe(true)
    expect(hostB).toBeEmptyDOMElement()

    await act(async () => {
      mutable.setHost(hostA)
    })
    expect(screen.getByTestId('portal-child').parentElement).toBe(hostA)

    unmount()
    expect(hostA).toBeEmptyDOMElement()
    expect(mutable.listenerCount()).toBe(0)
  })

  it('does not subscribe to UiPort when an explicit target is provided', async () => {
    const hostA = appendHost()
    const hostB = appendHost()
    const mutable = makeMutableUi(hostA)
    render(
      <ClientServicesProvider services={{ ui: mutable.ui }}>
        <Portal target={hostB}>
          <span data-testid="portal-child">explicit</span>
        </Portal>
      </ClientServicesProvider>,
    )
    expect(screen.getByTestId('portal-child').parentElement).toBe(hostB)
    expect(mutable.listenerCount()).toBe(0)
    await act(async () => {
      mutable.setHost(hostA)
    })
    expect(screen.getByTestId('portal-child').parentElement).toBe(hostB)
    expect(hostA).toBeEmptyDOMElement()
  })
})

interface DialogHarnessProps {
  readonly closeOnBackdrop?: boolean | undefined
  readonly dismissible?: boolean | undefined
  readonly focusConfirm?: boolean | undefined
}

function DialogHarness({
  closeOnBackdrop,
  dismissible,
  focusConfirm = false,
}: DialogHarnessProps): ReactElement {
  const [open, setOpen] = useState(false)
  const confirmRef = useRef<HTMLButtonElement | null>(null)
  return (
    <div>
      <button type="button" onClick={() => setOpen(true)}>
        Open dialog
      </button>
      <Dialog
        open={open}
        title="Confirm action"
        description="This action carries risk."
        onClose={() => setOpen(false)}
        closeOnBackdrop={closeOnBackdrop}
        dismissible={dismissible}
        initialFocusRef={focusConfirm ? confirmRef : undefined}
        footer={
          <>
            <button type="button" onClick={() => setOpen(false)}>
              Cancel action
            </button>
            <button ref={confirmRef} type="button" onClick={() => setOpen(false)}>
              Confirm action
            </button>
          </>
        }
      >
        <label>
          <input type="checkbox" />
          Acknowledge risk
        </label>
      </Dialog>
    </div>
  )
}

describe('Dialog', () => {
  it('renders only while open with labelled/described modal semantics and initial focus', async () => {
    const user = userEvent.setup()
    render(<DialogHarness />)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Open dialog' }))
    const dialog = screen.getByRole('dialog', { name: 'Confirm action' })
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    const titleId = dialog.getAttribute('aria-labelledby')
    const descriptionId = dialog.getAttribute('aria-describedby')
    expect(titleId).toBeTruthy()
    expect(descriptionId).toBeTruthy()
    expect(document.getElementById(titleId ?? '')).toHaveTextContent('Confirm action')
    expect(document.getElementById(descriptionId ?? '')).toHaveTextContent(
      'This action carries risk.',
    )
    expect(screen.getByRole('checkbox', { name: 'Acknowledge risk' })).toHaveFocus()
    expect(dialog.parentElement).toHaveAttribute('data-war-backdrop')
  })

  it('honours an explicit initialFocusRef', async () => {
    const user = userEvent.setup()
    render(<DialogHarness focusConfirm />)
    await user.click(screen.getByRole('button', { name: 'Open dialog' }))
    expect(screen.getByRole('button', { name: 'Confirm action' })).toHaveFocus()
  })

  it('traps Tab and Shift+Tab, closes on Escape, and restores focus', async () => {
    const user = userEvent.setup()
    render(<DialogHarness />)
    const opener = screen.getByRole('button', { name: 'Open dialog' })
    await user.click(opener)
    const checkbox = screen.getByRole('checkbox', { name: 'Acknowledge risk' })
    const cancel = screen.getByRole('button', { name: 'Cancel action' })
    const confirm = screen.getByRole('button', { name: 'Confirm action' })
    expect(checkbox).toHaveFocus()
    await user.tab({ shift: true })
    expect(confirm).toHaveFocus()
    await user.tab()
    expect(checkbox).toHaveFocus()
    await user.tab()
    expect(cancel).toHaveFocus()
    await user.tab()
    expect(confirm).toHaveFocus()
    await user.tab()
    expect(checkbox).toHaveFocus()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(opener).toHaveFocus()
  })

  it('closes on backdrop click by default, ignores inside clicks, and can disable backdrop closing', async () => {
    const user = userEvent.setup()
    const first = render(<DialogHarness />)
    await user.click(screen.getByRole('button', { name: 'Open dialog' }))
    let dialog = screen.getByRole('dialog', { name: 'Confirm action' })
    await user.click(within(dialog).getByRole('heading', { name: 'Confirm action' }))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    const backdrop = dialog.parentElement
    expect(backdrop).not.toBeNull()
    await user.click(backdrop as HTMLElement)
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.getByRole('button', { name: 'Open dialog' })).toHaveFocus()
    first.unmount()

    render(<DialogHarness closeOnBackdrop={false} />)
    await user.click(screen.getByRole('button', { name: 'Open dialog' }))
    dialog = screen.getByRole('dialog', { name: 'Confirm action' })
    await user.click(dialog.parentElement as HTMLElement)
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('ignores Escape and backdrop when not dismissible while keeping inner controls usable', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    render(
      <Dialog
        open
        title="Locked dialog"
        onClose={onClose}
        dismissible={false}
        footer={
          <button type="button" onClick={() => {}}>
            Inside action
          </button>
        }
      >
        <p>Body</p>
      </Dialog>,
    )
    const dialog = screen.getByRole('dialog', { name: 'Locked dialog' })
    expect(dialog).not.toHaveAttribute('aria-describedby')
    await user.keyboard('{Escape}')
    await user.click(dialog.parentElement as HTMLElement)
    expect(onClose).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Inside action' }))
    expect(onClose).not.toHaveBeenCalled()
  })

  it('restores focus when unmounted while open and portals into the injected host', async () => {
    const host = appendHost()
    const ui = makeUi(host)
    function HostHarness({ show }: { readonly show: boolean }): ReactElement {
      return (
        <div>
          <button type="button">Outside trigger</button>
          {show ? (
            <Dialog open title="Standalone" onClose={() => {}}>
              <button type="button">Inside action</button>
            </Dialog>
          ) : null}
        </div>
      )
    }
    const { rerender } = render(
      <ClientServicesProvider services={{ ui }}>
        <HostHarness show={false} />
      </ClientServicesProvider>,
    )
    const trigger = screen.getByRole('button', { name: 'Outside trigger' })
    trigger.focus()
    expect(trigger).toHaveFocus()
    rerender(
      <ClientServicesProvider services={{ ui }}>
        <HostHarness show />
      </ClientServicesProvider>,
    )
    const inside = screen.getByRole('button', { name: 'Inside action' })
    await waitFor(() => expect(inside).toHaveFocus())
    expect(host.contains(inside)).toBe(true)
    rerender(
      <ClientServicesProvider services={{ ui }}>
        <HostHarness show={false} />
      </ClientServicesProvider>,
    )
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
    expect(host).toBeEmptyDOMElement()
  })

  it('focuses the dialog itself when it has no focusable children and keeps Tab inside', async () => {
    const user = userEvent.setup()
    render(
      <Dialog open title="Message only" onClose={() => {}}>
        <p>Nothing to focus.</p>
      </Dialog>,
    )
    const dialog = screen.getByRole('dialog', { name: 'Message only' })
    expect(dialog).toHaveFocus()
    await user.tab()
    expect(dialog).toHaveFocus()
  })

  it('traps focus across only visible, enabled controls, skipping CSS/ancestor-hidden and disabled elements', async () => {
    const user = userEvent.setup()
    render(
      <Dialog
        open
        title="Visibility check"
        onClose={() => {}}
        footer={<button type="button">Footer action</button>}
      >
        <style>
          {'.war-test-css-hidden{display:none}.war-test-css-invisible{visibility:hidden}'}
        </style>
        <button type="button" hidden>
          Hidden attr
        </button>
        <button type="button" style={{ display: 'none' }}>
          Inline display none
        </button>
        <button type="button" style={{ visibility: 'hidden' }}>
          Inline visibility hidden
        </button>
        <button type="button" className="war-test-css-hidden">
          Stylesheet display none
        </button>
        <button type="button" className="war-test-css-invisible">
          Stylesheet visibility hidden
        </button>
        <div style={{ display: 'none' }}>
          <button type="button">Ancestor display none</button>
        </div>
        <div className="war-test-css-hidden">
          <button type="button">Ancestor stylesheet display none</button>
        </div>
        <div style={{ visibility: 'hidden' }}>
          <button type="button">Ancestor inline visibility hidden</button>
        </div>
        <div hidden>
          <button type="button">Ancestor hidden attr</button>
        </div>
        <div aria-hidden="true">
          <button type="button">Ancestor aria hidden</button>
        </div>
        <div inert>
          <button type="button">Ancestor inert</button>
        </div>
        <fieldset disabled>
          <button type="button">Fieldset disabled</button>
        </fieldset>
        <button type="button" disabled>
          Disabled attr
        </button>
        <button type="button" aria-disabled="true">
          Aria disabled
        </button>
        <button type="button">First visible</button>
        <button type="button">Second visible</button>
      </Dialog>,
    )
    const first = screen.getByRole('button', { name: 'First visible' })
    const second = screen.getByRole('button', { name: 'Second visible' })
    const footer = screen.getByRole('button', { name: 'Footer action' })
    expect(first).toHaveFocus()
    await user.tab()
    expect(second).toHaveFocus()
    await user.tab()
    expect(footer).toHaveFocus()
    await user.tab()
    expect(first).toHaveFocus()
    await user.tab({ shift: true })
    expect(footer).toHaveFocus()
    await user.tab({ shift: true })
    expect(second).toHaveFocus()
  })

  it('falls back to the first visible control when initialFocusRef points at a hidden element', () => {
    const hiddenRef = createRef<HTMLButtonElement>()
    render(
      <Dialog open title="Hidden initial" onClose={() => {}} initialFocusRef={hiddenRef}>
        <button ref={hiddenRef} type="button" style={{ display: 'none' }}>
          Hidden first
        </button>
        <button type="button">Visible fallback</button>
      </Dialog>,
    )
    expect(screen.getByRole('button', { name: 'Visible fallback' })).toHaveFocus()
  })
})

interface AsyncActionHarnessProps {
  readonly action: (value: string) => Promise<void>
  readonly formatError?: ((error: unknown) => string) | undefined
}

function AsyncActionHarness({ action, formatError }: AsyncActionHarnessProps): ReactElement {
  const { busy, error, run, reset } = useAsyncAction(
    action,
    formatError === undefined ? undefined : { formatError },
  )
  return (
    <div>
      <span data-testid="busy">{busy ? 'busy' : 'idle'}</span>
      <span data-testid="error">{error ?? 'none'}</span>
      <button
        type="button"
        disabled={busy}
        onClick={() => {
          void run('first')
        }}
      >
        Start
      </button>
      <button
        type="button"
        onClick={() => {
          void run('first')
          void run('second')
        }}
      >
        Double start
      </button>
      <button type="button" onClick={reset}>
        Reset
      </button>
    </div>
  )
}

describe('useAsyncAction', () => {
  it('tracks busy state and blocks concurrent duplicate calls', async () => {
    const user = userEvent.setup()
    const pending = deferred<void>()
    const action = vi.fn((_value: string) => pending.promise)
    render(<AsyncActionHarness action={action} />)
    const start = screen.getByRole('button', { name: 'Start' })
    await user.click(start)
    expect(screen.getByTestId('busy')).toHaveTextContent('busy')
    expect(start).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Double start' }))
    expect(action).toHaveBeenCalledTimes(1)
    expect(action).toHaveBeenCalledWith('first')
    await act(async () => {
      pending.resolve(undefined)
      await Promise.resolve()
    })
    await waitFor(() => expect(screen.getByTestId('busy')).toHaveTextContent('idle'))
    expect(screen.getByTestId('error')).toHaveTextContent('none')
    expect(start).toBeEnabled()
  })

  it('formats errors, clears them on reset, and clears them when a new call starts', async () => {
    const user = userEvent.setup()
    let fail = true
    const second = deferred<void>()
    const action = vi.fn((_value: string) => {
      if (fail) return Promise.reject(new Error('boom'))
      return second.promise
    })
    render(
      <AsyncActionHarness
        action={action}
        formatError={(error) => `Failed: ${error instanceof Error ? error.message : String(error)}`}
      />,
    )
    await user.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => expect(screen.getByTestId('error')).toHaveTextContent('Failed: boom'))
    expect(screen.getByTestId('busy')).toHaveTextContent('idle')
    expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    await user.click(screen.getByRole('button', { name: 'Reset' }))
    expect(screen.getByTestId('error')).toHaveTextContent('none')
    fail = false
    await user.click(screen.getByRole('button', { name: 'Start' }))
    expect(screen.getByTestId('error')).toHaveTextContent('none')
    expect(screen.getByTestId('busy')).toHaveTextContent('busy')
    await act(async () => {
      second.resolve(undefined)
      await Promise.resolve()
    })
    await waitFor(() => expect(screen.getByTestId('busy')).toHaveTextContent('idle'))
  })

  it('ignores stale results after reset so an old call cannot clear a newer call', async () => {
    const user = userEvent.setup()
    const calls: Deferred<void>[] = []
    const action = vi.fn((_value: string) => {
      const next = deferred<void>()
      calls.push(next)
      return next.promise
    })
    render(<AsyncActionHarness action={action} />)
    await user.click(screen.getByRole('button', { name: 'Start' }))
    expect(screen.getByTestId('busy')).toHaveTextContent('busy')
    await user.click(screen.getByRole('button', { name: 'Reset' }))
    expect(screen.getByTestId('busy')).toHaveTextContent('idle')
    await user.click(screen.getByRole('button', { name: 'Start' }))
    expect(action).toHaveBeenCalledTimes(2)
    expect(screen.getByTestId('busy')).toHaveTextContent('busy')
    await act(async () => {
      calls[0]?.resolve(undefined)
      await Promise.resolve()
    })
    expect(screen.getByTestId('busy')).toHaveTextContent('busy')
    expect(screen.getByTestId('error')).toHaveTextContent('none')
    await act(async () => {
      calls[1]?.resolve(undefined)
      await Promise.resolve()
    })
    await waitFor(() => expect(screen.getByTestId('busy')).toHaveTextContent('idle'))
  })

  it('ignores a late rejection after reset', async () => {
    const user = userEvent.setup()
    const pending = deferred<void>()
    const action = vi.fn((_value: string) => pending.promise)
    render(<AsyncActionHarness action={action} />)
    await user.click(screen.getByRole('button', { name: 'Start' }))
    await user.click(screen.getByRole('button', { name: 'Reset' }))
    await act(async () => {
      pending.reject(new Error('late failure'))
      await Promise.resolve()
    })
    expect(screen.getByTestId('busy')).toHaveTextContent('idle')
    expect(screen.getByTestId('error')).toHaveTextContent('none')
  })

  it('does not update state or report errors after unmount', async () => {
    const user = userEvent.setup()
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const pending = deferred<void>()
    const action = vi.fn((_value: string) => pending.promise)
    const { unmount } = render(<AsyncActionHarness action={action} />)
    await user.click(screen.getByRole('button', { name: 'Start' }))
    expect(screen.getByTestId('busy')).toHaveTextContent('busy')
    unmount()
    await act(async () => {
      pending.reject(new Error('late failure'))
      await Promise.resolve()
    })
    expect(action).toHaveBeenCalledTimes(1)
    expect(consoleError).not.toHaveBeenCalled()
    expect(consoleWarn).not.toHaveBeenCalled()
  })
})

describe('styles', () => {
  it('renders one scoped style element in place and removes it on unmount without touching document.head', () => {
    const headStyles = document.head.querySelectorAll('style').length
    const { container, unmount } = render(
      <div data-testid="style-parent">
        <StyleSheet />
      </div>,
    )
    const style = container.querySelector('style[data-war-style]')
    expect(style).not.toBeNull()
    expect(style).toHaveAttribute('data-war-style', STYLE_SCOPE)
    expect(style?.textContent).toBe(UI_STYLES)
    expect(document.head.querySelectorAll('style').length).toBe(headStyles)
    unmount()
    expect(document.querySelector('style[data-war-style]')).toBeNull()
  })

  it('uses only war- scoped selectors and covers the shared primitives', () => {
    expect(STYLE_PREFIX).toBe('war-')
    for (const selector of [
      '.war-btn',
      '.war-btn-primary',
      '.war-btn-secondary',
      '.war-backdrop',
      '.war-modal',
      '.war-checkbox',
      '.war-toast',
      '.war-permission',
      '.war-trigger',
      '.war-menu',
      '.war-menu-item',
    ]) {
      expect(UI_STYLES).toContain(selector)
    }
    expect(UI_STYLES).not.toMatch(/(^|\n)\s*(?:body|html|:root|\*)\s*[{,]/)
    const ruleLines = UI_STYLES
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.includes('{'))
    expect(ruleLines.length).toBeGreaterThan(0)
    for (const line of ruleLines) expect(line).toContain('.war-')
  })
})

describe('PermissionControl catalog and presentation', () => {
  it('shows loading, then renders native, official auto and own presets in host order', async () => {
    const user = userEvent.setup()
    const first = deferred<PermissionCatalog>()
    const fake = makePermissionPort({ list: () => first.promise })
    renderControl({ permissionClient: fake.port, currentValue: 'workspace-write' })
    const trigger = screen.getByRole('button', { name: 'Permission mode: Workspace write' })
    expect(trigger).toHaveAttribute('aria-haspopup', 'menu')
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(fake.list).toHaveBeenCalledTimes(1)

    await user.click(trigger)
    expect(screen.getByRole('menu', { name: 'Permission mode' })).toBeInTheDocument()
    expect(screen.getByText('Loading permission options…')).toBeInTheDocument()
    expect(trigger).toHaveAttribute('aria-expanded', 'true')

    await act(async () => {
      first.resolve(makeCatalog())
    })
    const items = await screen.findAllByRole('menuitemradio')
    expect(
      items.map((item) => item.querySelector('.war-menu-label')?.textContent),
    ).toEqual([
      'Read only',
      'Workspace write',
      'Auto review',
      'Auto review (workspace)',
      'Full access',
      'Custom host preset',
    ])
    expect(items[0]).toHaveTextContent('Host read-only copy')
    expect(items[0]).not.toHaveTextContent('Host read only')
    expect(items[2]).toHaveTextContent('EXP')
    expect(items[2]).toHaveTextContent('Experimental same-model auto review without a sandbox.')
    expect(items[2]?.querySelector('[data-war-icon="shield"]')).not.toBeNull()
    expect(items[3]).toHaveTextContent(
      'Runs in the workspace sandbox with an independent read-only reviewer.',
    )
    expect(items[3]).not.toHaveTextContent('Host workspace preset')
    expect(items[3]?.querySelector('[data-war-icon="shield"]')).not.toBeNull()
    expect(items[4]?.querySelector('[data-war-icon="full-access"]')).not.toBeNull()
    expect(items[5]).toHaveTextContent('Custom host copy')
    expect(items[5]?.querySelector('[data-war-icon="none"]')).not.toBeNull()

    expect(items[1]).toHaveAttribute('aria-checked', 'true')
    expect(items[1]).toHaveAttribute('aria-current', 'true')
    expect(items[1]).toHaveClass('is-selected')
    expect(items[1]?.querySelector('.war-menu-check')).not.toBeNull()
    for (const index of [0, 2, 3, 4, 5]) {
      expect(items[index]).toHaveAttribute('aria-checked', 'false')
      expect(items[index]).not.toHaveAttribute('aria-current')
      expect(items[index]?.querySelector('.war-menu-check')).toBeNull()
    }
    expect(trigger).toHaveTextContent('Workspace write')
    expect(trigger).toHaveAttribute('title', 'Host workspace-write copy')
    expect(trigger.querySelector('[data-war-icon="workspace-write"]')).not.toBeNull()
    await waitFor(() => expect(items[1]).toHaveFocus())
  })

  it('shows the localized shield label and description for the own preset on the trigger', () => {
    const fake = makePermissionPort()
    renderControl({ permissionClient: fake.port, currentValue: PRESET_KEY })
    const trigger = screen.getByRole('button', { name: 'Permission mode: Auto review (workspace)' })
    expect(trigger.querySelector('[data-war-icon="shield"]')).not.toBeNull()
    expect(trigger).toHaveAttribute(
      'title',
      'Runs in the workspace sandbox with an independent read-only reviewer.',
    )
    expect(trigger).not.toHaveTextContent('Host workspace preset')
  })

  it('shows an error with a working retry button when loading fails', async () => {
    const user = userEvent.setup()
    const first = deferred<PermissionCatalog>()
    const second = deferred<PermissionCatalog>()
    let attempt = 0
    const list = vi.fn(() => {
      attempt += 1
      return attempt === 1 ? first.promise : second.promise
    })
    const fake = makePermissionPort({ list })
    renderControl({ permissionClient: fake.port })
    const trigger = screen.getByRole('button', { name: 'Permission mode: Read only' })
    await user.click(trigger)
    expect(screen.getByText('Loading permission options…')).toBeInTheDocument()
    await act(async () => {
      first.reject(new Error('network down'))
    })
    expect(
      await screen.findByText('Could not load permission options: network down'),
    ).toBeInTheDocument()
    const retry = screen.getByRole('button', { name: 'Retry' })
    await user.click(retry)
    expect(fake.list).toHaveBeenCalledTimes(2)
    expect(screen.getByText('Loading permission options…')).toBeInTheDocument()
    await act(async () => {
      second.resolve(makeCatalog())
    })
    expect(
      await screen.findByRole('menuitemradio', { name: /Read only/ }),
    ).toBeInTheDocument()
    expect(screen.queryByText(/Could not load permission options/)).not.toBeInTheDocument()
  })

  it('renders an empty state for an empty catalog and flags a malformed catalog without crashing', async () => {
    const user = userEvent.setup()
    const emptyFake = makePermissionPort({
      list: async () => ({ options: [], defaultOptions: [], defaultPreset: '' }),
    })
    const view = renderControl({ permissionClient: emptyFake.port })
    await user.click(screen.getByRole('button', { name: 'Permission mode: Read only' }))
    expect(await screen.findByText('No permission options available')).toBeInTheDocument()
    expect(screen.queryAllByRole('menuitemradio')).toHaveLength(0)
    view.unmount()

    const invalidFake = makePermissionPort({
      list: async () =>
        ({ options: 'not-an-array' } as unknown as PermissionCatalog),
    })
    renderControl({ permissionClient: invalidFake.port })
    await user.click(screen.getByRole('button', { name: 'Permission mode: Read only' }))
    expect(
      await screen.findByText('The permission option list is invalid.'),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument()
  })

  it('drops malformed option entries while keeping valid ones selectable', async () => {
    const user = userEvent.setup()
    const rawOptions = [
      null,
      { value: '' },
      { value: 'read-only', name: 42, description: 7 },
      { value: 'workspace-write', name: 'Workspace host', description: 'Host workspace copy' },
      { value: 'workspace-write', name: 'Duplicate', description: 'Duplicate copy' },
    ] as unknown as PermissionOption[]
    const fake = makePermissionPort({ list: async () => makeCatalog(rawOptions) })
    renderControl({ permissionClient: fake.port, currentValue: 'read-only' })
    await user.click(screen.getByRole('button', { name: 'Permission mode: Read only' }))
    const items = await screen.findAllByRole('menuitemradio')
    expect(items).toHaveLength(2)
    expect(items[0]).toHaveTextContent('Read only')
    expect(items[0]).not.toHaveTextContent('42')
    expect(items[1]).toHaveTextContent('Workspace write')
    expect(items[1]).toHaveTextContent('Host workspace copy')
  })

  it('keeps an unknown current preset visible using host copy or the raw value', async () => {
    const user = userEvent.setup()
    const options: PermissionOption[] = [
      { value: 'read-only', name: 'Read only host', description: 'Host read only copy' },
      { value: 'third-party-preset', name: 'Third-party host preset', description: 'Third-party host description' },
    ]
    const fake = makePermissionPort({ list: async () => makeCatalog(options) })
    const view = renderControl({ permissionClient: fake.port, currentValue: 'third-party-preset' })
    const trigger = await screen.findByRole('button', {
      name: 'Permission mode: Third-party host preset',
    })
    expect(trigger).toHaveAttribute('title', 'Third-party host description')
    expect(trigger.querySelector('[data-war-icon]')).toBeNull()
    await user.click(trigger)
    const thirdParty = await screen.findByRole('menuitemradio', { name: /Third-party host preset/ })
    expect(thirdParty).toHaveAttribute('aria-checked', 'true')
    expect(thirdParty).toHaveTextContent('Third-party host description')
    view.unmount()

    renderControl({ permissionClient: fake.port, currentValue: 'missing-preset' })
    expect(
      screen.getByRole('button', { name: 'Permission mode: missing-preset' }),
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Permission mode: missing-preset' }))
    const items = await screen.findAllByRole('menuitemradio')
    expect(items.every((item) => item.getAttribute('aria-checked') === 'false')).toBe(true)
  })

  it('disables the trigger until a current permission value is known', () => {
    renderControl({ permissionClient: makePermissionPort().port, currentValue: null })
    expect(screen.getByRole('button', { name: 'Permission mode: —' })).toBeDisabled()
  })

  it('degrades to an unavailable menu state when the permission catalog port is missing', async () => {
    const user = userEvent.setup()
    const locale = createFakeLocale()
    render(
      <ClientServicesProvider services={{ locale }}>
        <PermissionControl sessionId="session-1" currentValue="read-only" />
      </ClientServicesProvider>,
    )
    const trigger = screen.getByRole('button', { name: 'Permission mode: Read only' })
    await user.click(trigger)
    expect(
      await screen.findByText('Permission options are currently unavailable.'),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
  })

  it('reloads the catalog on permission port notifications and unsubscribes on unmount', async () => {
    const user = userEvent.setup()
    const first = deferred<PermissionCatalog>()
    const second = deferred<PermissionCatalog>()
    let call = 0
    const list = vi.fn(() => {
      call += 1
      return call === 1 ? first.promise : second.promise
    })
    const fake = makePermissionPort({ list })
    const view = renderControl({ permissionClient: fake.port, currentValue: 'read-only' })
    await act(async () => {
      first.resolve(
        makeCatalog([
          { value: 'read-only', name: 'Host read only', description: 'Host read only' },
        ]),
      )
    })
    const trigger = screen.getByRole('button', { name: 'Permission mode: Read only' })
    await user.click(trigger)
    expect(await screen.findByRole('menuitemradio', { name: /Read only/ })).toBeInTheDocument()
    expect(
      screen.queryByRole('menuitemradio', { name: /Workspace write/ }),
    ).not.toBeInTheDocument()
    expect(fake.listeners.size).toBe(1)
    await act(async () => {
      fake.emit()
    })
    expect(fake.list).toHaveBeenCalledTimes(2)
    expect(screen.getByText('Loading permission options…')).toBeInTheDocument()
    await act(async () => {
      second.resolve(makeCatalog())
    })
    expect(
      await screen.findByRole('menuitemradio', { name: /Workspace write/ }),
    ).toBeInTheDocument()
    view.unmount()
    expect(fake.listeners.size).toBe(0)
  })

  it('re-renders localized copy when the locale port notifies and unsubscribes on unmount', async () => {
    const locale = createFakeLocale()
    const fake = makePermissionPort({
      list: async () =>
        makeCatalog([
          { value: 'read-only', name: 'Host read only', description: 'Host read-only copy' },
          { value: 'workspace-write', name: 'Host workspace', description: 'Host copy' },
        ]),
    })
    const view = renderControl({
      locale,
      permissionClient: fake.port,
      currentValue: 'workspace-write',
    })
    expect(
      screen.getByRole('button', { name: 'Permission mode: Workspace write' }),
    ).toBeInTheDocument()
    expect(locale.listenerCount()).toBeGreaterThanOrEqual(1)
    await act(async () => {
      locale.setMessages({
        'permission.workspaceWrite': '工作区内修改',
        'permission.modeAria': '权限模式：{name}',
      })
      locale.notify()
    })
    expect(
      screen.getByRole('button', { name: '权限模式：工作区内修改' }),
    ).toBeInTheDocument()
    view.unmount()
    expect(locale.listenerCount()).toBe(0)
  })

  it('ignores a late catalog response after unmount', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const pending = deferred<PermissionCatalog>()
    const fake = makePermissionPort({ list: () => pending.promise })
    const view = renderControl({ permissionClient: fake.port })
    await waitFor(() => expect(fake.list).toHaveBeenCalledTimes(1))
    view.unmount()
    await act(async () => {
      pending.resolve(makeCatalog())
      await Promise.resolve()
    })
    expect(fake.listeners.size).toBe(0)
    expect(consoleError).not.toHaveBeenCalled()
    expect(consoleWarn).not.toHaveBeenCalled()
  })
})

describe('PermissionControl menu operation and switching', () => {
  it('operates the menu from the keyboard, closes on Escape, and restores trigger focus', async () => {
    const user = userEvent.setup()
    const fake = makePermissionPort()
    renderControl({ permissionClient: fake.port, currentValue: 'workspace-write' })
    const trigger = screen.getByRole('button', { name: 'Permission mode: Workspace write' })
    trigger.focus()
    await user.keyboard('{ArrowDown}')
    const menu = await screen.findByRole('menu', { name: 'Permission mode' })
    const items = await within(menu).findAllByRole('menuitemradio')
    await waitFor(() => expect(items[1]).toHaveFocus())
    await user.keyboard('{ArrowDown}')
    expect(items[2]).toHaveFocus()
    await user.keyboard('{ArrowUp}')
    expect(items[1]).toHaveFocus()
    await user.keyboard('{End}')
    expect(items[5]).toHaveFocus()
    await user.keyboard('{Home}')
    expect(items[0]).toHaveFocus()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument())
    expect(trigger).toHaveFocus()
    expect(fake.setPreset).not.toHaveBeenCalled()
  })

  it('closes the menu when its backdrop is pressed without switching', async () => {
    const user = userEvent.setup()
    const fake = makePermissionPort()
    const { container } = renderControl({ permissionClient: fake.port })
    const trigger = screen.getByRole('button', { name: 'Permission mode: Read only' })
    await user.click(trigger)
    const menu = await screen.findByRole('menu', { name: 'Permission mode' })
    const backdrop = menu.previousElementSibling
    expect(backdrop).toHaveAttribute('data-war-menu-backdrop')
    await user.click(backdrop as HTMLElement)
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument())
    expect(fake.setPreset).not.toHaveBeenCalled()
    expect(container.querySelector('[role="menu"]')).toBeNull()
  })

  it('activates a direct-switch item with Enter and shows busy state', async () => {
    const user = userEvent.setup()
    const pending = deferred<void>()
    const setPreset = vi.fn(() => pending.promise)
    const fake = makePermissionPort({ setPreset })
    renderControl({ permissionClient: fake.port, currentValue: 'workspace-write' })
    const trigger = screen.getByRole('button', { name: 'Permission mode: Workspace write' })
    await user.click(trigger)
    const readOnly = await screen.findByRole('menuitemradio', { name: /Read only/ })
    readOnly.focus()
    await user.keyboard('{Enter}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(setPreset).toHaveBeenCalledTimes(1)
    expect(setPreset).toHaveBeenCalledWith('session-1', 'read-only')
    expect(trigger).toBeDisabled()
    expect(trigger).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByText('Switching permission…')).toBeInTheDocument()
    await act(async () => {
      pending.resolve(undefined)
    })
    await waitFor(() => expect(trigger).toBeEnabled())
    expect(trigger).not.toHaveAttribute('aria-busy')
    await waitFor(() => expect(trigger).toHaveFocus())
  })

  it('does not switch when the current option is chosen', async () => {
    const user = userEvent.setup()
    const fake = makePermissionPort()
    renderControl({ permissionClient: fake.port, currentValue: 'workspace-write' })
    const trigger = screen.getByRole('button', { name: 'Permission mode: Workspace write' })
    await user.click(trigger)
    const current = await screen.findByRole('menuitemradio', { name: /Workspace write/ })
    await user.click(current)
    expect(fake.setPreset).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
  })

  it('switches directly to official auto, disables trailing actions while busy, and ignores duplicate activation', async () => {
    const user = userEvent.setup()
    const pending = deferred<void>()
    const setPreset = vi.fn(() => pending.promise)
    const fake = makePermissionPort({ setPreset })
    renderControl({
      permissionClient: fake.port,
      currentValue: 'read-only',
      trailing: (state) => (
        <button
          type="button"
          data-testid="trailing-action"
          disabled={state.disabled}
          data-busy={state.busy ? 'true' : 'false'}
          data-confirming={state.confirming ? 'true' : 'false'}
        >
          Approval history
        </button>
      ),
    })
    const trailing = screen.getByRole('button', { name: 'Approval history' })
    expect(trailing).toBeEnabled()
    expect(trailing).toHaveAttribute('data-busy', 'false')
    expect(trailing).toHaveAttribute('data-confirming', 'false')
    const trigger = screen.getByRole('button', { name: 'Permission mode: Read only' })
    expect(trigger.nextElementSibling).toBe(trailing)
    await user.click(trigger)
    const auto = await screen.findByRole('menuitemradio', { name: /Auto review EXP/ })
    await user.click(auto)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(setPreset).toHaveBeenCalledTimes(1)
    expect(setPreset).toHaveBeenCalledWith('session-1', 'auto')
    expect(trailing).toBeDisabled()
    expect(trailing).toHaveAttribute('data-busy', 'true')
    expect(trigger).toBeDisabled()
    expect(trigger).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByText('Switching permission…')).toBeInTheDocument()
    fireEvent.click(auto)
    await act(async () => {
      pending.resolve(undefined)
    })
    await waitFor(() => expect(trailing).toBeEnabled())
    expect(trailing).toHaveAttribute('data-busy', 'false')
    expect(setPreset).toHaveBeenCalledTimes(1)
    expect(trigger).toHaveTextContent('Read only')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    await waitFor(() => expect(trigger).toHaveFocus())
  })

  it('uses an injected switch callback instead of the port setPreset when provided', async () => {
    const user = userEvent.setup()
    const onSwitchPreset = vi.fn(async () => {})
    const fake = makePermissionPort()
    renderControl({
      permissionClient: fake.port,
      currentValue: 'read-only',
      onSwitchPreset,
    })
    await user.click(screen.getByRole('button', { name: 'Permission mode: Read only' }))
    await user.click(await screen.findByRole('menuitemradio', { name: /Workspace write/ }))
    await waitFor(() => expect(onSwitchPreset).toHaveBeenCalledWith('workspace-write'))
    expect(onSwitchPreset).toHaveBeenCalledTimes(1)
    expect(fake.setPreset).not.toHaveBeenCalled()
  })

  it('shows a localized alert when a direct switch fails and clears it on the next attempt', async () => {
    const user = userEvent.setup()
    let fail = true
    const setPreset = vi.fn(async (_sessionId: string, _preset: string) => {
      if (fail) throw new Error('host rejected')
    })
    const fake = makePermissionPort({ setPreset })
    renderControl({ permissionClient: fake.port, currentValue: 'read-only' })
    const trigger = screen.getByRole('button', { name: 'Permission mode: Read only' })
    await user.click(trigger)
    await user.click(await screen.findByRole('menuitemradio', { name: /Workspace write/ }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Permission switch failed: host rejected')
    expect(trigger).toBeEnabled()
    expect(trigger).toHaveTextContent('Read only')
    await waitFor(() => expect(trigger).toHaveFocus())
    fail = false
    await user.click(trigger)
    await user.click(await screen.findByRole('menuitemradio', { name: /Workspace write/ }))
    await waitFor(() => expect(setPreset).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(trigger).toBeEnabled())
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('does not update or throw when a pending switch settles after unmount', async () => {
    const user = userEvent.setup()
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const pending = deferred<void>()
    const setPreset = vi.fn(() => pending.promise)
    const fake = makePermissionPort({ setPreset })
    const view = renderControl({ permissionClient: fake.port, currentValue: 'read-only' })
    const trigger = screen.getByRole('button', { name: 'Permission mode: Read only' })
    await user.click(trigger)
    await user.click(await screen.findByRole('menuitemradio', { name: /Workspace write/ }))
    expect(setPreset).toHaveBeenCalledTimes(1)
    view.unmount()
    await act(async () => {
      pending.reject(new Error('late failure'))
      await Promise.resolve()
    })
    expect(setPreset).toHaveBeenCalledTimes(1)
    expect(consoleError).not.toHaveBeenCalled()
    expect(consoleWarn).not.toHaveBeenCalled()
    expect(fake.listeners.size).toBe(0)
  })

  it('disables the trigger and closes an open confirmation when locked', async () => {
    const user = userEvent.setup()
    const locale = createFakeLocale()
    const fake = makePermissionPort()
    const ui = makeUi(null)
    function LockedHarness({ locked }: { readonly locked: boolean }): ReactElement {
      return (
        <ClientServicesProvider services={{ locale, ui, permissionClient: fake.port }}>
          <PermissionControl
            sessionId="session-1"
            currentValue="read-only"
            locked={locked}
            trailing={(state) => (
              <button type="button" disabled={state.disabled}>
                History slot
              </button>
            )}
          />
        </ClientServicesProvider>
      )
    }
    const { rerender } = render(<LockedHarness locked={false} />)
    const trigger = screen.getByRole('button', { name: 'Permission mode: Read only' })
    await user.click(trigger)
    await user.click(await screen.findByRole('menuitemradio', { name: /Auto review \(workspace\)/ }))
    expect(
      await screen.findByRole('dialog', { name: 'Enable Auto review (workspace)?' }),
    ).toBeInTheDocument()
    rerender(<LockedHarness locked />)
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(trigger).toBeDisabled()
    expect(screen.getByRole('button', { name: 'History slot' })).toBeDisabled()
    expect(fake.setPreset).not.toHaveBeenCalled()
  })
})

describe('PermissionControl session safety and focus restoration', () => {
  it('cancels a pending confirmation when the session changes and never switches the new session', async () => {
    const user = userEvent.setup()
    const setPreset = vi.fn(async () => {})
    const fake = makePermissionPort({ setPreset })
    const view = renderSessionControl(fake)
    await user.click(screen.getByRole('button', { name: 'Permission mode: Read only' }))
    await user.click(
      await screen.findByRole('menuitemradio', { name: /Auto review \(workspace\)/ }),
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Enable Auto review (workspace)?',
    })
    await user.click(
      within(dialog).getByRole('checkbox', {
        name: 'I understand the workspace auto review risks',
      }),
    )
    view.setSession('session-2')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(setPreset).not.toHaveBeenCalled()

    const trigger = screen.getByRole('button', { name: 'Permission mode: Read only' })
    await user.click(trigger)
    await user.click(
      await screen.findByRole('menuitemradio', { name: /Auto review \(workspace\)/ }),
    )
    const nextDialog = await screen.findByRole('dialog', {
      name: 'Enable Auto review (workspace)?',
    })
    await user.click(
      within(nextDialog).getByRole('checkbox', {
        name: 'I understand the workspace auto review risks',
      }),
    )
    await user.click(
      within(nextDialog).getByRole('button', {
        name: 'Enable Auto review (workspace)',
      }),
    )
    await waitFor(() => expect(setPreset).toHaveBeenCalledTimes(1))
    expect(setPreset).toHaveBeenCalledWith('session-2', PRESET_KEY)
  })

  it('ignores a stale failure from the old session while a new session switch is pending', async () => {
    const user = userEvent.setup()
    const first = deferred<void>()
    const second = deferred<void>()
    let call = 0
    const setPreset = vi.fn((_sessionId: string, _preset: string) => {
      call += 1
      return call === 1 ? first.promise : second.promise
    })
    const fake = makePermissionPort({ setPreset })
    const view = renderSessionControl(fake)
    const getTrigger = () =>
      screen.getByRole('button', { name: 'Permission mode: Read only' })
    await user.click(getTrigger())
    await user.click(await screen.findByRole('menuitemradio', { name: /Workspace write/ }))
    expect(setPreset).toHaveBeenCalledTimes(1)
    expect(setPreset).toHaveBeenCalledWith('session-1', 'workspace-write')
    expect(getTrigger()).toBeDisabled()

    view.setSession('session-2')
    await waitFor(() => expect(getTrigger()).toBeEnabled())
    await user.click(getTrigger())
    await user.click(await screen.findByRole('menuitemradio', { name: /Workspace write/ }))
    expect(setPreset).toHaveBeenCalledTimes(2)
    expect(setPreset).toHaveBeenLastCalledWith('session-2', 'workspace-write')
    expect(getTrigger()).toBeDisabled()

    await act(async () => {
      first.reject(new Error('stale failure'))
      await Promise.resolve()
    })
    expect(getTrigger()).toBeDisabled()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()

    await act(async () => {
      second.resolve(undefined)
      await Promise.resolve()
    })
    await waitFor(() => expect(getTrigger()).toBeEnabled())
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('keeps a new session switch busy when the old session switch resolves late', async () => {
    const user = userEvent.setup()
    const first = deferred<void>()
    const second = deferred<void>()
    let call = 0
    const setPreset = vi.fn(() => {
      call += 1
      return call === 1 ? first.promise : second.promise
    })
    const fake = makePermissionPort({ setPreset })
    const view = renderSessionControl(fake)
    const getTrigger = () =>
      screen.getByRole('button', { name: 'Permission mode: Read only' })
    await user.click(getTrigger())
    await user.click(await screen.findByRole('menuitemradio', { name: /Workspace write/ }))
    view.setSession('session-2')
    await waitFor(() => expect(getTrigger()).toBeEnabled())
    await user.click(getTrigger())
    await user.click(await screen.findByRole('menuitemradio', { name: /Workspace write/ }))
    expect(getTrigger()).toBeDisabled()

    await act(async () => {
      first.resolve(undefined)
      await Promise.resolve()
    })
    expect(getTrigger()).toBeDisabled()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()

    await act(async () => {
      second.resolve(undefined)
      await Promise.resolve()
    })
    await waitFor(() => expect(getTrigger()).toBeEnabled())
  })

  it('does not steal focus when the user moved focus to another control while a switch was pending', async () => {
    const user = userEvent.setup()
    const pending = deferred<void>()
    const setPreset = vi.fn(() => pending.promise)
    const fake = makePermissionPort({ setPreset })
    const locale = createFakeLocale()
    const ui = makeUi(null)
    render(
      <ClientServicesProvider services={{ locale, ui, permissionClient: fake.port }}>
        <PermissionControl sessionId="session-1" currentValue="read-only" />
        <button type="button">Other control</button>
      </ClientServicesProvider>,
    )
    const trigger = screen.getByRole('button', { name: 'Permission mode: Read only' })
    await user.click(trigger)
    await user.click(await screen.findByRole('menuitemradio', { name: /Workspace write/ }))
    expect(trigger).toBeDisabled()
    const other = screen.getByRole('button', { name: 'Other control' })
    await user.click(other)
    expect(other).toHaveFocus()
    await act(async () => {
      pending.resolve(undefined)
    })
    await waitFor(() => expect(trigger).toBeEnabled())
    expect(other).toHaveFocus()
  })
})

describe('PermissionControl risk confirmations', () => {
  it('requires acknowledgement for the workspace preset, supports cancel/Escape/backdrop, then submits once', async () => {
    const user = userEvent.setup()
    const pending = deferred<void>()
    const setPreset = vi.fn(() => pending.promise)
    const fake = makePermissionPort({ setPreset })
    renderControl({ permissionClient: fake.port, currentValue: 'read-only' })
    const trigger = screen.getByRole('button', { name: 'Permission mode: Read only' })

    // 第一次：Escape 取消
    await user.click(trigger)
    await user.click(
      await screen.findByRole('menuitemradio', { name: /Auto review \(workspace\)/ }),
    )
    let dialog = await screen.findByRole('dialog', {
      name: 'Enable Auto review (workspace)?',
    })
    expect(dialog).toHaveAttribute('aria-describedby')
    expect(
      screen.getByText(
        'Auto review (workspace) can falsely allow or deny calls and uses extra tokens.',
      ),
    ).toBeInTheDocument()
    expect(setPreset).not.toHaveBeenCalled()
    const acknowledge = screen.getByRole('checkbox', {
      name: 'I understand the workspace auto review risks',
    })
    expect(acknowledge).toHaveFocus()
    expect(
      screen.getByRole('button', { name: 'Enable Auto review (workspace)' }),
    ).toBeDisabled()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(setPreset).not.toHaveBeenCalled()
    expect(trigger).toHaveFocus()

    // 第二次：勾选后取消
    await user.click(trigger)
    await user.click(
      await screen.findByRole('menuitemradio', { name: /Auto review \(workspace\)/ }),
    )
    dialog = await screen.findByRole('dialog', { name: 'Enable Auto review (workspace)?' })
    const ack2 = within(dialog).getByRole('checkbox', {
      name: 'I understand the workspace auto review risks',
    })
    await user.click(ack2)
    expect(
      within(dialog).getByRole('button', { name: 'Enable Auto review (workspace)' }),
    ).toBeEnabled()
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(setPreset).not.toHaveBeenCalled()
    expect(trigger).toHaveFocus()

    // 第三次：遮罩取消
    await user.click(trigger)
    await user.click(
      await screen.findByRole('menuitemradio', { name: /Auto review \(workspace\)/ }),
    )
    dialog = await screen.findByRole('dialog', { name: 'Enable Auto review (workspace)?' })
    await user.click(dialog.parentElement as HTMLElement)
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(setPreset).not.toHaveBeenCalled()

    // 第四次：勾选并确认，只调用一次且显示忙碌
    await user.click(trigger)
    await user.click(
      await screen.findByRole('menuitemradio', { name: /Auto review \(workspace\)/ }),
    )
    dialog = await screen.findByRole('dialog', { name: 'Enable Auto review (workspace)?' })
    await user.click(
      within(dialog).getByRole('checkbox', {
        name: 'I understand the workspace auto review risks',
      }),
    )
    const enable = within(dialog).getByRole('button', {
      name: 'Enable Auto review (workspace)',
    })
    await user.click(enable)
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(setPreset).toHaveBeenCalledTimes(1)
    expect(setPreset).toHaveBeenCalledWith('session-1', PRESET_KEY)
    expect(trigger).toBeDisabled()
    expect(screen.getByText('Switching permission…')).toBeInTheDocument()
    await act(async () => {
      pending.resolve(undefined)
    })
    await waitFor(() => expect(trigger).toBeEnabled())
    expect(setPreset).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    await waitFor(() => expect(trigger).toHaveFocus())
  })

  it('confirms full access with its own copy and calls setPreset only after acknowledgement', async () => {
    const user = userEvent.setup()
    const setPreset = vi.fn(async () => {})
    const fake = makePermissionPort({ setPreset })
    renderControl({ permissionClient: fake.port, currentValue: 'workspace-write' })
    const trigger = screen.getByRole('button', { name: 'Permission mode: Workspace write' })
    await user.click(trigger)
    await user.click(await screen.findByRole('menuitemradio', { name: /Full access/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Enable full access?' })
    expect(setPreset).not.toHaveBeenCalled()
    expect(
      within(dialog).getByText('Full access lets tools bypass the workspace sandbox.'),
    ).toBeInTheDocument()
    expect(dialog).toHaveAttribute('aria-describedby')
    const enable = within(dialog).getByRole('button', { name: 'Enable full access' })
    expect(enable).toBeDisabled()
    await user.click(
      within(dialog).getByRole('checkbox', {
        name: 'I understand that full access bypasses the sandbox',
      }),
    )
    expect(enable).toBeEnabled()
    await user.click(enable)
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(setPreset).toHaveBeenCalledTimes(1))
    expect(setPreset).toHaveBeenCalledWith('session-1', 'danger-full-access')
    await waitFor(() => expect(trigger).toBeEnabled())
    await waitFor(() => expect(trigger).toHaveFocus())
  })

  it('reports a failed confirmed switch safely and allows a later retry', async () => {
    const user = userEvent.setup()
    let fail = true
    const setPreset = vi.fn(async (_sessionId: string, _preset: string) => {
      if (fail) throw new Error('approval service down')
    })
    const fake = makePermissionPort({ setPreset })
    renderControl({ permissionClient: fake.port, currentValue: 'read-only' })
    const trigger = screen.getByRole('button', { name: 'Permission mode: Read only' })
    await user.click(trigger)
    await user.click(
      await screen.findByRole('menuitemradio', { name: /Auto review \(workspace\)/ }),
    )
    let dialog = await screen.findByRole('dialog', {
      name: 'Enable Auto review (workspace)?',
    })
    await user.click(
      within(dialog).getByRole('checkbox', {
        name: 'I understand the workspace auto review risks',
      }),
    )
    await user.click(
      within(dialog).getByRole('button', { name: 'Enable Auto review (workspace)' }),
    )
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Permission switch failed: approval service down')
    expect(trigger).toBeEnabled()
    expect(setPreset).toHaveBeenCalledTimes(1)
    expect(setPreset).toHaveBeenCalledWith('session-1', PRESET_KEY)
    await waitFor(() => expect(trigger).toHaveFocus())
    fail = false
    await user.click(trigger)
    await user.click(
      await screen.findByRole('menuitemradio', { name: /Auto review \(workspace\)/ }),
    )
    dialog = await screen.findByRole('dialog', { name: 'Enable Auto review (workspace)?' })
    await user.click(
      within(dialog).getByRole('checkbox', {
        name: 'I understand the workspace auto review risks',
      }),
    )
    await user.click(
      within(dialog).getByRole('button', { name: 'Enable Auto review (workspace)' }),
    )
    await waitFor(() => expect(setPreset).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(trigger).toBeEnabled())
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('keeps PresetDialog open and disables all actions while busy', async () => {
    const user = userEvent.setup()
    const onCancel = vi.fn()
    const onConfirm = vi.fn()
    render(
      <PresetDialog
        open
        kind="full"
        busy
        locale={createFakeLocale()}
        onCancel={onCancel}
        onConfirm={onConfirm}
      />,
    )
    const dialog = screen.getByRole('dialog', { name: 'Enable full access?' })
    expect(
      within(dialog).getByRole('checkbox', {
        name: 'I understand that full access bypasses the sandbox',
      }),
    ).toBeDisabled()
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeDisabled()
    expect(within(dialog).getByRole('button', { name: 'Enable full access' })).toBeDisabled()
    expect(dialog).toHaveFocus()
    await user.keyboard('{Escape}')
    await user.click(dialog.parentElement as HTMLElement)
    expect(onCancel).not.toHaveBeenCalled()
    expect(onConfirm).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })
})

describe('PermissionControl portal and style placement', () => {
  it('portals menu, confirmation and error toast into the injected host while keeping its style in place', async () => {
    const user = userEvent.setup()
    const host = appendHost()
    const ui = makeUi(host)
    const setPreset = vi.fn(async () => {
      throw new Error('rejected')
    })
    const fake = makePermissionPort({ setPreset })
    const { container } = renderControl({
      permissionClient: fake.port,
      currentValue: 'read-only',
      ui,
    })
    const style = container.querySelector('style[data-war-style]')
    expect(style).not.toBeNull()
    expect(style?.textContent).toContain('.war-menu')
    expect(host.querySelector('style[data-war-style]')).toBeNull()
    const trigger = screen.getByRole('button', { name: 'Permission mode: Read only' })
    await user.click(trigger)
    const menu = await screen.findByRole('menu', { name: 'Permission mode' })
    expect(menu.parentElement).toBe(host)
    expect(menu.parentElement).not.toBe(document.body)
    await user.click(
      await screen.findByRole('menuitemradio', { name: /Auto review \(workspace\)/ }),
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Enable Auto review (workspace)?',
    })
    expect(dialog.parentElement?.parentElement).toBe(host)
    await user.click(
      within(dialog).getByRole('checkbox', {
        name: 'I understand the workspace auto review risks',
      }),
    )
    await user.click(
      within(dialog).getByRole('button', { name: 'Enable Auto review (workspace)' }),
    )
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Permission switch failed: rejected')
    expect(alert.parentElement).toBe(host)
    expect(container.querySelector('style[data-war-style]')).not.toBeNull()
  })

  it('degrades menu and confirmation inline when no portal host is available', async () => {
    const user = userEvent.setup()
    const fake = makePermissionPort()
    const { container } = renderControl({
      permissionClient: fake.port,
      currentValue: 'read-only',
      ui: makeUi(null),
    })
    await user.click(screen.getByRole('button', { name: 'Permission mode: Read only' }))
    const menu = await screen.findByRole('menu')
    expect(container.contains(menu)).toBe(true)
    expect(Array.from(document.body.children).includes(menu)).toBe(false)
    await user.click(
      await screen.findByRole('menuitemradio', { name: /Auto review \(workspace\)/ }),
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Enable Auto review (workspace)?',
    })
    expect(container.contains(dialog)).toBe(true)
    expect(Array.from(document.body.children).includes(dialog)).toBe(false)
  })

  it('moves an open menu and confirmation to a new UiPort host when the injected host changes', async () => {
    const user = userEvent.setup()
    const hostA = appendHost()
    const hostB = appendHost()
    const mutable = makeMutableUi(hostA)
    const fake = makePermissionPort()
    const locale = createFakeLocale()
    render(
      <ClientServicesProvider services={{ locale, ui: mutable.ui, permissionClient: fake.port }}>
        <PermissionControl sessionId="session-1" currentValue="read-only" />
      </ClientServicesProvider>,
    )
    await user.click(screen.getByRole('button', { name: 'Permission mode: Read only' }))
    expect(screen.getByRole('menu', { name: 'Permission mode' }).parentElement).toBe(hostA)
    await act(async () => {
      mutable.setHost(hostB)
    })
    expect(screen.getByRole('menu', { name: 'Permission mode' }).parentElement).toBe(hostB)
    expect(hostA).toBeEmptyDOMElement()

    await user.click(
      screen.getByRole('menuitemradio', { name: /Auto review \(workspace\)/ }),
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Enable Auto review (workspace)?',
    })
    expect(dialog.parentElement?.parentElement).toBe(hostB)
    await act(async () => {
      mutable.setHost(hostA)
    })
    expect(
      screen.getByRole('dialog', { name: 'Enable Auto review (workspace)?' }).parentElement
        ?.parentElement,
    ).toBe(hostA)
    expect(hostB).toBeEmptyDOMElement()
  })
})
