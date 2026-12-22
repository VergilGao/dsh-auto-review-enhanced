// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULTS,
  SETTINGS_LIMITS,
  type Settings,
} from '../../src/shared/settings'
import type {
  LocaleParams,
  LocalePort,
  ModelCatalog,
  ModelCatalogPort,
  SettingsFormPort,
  SettingsFormSnapshot,
  SettingsMutationResult,
} from '../../src/client/ports'
import { ClientServicesProvider } from '../../src/client/services'
import {
  SettingsPage,
  type SettingsPageProps,
} from '../../src/client/features/settings/settings-page'

// 测试字典：覆盖设置页使用的全部 locale key；生产字典由 Task 18 提供。
const BASE_MESSAGES: Readonly<Record<string, string>> = {
  'settings.intro':
    'Applies only to sessions using Auto review (workspace). Ordinary workspace writes stay in the native sandbox.',
  'settings.loading': 'Loading settings…',
  'settings.unavailable': 'This configuration is currently unavailable.',
  'settings.readOnly': 'Configuration is read-only.',
  'settings.save': 'Save settings',
  'settings.saving': 'Saving…',
  'settings.saved': 'Saved; new reviews use these settings immediately.',
  'settings.noChanges': 'No changes to save.',
  'settings.saveFailed': 'Could not save. Check the configuration or try again.',
  'settings.conflict.message':
    'Configuration changed elsewhere; your draft was kept. Load the latest settings before continuing.',
  'settings.conflict.loadLatest': 'Load latest settings',
  'settings.conflict.saveFailed':
    'Could not save: configuration changed elsewhere and your draft was kept. Load the latest settings and try again.',
  'settings.conflict.loaded': 'Loaded the latest settings; unsaved draft edits were discarded.',

  'settings.reviewer.title': 'Reviewer model',
  'settings.reviewer.description':
    'Use a separate reviewer model or follow the current model. If the selected route is incomplete or unavailable, calls are not auto-reviewed and go to human approval.',
  'settings.reviewer.loading': 'Loading model catalog…',
  'settings.reviewer.loadFailed': 'Could not load model catalog: {message}',
  'settings.reviewer.retry': 'Retry loading',
  'settings.reviewer.noProvider': 'Choose a provider first',
  'settings.reviewer.noModels': 'No models available for this provider',
  'settings.reviewer.none': 'Not selected (human approval)',
  'settings.reviewer.chooseModel': 'Choose a model',
  'settings.reviewer.chooseProvider': 'Choose a provider',
  'settings.reviewer.unavailable': 'currently unavailable',
  'settings.reviewerRouteMode.label': 'Reviewer model source',
  'settings.reviewerRouteMode.specific': 'Use a separate reviewer model',
  'settings.reviewerRouteMode.follow': 'Same as current model',
  'settings.reviewerRouteMode.followHelp':
    'Uses the current session provider, model, and reasoning effort. Independent reviewer settings are retained and reappear when you switch back to a separate reviewer model.',
  'settings.reviewerProvider.label': 'Provider',
  'settings.reviewerModel.label': 'Model',
  'settings.reviewerReasoningEffort.label': 'Reasoning effort (optional)',
  'settings.reviewerReasoningEffort.default': 'Default (adapter default)',
  'settings.reviewerReasoningEffort.help': 'Leave empty to use the adapter default',

  'settings.evidence.title': 'Evidence bounds',
  'settings.evidence.description':
    'Only recent real user messages and tool-call summaries go to the reviewer; each historical item is marked when truncated.',
  'settings.boundedNote': "The pending call's arguments are always kept complete.",
  'settings.recentUserMessages.label': 'Recent user messages',
  'settings.recentUserMessages.help': '0–20 messages; real user messages only',
  'settings.recentToolCalls.label': 'Recent tool-call summaries',
  'settings.recentToolCalls.help': '0–20 summaries; excludes the pending call',
  'settings.maxUserMessageChars.label': 'User-message character limit',
  'settings.maxUserMessageChars.help': '200–8,000 characters; truncated messages are marked',
  'settings.maxToolCallSummaryChars.label': 'Tool-summary character limit',
  'settings.maxToolCallSummaryChars.help': '100–4,000 characters; truncated summaries are marked',

  'settings.config.title': 'Review configuration',
  'settings.config.description':
    'Configure read-only investigation rounds, timeout, rejection handling, and history retention.',
  'settings.reviewerMaxRounds.label': 'Read-only investigation rounds',
  'settings.reviewerMaxRounds.help':
    'Default 8, range 1–32. Format-correction requests do not consume investigation rounds and share the overall timeout.',
  'settings.reviewerReasonLanguage.label': 'Reviewer rationale language',
  'settings.reviewerReasonLanguage.auto': 'Follow DSH / system language (default)',
  'settings.reviewerReasonLanguage.zh': '简体中文',
  'settings.reviewerReasonLanguage.en': 'English',
  'settings.reviewerReasonLanguage.help':
    'A language suggestion for the rationale. Auto follows the saved DSH locale or system language; choose Simplified Chinese explicitly for a stable Chinese rationale.',

  'settings.reviewerTimeoutMs.label': 'Review timeout (ms)',
  'settings.reviewerTimeoutMs.help':
    '1,000–300,000 ms, including investigation, format correction, and verdict',
  'settings.failurePolicy.label': 'When review fails',
  'settings.failurePolicy.askHuman': 'Ask a human (default)',
  'settings.failurePolicy.deny': 'Reject directly (skip human)',
  'settings.failurePolicy.help':
    'Applies only to failures after review starts; incomplete or unavailable routes always ask a human and are not governed by this policy. Switching presets, changing this configuration, or unloading during review also sends the call to a human.',
  'settings.reviewerDenyPolicy.label': 'When the reviewer denies',
  'settings.reviewerDenyPolicy.deny': 'Reject directly (default)',
  'settings.reviewerDenyPolicy.askHuman': 'Send to human review',
  'settings.reviewerDenyPolicy.help':
    'When the reviewer model denies a call, reject it directly by default. Send to human review lets a human decide whether to allow it. If the human also rejects it, feedback distinguishes a reviewer denial upheld on human review.',

  'settings.historyLimit.label': 'Maximum approval history records per session',
  'settings.historyLimit.help':
    'Default 256, range 1–5,000. The history view shows only the newest records up to the limit. Older stored records are physically pruned on the next history write for that session.',

  'settings.error.integer': 'Must be a whole number.',
  'settings.error.range': 'Must be between {min} and {max}.',
  'settings.error.reviewerPair': 'Choose both provider and model, or leave both empty.',
  'settings.error.invalid': 'Invalid settings value.',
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

function createLocale(overrides: Readonly<Record<string, string>> = {}): FakeLocale {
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

function makeSettings(overrides: Partial<Settings> = {}): Settings {
  return { ...DEFAULTS, ...overrides }
}

function readySnapshot(
  value: Settings,
  revision: number | null = 1,
  writable = true,
): SettingsFormSnapshot {
  return { status: 'ready', value, revision, writable }
}

interface FakeForm {
  readonly port: SettingsFormPort
  readonly mutate: ReturnType<typeof vi.fn<SettingsFormPort['mutate']>>
  current(): SettingsFormSnapshot
  setCurrent(next: SettingsFormSnapshot): void
  emit(next: SettingsFormSnapshot): void
  listenerCount(): number
  unsubscribeCount(): number
  getSnapshotCalls(): number
}

function createFakeForm(initial: SettingsFormSnapshot): FakeForm {
  let snapshot = initial
  const listeners = new Set<() => void>()
  let unsubscriptions = 0
  let getCalls = 0
  const mutate = vi.fn<SettingsFormPort['mutate']>(async () => ({ ok: true }))
  const port: SettingsFormPort = {
    getSnapshot() {
      getCalls += 1
      return snapshot
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        unsubscriptions += 1
        listeners.delete(listener)
      }
    },
    mutate,
  }
  return {
    port,
    mutate,
    current: () => snapshot,
    setCurrent(next) {
      snapshot = next
    },
    emit(next) {
      snapshot = next
      for (const listener of [...listeners]) listener()
    },
    listenerCount: () => listeners.size,
    unsubscribeCount: () => unsubscriptions,
    getSnapshotCalls: () => getCalls,
  }
}

const CATALOG: ModelCatalog = {
  providers: [
    {
      id: 'acme',
      name: 'Acme',
      models: [
        {
          id: 'acme-fast',
          name: 'Acme Fast',
          description: null,
          reasoning: {
            efforts: [
              { id: 'low', name: 'Low', description: null },
              { id: 'high', name: 'High', description: null },
            ],
            defaultEffort: 'low',
          },
        },
        {
          id: 'acme-plain',
          name: 'Acme Plain',
          description: null,
          reasoning: null,
        },
      ],
    },
    {
      id: 'beta',
      name: 'Beta',
      models: [
        {
          id: 'beta-one',
          name: 'Beta One',
          description: null,
          reasoning: {
            efforts: [{ id: 'medium', name: 'Medium', description: null }],
            defaultEffort: null,
          },
        },
      ],
    },
  ],
}

function createCatalog(
  implementation: () => Promise<ModelCatalog> = async () => CATALOG,
): ReturnType<typeof vi.fn<ModelCatalogPort['list']>> {
  return vi.fn<ModelCatalogPort['list']>(implementation)
}

function neverCatalog(): ReturnType<typeof vi.fn<ModelCatalogPort['list']>> {
  return createCatalog(() => new Promise<ModelCatalog>(() => {}))
}

function renderPage(
  props: Partial<SettingsPageProps> = {},
): { readonly locale: FakeLocale } & ReturnType<typeof render> {
  const locale = props.locale !== undefined ? (props.locale as FakeLocale) : createLocale()
  const view = render(<SettingsPage locale={locale} {...props} />)
  return { locale, ...view }
}

function inputByLabel(text: string): HTMLInputElement {
  return screen.getByLabelText(text) as HTMLInputElement
}

function selectByLabel(text: string): HTMLSelectElement {
  return screen.getByLabelText(text) as HTMLSelectElement
}

function visibleSettingsText(container: HTMLElement): string {
  const root = container.querySelector('.war-settings')
  return root === null ? '' : (root.textContent ?? '')
}

async function waitForCatalogReady(): Promise<void> {
  await waitFor(() => {
    const provider = selectByLabel(BASE_MESSAGES['settings.reviewerProvider.label'] as string)
    expect(within(provider).getByRole('option', { name: 'Acme (acme)' })).toBeInTheDocument()
  })
}

const FIELD_LABELS: Readonly<Record<keyof typeof SETTINGS_LIMITS, string>> = {
  recentUserMessages: BASE_MESSAGES['settings.recentUserMessages.label'] as string,
  recentToolCalls: BASE_MESSAGES['settings.recentToolCalls.label'] as string,
  maxUserMessageChars: BASE_MESSAGES['settings.maxUserMessageChars.label'] as string,
  maxToolCallSummaryChars: BASE_MESSAGES['settings.maxToolCallSummaryChars.label'] as string,
  reviewerMaxRounds: BASE_MESSAGES['settings.reviewerMaxRounds.label'] as string,
  reviewerTimeoutMs: BASE_MESSAGES['settings.reviewerTimeoutMs.label'] as string,
  historyLimit: BASE_MESSAGES['settings.historyLimit.label'] as string,
}

afterEach(() => {
  cleanup()
})

describe('SettingsPage states and layout', () => {
  it('shows loading, unavailable and missing-port states without form controls', () => {
    const loading = createFakeForm({
      status: 'loading',
      value: null,
      revision: null,
      writable: false,
    })
    const first = renderPage({ settingsForm: loading.port, modelCatalog: { list: neverCatalog() } })
    expect(screen.getByRole('status')).toHaveTextContent('Loading settings…')
    expect(screen.queryAllByRole('heading', { level: 3 })).toHaveLength(0)
    expect(screen.queryByRole('button', { name: 'Save settings' })).toBeNull()
    first.unmount()

    const unavailable = createFakeForm({
      status: 'unavailable',
      value: null,
      revision: 4,
      writable: false,
    })
    const second = renderPage({
      settingsForm: unavailable.port,
      modelCatalog: { list: neverCatalog() },
    })
    expect(screen.getByRole('status')).toHaveTextContent(
      'This configuration is currently unavailable.',
    )
    expect(screen.queryAllByRole('heading', { level: 3 })).toHaveLength(0)
    expect(screen.queryByRole('button', { name: 'Save settings' })).toBeNull()
    second.unmount()

    renderPage({ modelCatalog: { list: neverCatalog() } })
    expect(screen.getByRole('status')).toHaveTextContent(
      'This configuration is currently unavailable.',
    )
  })

  it('renders a read-only snapshot as disabled fields with read-only status and disabled save', async () => {
    const form = createFakeForm(readySnapshot(makeSettings(), 2, false))
    renderPage({ settingsForm: form.port, modelCatalog: { list: createCatalog() } })
    await waitForCatalogReady()

    const userMessages = inputByLabel(FIELD_LABELS.recentUserMessages)
    expect(userMessages).toBeDisabled()
    expect(userMessages).toHaveValue(DEFAULTS.recentUserMessages)
    expect(selectByLabel(BASE_MESSAGES['settings.reviewerProvider.label'] as string)).toBeDisabled()
    expect(selectByLabel(BASE_MESSAGES['settings.failurePolicy.label'] as string)).toBeDisabled()
    expect(selectByLabel(BASE_MESSAGES['settings.reviewerDenyPolicy.label'] as string)).toBeDisabled()
    expect(screen.getByText('Configuration is read-only.')).toBeInTheDocument()

    const save = screen.getByRole('button', { name: 'Save settings' })
    expect(save).toBeDisabled()
    fireEvent.click(save)
    expect(form.mutate).not.toHaveBeenCalled()
  })

  it('renders only the intro in summary view and does not touch ports', () => {
    const getSnapshot = vi.fn()
    const subscribe = vi.fn()
    const mutate = vi.fn()
    const list = vi.fn()
    const locale = createLocale()
    const form: SettingsFormPort = { getSnapshot, subscribe, mutate }
    const catalog: ModelCatalogPort = { list }
    const view = render(
      <SettingsPage
        view="summary"
        settingsForm={form}
        modelCatalog={catalog}
        locale={locale}
      />,
    )
    expect(view.container.textContent).toBe(BASE_MESSAGES['settings.intro'])
    expect(screen.queryAllByRole('heading')).toHaveLength(0)
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.queryByRole('combobox')).toBeNull()
    expect(getSnapshot).not.toHaveBeenCalled()
    expect(subscribe).not.toHaveBeenCalled()
    expect(list).not.toHaveBeenCalled()
    expect(mutate).not.toHaveBeenCalled()
    expect(locale.listenerCount()).toBe(1)
    view.unmount()
    expect(locale.listenerCount()).toBe(0)
  })

  it('renders cards in the fixed order with shared ranges and defaults', () => {
    const form = createFakeForm(readySnapshot(makeSettings(), 1))
    renderPage({ settingsForm: form.port, modelCatalog: { list: neverCatalog() } })

    const headings = screen
      .getAllByRole('heading', { level: 3 })
      .map((heading) => heading.textContent)
    expect(headings).toEqual([
      BASE_MESSAGES['settings.reviewer.title'],
      BASE_MESSAGES['settings.evidence.title'],
      BASE_MESSAGES['settings.config.title'],
    ])

    for (const field of Object.keys(SETTINGS_LIMITS) as (keyof typeof SETTINGS_LIMITS)[]) {
      const input = inputByLabel(FIELD_LABELS[field])
      expect(input).toHaveValue(DEFAULTS[field])
      expect(input).toHaveAttribute('min', String(SETTINGS_LIMITS[field].min))
      expect(input).toHaveAttribute('max', String(SETTINGS_LIMITS[field].max))
      expect(input).toHaveAttribute('step', '1')
    }

    expect(selectByLabel(BASE_MESSAGES['settings.reviewerRouteMode.label'] as string)).toHaveValue(
      DEFAULTS.reviewerRouteMode,
    )
    expect(
      selectByLabel(BASE_MESSAGES['settings.reviewerReasonLanguage.label'] as string),
    ).toHaveValue(DEFAULTS.reviewerReasonLanguage)
    expect(selectByLabel(BASE_MESSAGES['settings.failurePolicy.label'] as string)).toHaveValue(
      DEFAULTS.failurePolicy,
    )
    expect(selectByLabel(BASE_MESSAGES['settings.reviewerDenyPolicy.label'] as string)).toHaveValue(
      DEFAULTS.reviewerDenyPolicy,
    )
    expect(screen.getByRole('button', { name: 'Save settings' })).toBeEnabled()
  })

  it('uses localized evidence labels/help and never exposes internal parameter names or (n)/(m)', () => {
    const zh = createLocale({
      'settings.recentUserMessages.label': '最近用户消息条数',
      'settings.recentUserMessages.help': '0–20 条；只统计真实用户',
      'settings.recentToolCalls.label': '最近工具调用摘要条数',
      'settings.recentToolCalls.help': '0–20 条；不含当前待审调用',
    })
    const form = createFakeForm(readySnapshot(makeSettings(), 1))
    const { container } = renderPage({
      settingsForm: form.port,
      modelCatalog: { list: neverCatalog() },
      locale: zh,
    })

    expect(screen.getByLabelText('最近用户消息条数')).toHaveValue(DEFAULTS.recentUserMessages)
    expect(screen.getByLabelText('最近工具调用摘要条数')).toHaveValue(DEFAULTS.recentToolCalls)
    const text = visibleSettingsText(container)
    expect(text).not.toMatch(/\(n\)|\(m\)/)
    expect(text).not.toMatch(
      /recentUserMessages|recentToolCalls|maxUserMessageChars|maxToolCallSummaryChars|reviewerMaxRounds|reviewerTimeoutMs|historyLimit|reviewerRouteMode|reviewerReasoningEffort|reviewerReasonLanguage|failurePolicy|reviewerDenyPolicy|reviewerProvider|reviewerModel/,
    )
    expect(screen.getByText('0–20 条；只统计真实用户')).toBeInTheDocument()
    expect(screen.getByText('0–20 条；不含当前待审调用')).toBeInTheDocument()
  })

  it('renders one merged review configuration with paired rows and a concise description', () => {
    const form = createFakeForm(readySnapshot(makeSettings(), 1))
    renderPage({ settingsForm: form.port, modelCatalog: { list: neverCatalog() } })
    const heading = screen.getByRole('heading', {
      name: BASE_MESSAGES['settings.config.title'] as string,
    })
    const section = heading.closest('section')
    expect(section).not.toBeNull()
    expect(section?.querySelector('.war-settings-desc')).toHaveTextContent(
      BASE_MESSAGES['settings.config.description'] as string,
    )
    const fields = Array.from(section?.querySelectorAll('.war-settings-grid > .war-field') ?? [])
    expect(fields).toHaveLength(6)
    expect(fields.map((field) => field.querySelector('input,select')?.id)).toEqual([
      expect.stringMatching(/-reviewerMaxRounds$/),
      expect.stringMatching(/-reviewerReasonLanguage$/),
      expect.stringMatching(/-reviewerTimeoutMs$/),
      expect.stringMatching(/-historyLimit$/),
      expect.stringMatching(/-failurePolicy$/),
      expect.stringMatching(/-reviewerDenyPolicy$/),
    ])
    expect(screen.getByText(BASE_MESSAGES['settings.reviewerTimeoutMs.help'] as string)).toBeVisible()
    expect(screen.getByText(BASE_MESSAGES['settings.historyLimit.help'] as string)).toBeVisible()
    expect(screen.getByText(BASE_MESSAGES['settings.failurePolicy.help'] as string)).toBeVisible()
    expect(
      screen.getByText(BASE_MESSAGES['settings.reviewerDenyPolicy.help'] as string),
    ).toBeVisible()
  })

  it('saves the reviewer-denial policy as a single canonical operation', async () => {
    const form = createFakeForm(readySnapshot(makeSettings(), 7))
    renderPage({ settingsForm: form.port, modelCatalog: { list: neverCatalog() } })
    const select = selectByLabel(BASE_MESSAGES['settings.reviewerDenyPolicy.label'] as string)
    expect(select).toHaveValue('deny')
    fireEvent.change(select, { target: { value: 'ask-human' } })
    expect(select).toHaveValue('ask-human')
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    await waitFor(() => expect(form.mutate).toHaveBeenCalledTimes(1))
    expect(form.mutate).toHaveBeenCalledWith(
      [{ op: 'set', path: ['reviewerDenyPolicy'], value: 'ask-human' }],
      7,
    )
  })
})

describe('SettingsPage validation and reviewer fields', () => {
  it('shows integer and range errors with aria-invalid, aria-describedby and localized bounds', () => {
    const form = createFakeForm(readySnapshot(makeSettings(), 5))
    renderPage({ settingsForm: form.port, modelCatalog: { list: neverCatalog() } })
    const userMessages = inputByLabel(FIELD_LABELS.recentUserMessages)
    const helpId = userMessages.getAttribute('aria-describedby')?.split(' ')[0] ?? ''
    expect(helpId).not.toBe('')
    expect(document.getElementById(helpId)).not.toBeNull()

    fireEvent.change(userMessages, { target: { value: '21' } })
    expect(userMessages).toHaveAttribute('aria-invalid', 'true')
    const rangeText = 'Must be between 0 and 20.'
    expect(screen.getByText(rangeText)).toBeInTheDocument()
    const described = (userMessages.getAttribute('aria-describedby') ?? '').split(' ')
    expect(described).toContain(helpId)
    const errorElement = described
      .map((id) => document.getElementById(id))
      .find((element) => element?.textContent === rangeText)
    expect(errorElement).toBeDefined()

    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    expect(form.mutate).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent(rangeText)

    fireEvent.change(userMessages, { target: { value: '1.5' } })
    expect(userMessages).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByText('Must be a whole number.')).toBeInTheDocument()
    expect(screen.queryByText(rangeText)).toBeNull()

    fireEvent.change(userMessages, { target: { value: String(DEFAULTS.recentUserMessages) } })
    expect(userMessages).not.toHaveAttribute('aria-invalid')
    expect(screen.queryByText('Must be a whole number.')).toBeNull()
  })

  it('validates provider/model as a pair once and keeps both selects invalid until fixed', async () => {
    const form = createFakeForm(readySnapshot(makeSettings(), 3))
    renderPage({ settingsForm: form.port, modelCatalog: { list: createCatalog() } })
    await waitForCatalogReady()
    const provider = selectByLabel(BASE_MESSAGES['settings.reviewerProvider.label'] as string)
    const model = selectByLabel(BASE_MESSAGES['settings.reviewerModel.label'] as string)
    const effort = selectByLabel(BASE_MESSAGES['settings.reviewerReasoningEffort.label'] as string)
    const pairText = BASE_MESSAGES['settings.error.reviewerPair'] as string

    expect(provider.closest('.war-field')).toHaveClass('war-field-wide')
    expect(model.closest('.war-field')).not.toHaveClass('war-field-wide')
    expect(effort.closest('.war-field')).not.toHaveClass('war-field-wide')
    expect(model.closest('.war-field')?.nextElementSibling).toBe(effort.closest('.war-field'))
    expect(model).toBeDisabled()
    fireEvent.change(provider, { target: { value: 'acme' } })
    expect(provider).toHaveValue('acme')
    expect(model).toBeEnabled()
    expect(model).toHaveValue('')
    expect(screen.getAllByText(pairText)).toHaveLength(1)
    expect(provider).toHaveAttribute('aria-invalid', 'true')
    expect(model).toHaveAttribute('aria-invalid', 'true')
    const providerIds = (provider.getAttribute('aria-describedby') ?? '').split(' ')
    const modelIds = (model.getAttribute('aria-describedby') ?? '').split(' ')
    const sharedId = providerIds.find(
      (id) => modelIds.includes(id) && document.getElementById(id)?.textContent === pairText,
    )
    expect(sharedId).toBeDefined()
    expect(screen.getAllByText(pairText)).toHaveLength(1)

    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    expect(form.mutate).not.toHaveBeenCalled()

    fireEvent.change(model, { target: { value: 'acme-fast' } })
    expect(screen.queryByText(pairText)).toBeNull()
    expect(provider).not.toHaveAttribute('aria-invalid')
    expect(model).not.toHaveAttribute('aria-invalid')

    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    await waitFor(() => expect(form.mutate).toHaveBeenCalledTimes(1))
    expect(form.mutate).toHaveBeenCalledWith(
      [
        { op: 'set', path: ['reviewerProvider'], value: 'acme' },
        { op: 'set', path: ['reviewerModel'], value: 'acme-fast' },
      ],
      3,
    )
  })

  it('keeps provider/model valid across changes and clears incompatible reasoning effort', async () => {
    const form = createFakeForm(
      readySnapshot(
        makeSettings({
          reviewerProvider: 'acme',
          reviewerModel: 'acme-fast',
          reviewerReasoningEffort: 'high',
        }),
        1,
      ),
    )
    renderPage({ settingsForm: form.port, modelCatalog: { list: createCatalog() } })
    await waitForCatalogReady()
    const provider = selectByLabel(BASE_MESSAGES['settings.reviewerProvider.label'] as string)
    const model = selectByLabel(BASE_MESSAGES['settings.reviewerModel.label'] as string)
    const effort = selectByLabel(
      BASE_MESSAGES['settings.reviewerReasoningEffort.label'] as string,
    )
    expect(provider).toHaveValue('acme')
    expect(model).toHaveValue('acme-fast')
    expect(model).toBeEnabled()
    expect(effort).toBeEnabled()
    expect(effort).toHaveValue('high')
    const effortOptions = within(effort)
      .getAllByRole('option')
      .map((option) => [option.getAttribute('value'), option.textContent])
    expect(effortOptions).toEqual([
      ['', 'Default (adapter default)'],
      ['low', 'Low'],
      ['high', 'High'],
    ])

    fireEvent.change(model, { target: { value: 'acme-plain' } })
    expect(model).toHaveValue('acme-plain')
    expect(effort).toHaveValue('')
    expect(within(effort).getAllByRole('option')).toHaveLength(1)
    expect(screen.queryByText(BASE_MESSAGES['settings.error.reviewerPair'] as string)).toBeNull()

    fireEvent.change(provider, { target: { value: 'beta' } })
    expect(provider).toHaveValue('beta')
    expect(model).toHaveValue('')
    expect(model).toBeEnabled()
    expect(effort).toHaveValue('')
    expect(within(model).getByRole('option', { name: 'Beta One (beta-one)' })).toBeInTheDocument()
    expect(screen.getAllByText(BASE_MESSAGES['settings.error.reviewerPair'] as string)).toHaveLength(1)

    fireEvent.change(model, { target: { value: 'beta-one' } })
    expect(effort).toHaveValue('')
    fireEvent.change(effort, { target: { value: 'medium' } })
    expect(effort).toHaveValue('medium')
    expect(screen.queryByText(BASE_MESSAGES['settings.error.reviewerPair'] as string)).toBeNull()

    fireEvent.change(provider, { target: { value: '' } })
    expect(provider).toHaveValue('')
    expect(model).toHaveValue('')
    expect(model).toBeDisabled()
    expect(effort).toHaveValue('')
    expect(effort).toBeDisabled()
    expect(screen.queryByText(BASE_MESSAGES['settings.error.reviewerPair'] as string)).toBeNull()
  })

  it('hides independent reviewer fields in follow mode while retaining values, and specific restores them', async () => {
    const form = createFakeForm(
      readySnapshot(
        makeSettings({
          reviewerProvider: 'acme',
          reviewerModel: 'acme-fast',
          reviewerReasoningEffort: 'high',
          reviewerRouteMode: 'specific',
        }),
        1,
      ),
    )
    renderPage({ settingsForm: form.port, modelCatalog: { list: createCatalog() } })
    await waitForCatalogReady()
    const route = selectByLabel(BASE_MESSAGES['settings.reviewerRouteMode.label'] as string)
    const provider = selectByLabel(BASE_MESSAGES['settings.reviewerProvider.label'] as string)
    const model = selectByLabel(BASE_MESSAGES['settings.reviewerModel.label'] as string)
    expect(provider).toBeEnabled()
    expect(model).toBeEnabled()

    fireEvent.change(route, { target: { value: 'follow' } })
    expect(route).toHaveValue('follow')
    expect(screen.queryByLabelText(BASE_MESSAGES['settings.reviewerProvider.label'] as string)).toBeNull()
    expect(screen.queryByLabelText(BASE_MESSAGES['settings.reviewerModel.label'] as string)).toBeNull()
    expect(
      screen.queryByLabelText(BASE_MESSAGES['settings.reviewerReasoningEffort.label'] as string),
    ).toBeNull()
    expect(
      screen.getByText(BASE_MESSAGES['settings.reviewerRouteMode.followHelp'] as string),
    ).toBeVisible()

    fireEvent.change(route, { target: { value: 'specific' } })
    const restoredProvider = selectByLabel(BASE_MESSAGES['settings.reviewerProvider.label'] as string)
    const restoredModel = selectByLabel(BASE_MESSAGES['settings.reviewerModel.label'] as string)
    const restoredEffort = selectByLabel(
      BASE_MESSAGES['settings.reviewerReasoningEffort.label'] as string,
    )
    expect(restoredProvider).toBeEnabled()
    expect(restoredModel).toBeEnabled()
    expect(restoredEffort).toBeEnabled()
    expect(restoredProvider).toHaveValue('acme')
    expect(restoredModel).toHaveValue('acme-fast')
    expect(restoredEffort).toHaveValue('high')
    expect(
      screen.queryByText(BASE_MESSAGES['settings.reviewerRouteMode.followHelp'] as string),
    ).toBeNull()
  })

  it('hides independent reviewer fields when the initial snapshot already follows the current model', () => {
    const form = createFakeForm(
      readySnapshot(
        makeSettings({
          reviewerProvider: 'acme',
          reviewerModel: 'acme-fast',
          reviewerReasoningEffort: 'high',
          reviewerRouteMode: 'follow',
        }),
        1,
      ),
    )
    renderPage({ settingsForm: form.port, modelCatalog: { list: createCatalog() } })
    expect(selectByLabel(BASE_MESSAGES['settings.reviewerRouteMode.label'] as string)).toHaveValue(
      'follow',
    )
    expect(screen.queryByLabelText(BASE_MESSAGES['settings.reviewerProvider.label'] as string)).toBeNull()
    expect(screen.queryByLabelText(BASE_MESSAGES['settings.reviewerModel.label'] as string)).toBeNull()
    expect(
      screen.queryByLabelText(BASE_MESSAGES['settings.reviewerReasoningEffort.label'] as string),
    ).toBeNull()
    expect(
      screen.getByText(BASE_MESSAGES['settings.reviewerRouteMode.followHelp'] as string),
    ).toBeVisible()
  })

  it('shows catalog loading then enables real options and effort choices when loaded', async () => {
    const pending = deferred<ModelCatalog>()
    const list = createCatalog(() => pending.promise)
    const form = createFakeForm(
      readySnapshot(
        makeSettings({
          reviewerProvider: 'acme',
          reviewerModel: 'acme-fast',
          reviewerReasoningEffort: 'high',
        }),
        1,
      ),
    )
    renderPage({ settingsForm: form.port, modelCatalog: { list } })

    const provider = selectByLabel(BASE_MESSAGES['settings.reviewerProvider.label'] as string)
    const model = selectByLabel(BASE_MESSAGES['settings.reviewerModel.label'] as string)
    const effort = selectByLabel(
      BASE_MESSAGES['settings.reviewerReasoningEffort.label'] as string,
    )
    expect(screen.getByText('Loading model catalog…')).toBeInTheDocument()
    expect(provider).toBeDisabled()
    expect(model).toBeDisabled()
    expect(effort).toBeDisabled()
    expect(provider).toHaveValue('acme')
    expect(model).toHaveValue('acme-fast')
    expect(effort).toHaveValue('high')
    const savedProviderOption = within(provider).getByRole('option', {
      name: 'acme (currently unavailable)',
    })
    expect(savedProviderOption).toBeDisabled()
    expect(savedProviderOption).toHaveProperty('selected', true)
    const savedModelOption = within(model).getByRole('option', {
      name: 'acme-fast (currently unavailable)',
    })
    expect(savedModelOption).toBeDisabled()
    const savedEffortOption = within(effort).getByRole('option', {
      name: 'high (currently unavailable)',
    })
    expect(savedEffortOption).toBeDisabled()

    await act(async () => {
      pending.resolve(CATALOG)
      await pending.promise
    })
    await waitForCatalogReady()
    expect(screen.queryByText('Loading model catalog…')).toBeNull()
    expect(provider).toBeEnabled()
    expect(model).toBeEnabled()
    expect(effort).toBeEnabled()
    expect(provider).toHaveValue('acme')
    expect(model).toHaveValue('acme-fast')
    expect(effort).toHaveValue('high')
    expect(provider).not.toContainElement(
      within(provider).queryByRole('option', { name: 'acme (currently unavailable)' }),
    )
    const effortValues = within(effort)
      .getAllByRole('option')
      .map((option) => option.getAttribute('value'))
    expect(effortValues).toEqual(['', 'low', 'high'])
  })

  it('shows catalog error with retry and recovers on the next list call', async () => {
    let calls = 0
    const list = createCatalog(async () => {
      calls += 1
      if (calls === 1) throw new Error('catalog down')
      return CATALOG
    })
    const form = createFakeForm(
      readySnapshot(
        makeSettings({ reviewerProvider: 'acme', reviewerModel: 'acme-fast' }),
        1,
      ),
    )
    renderPage({ settingsForm: form.port, modelCatalog: { list } })
    await waitFor(() => {
      expect(screen.getByText('Could not load model catalog: catalog down')).toBeInTheDocument()
    })
    const provider = selectByLabel(BASE_MESSAGES['settings.reviewerProvider.label'] as string)
    expect(provider).toBeDisabled()
    expect(provider).toHaveValue('acme')
    expect(
      within(provider).getByRole('option', { name: 'acme (currently unavailable)' }),
    ).toBeDisabled()
    expect(list).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'Retry loading' }))
    await waitForCatalogReady()
    expect(list).toHaveBeenCalledTimes(2)
    expect(screen.queryByText('Could not load model catalog: catalog down')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Retry loading' })).toBeNull()
  })

  it('shows the no-models state when the catalog has no providers', async () => {
    const list = createCatalog(async () => ({ providers: [] }))
    const form = createFakeForm(readySnapshot(makeSettings(), 1))
    renderPage({ settingsForm: form.port, modelCatalog: { list } })
    await waitFor(() => {
      expect(screen.getByText('No models available for this provider')).toBeInTheDocument()
    })
    const provider = selectByLabel(BASE_MESSAGES['settings.reviewerProvider.label'] as string)
    const model = selectByLabel(BASE_MESSAGES['settings.reviewerModel.label'] as string)
    expect(provider).toBeEnabled()
    expect(within(provider).getAllByRole('option')).toHaveLength(1)
    expect(model).toBeDisabled()
    expect(screen.getByRole('option', { name: 'Choose a provider first' })).toBeInTheDocument()
  })

  it('shows saved reviewer values missing from the catalog as disabled unavailable placeholders', async () => {
    const form = createFakeForm(
      readySnapshot(
        makeSettings({
          reviewerProvider: 'gone',
          reviewerModel: 'ghost',
          reviewerReasoningEffort: 'turbo',
        }),
        1,
      ),
    )
    renderPage({ settingsForm: form.port, modelCatalog: { list: createCatalog() } })
    await waitForCatalogReady()
    const provider = selectByLabel(BASE_MESSAGES['settings.reviewerProvider.label'] as string)
    const model = selectByLabel(BASE_MESSAGES['settings.reviewerModel.label'] as string)
    const effort = selectByLabel(
      BASE_MESSAGES['settings.reviewerReasoningEffort.label'] as string,
    )
    expect(provider).toBeEnabled()
    expect(provider).toHaveValue('gone')
    expect(within(provider).getByRole('option', { name: 'Acme (acme)' })).toBeEnabled()
    const missingProvider = within(provider).getByRole('option', {
      name: 'gone (currently unavailable)',
    })
    expect(missingProvider).toBeDisabled()
    expect(missingProvider).toHaveProperty('selected', true)
    expect(model).toBeDisabled()
    expect(model).toHaveValue('ghost')
    const missingModel = within(model).getByRole('option', {
      name: 'ghost (currently unavailable)',
    })
    expect(missingModel).toBeDisabled()
    expect(missingModel).toHaveProperty('selected', true)
    expect(effort).toBeDisabled()
    expect(effort).toHaveValue('turbo')
    const missingEffort = within(effort).getByRole('option', {
      name: 'turbo (currently unavailable)',
    })
    expect(missingEffort).toBeDisabled()
    expect(missingEffort).toHaveProperty('selected', true)

    // 未编辑时仍以保存值为基线，不会因为目录缺失而生成写入。
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    expect(form.mutate).not.toHaveBeenCalled()
    expect(screen.getByText('No changes to save.')).toBeInTheDocument()
  })

  it('keeps a missing saved model/effort under an available provider as disabled placeholders', async () => {
    const form = createFakeForm(
      readySnapshot(
        makeSettings({
          reviewerProvider: 'acme',
          reviewerModel: 'ghost',
          reviewerReasoningEffort: 'turbo',
        }),
        1,
      ),
    )
    renderPage({ settingsForm: form.port, modelCatalog: { list: createCatalog() } })
    await waitForCatalogReady()
    const provider = selectByLabel(BASE_MESSAGES['settings.reviewerProvider.label'] as string)
    const model = selectByLabel(BASE_MESSAGES['settings.reviewerModel.label'] as string)
    const effort = selectByLabel(
      BASE_MESSAGES['settings.reviewerReasoningEffort.label'] as string,
    )
    expect(provider).toHaveValue('acme')
    expect(model).toBeEnabled()
    expect(model).toHaveValue('ghost')
    const missingModel = within(model).getByRole('option', {
      name: 'ghost (currently unavailable)',
    })
    expect(missingModel).toBeDisabled()
    expect(missingModel).toHaveProperty('selected', true)
    expect(within(model).getByRole('option', { name: 'Choose a model' })).toBeEnabled()
    expect(effort).toBeDisabled()
    expect(effort).toHaveValue('turbo')
    const missingEffort = within(effort).getByRole('option', {
      name: 'turbo (currently unavailable)',
    })
    expect(missingEffort).toBeDisabled()

    // 改选真实模型后，成对关系与可用强度恢复正常。
    fireEvent.change(model, { target: { value: 'acme-fast' } })
    expect(effort).toBeEnabled()
    expect(effort).toHaveValue('')
    expect(screen.queryByRole('option', { name: 'ghost (currently unavailable)' })).toBeNull()
  })
})

describe('SettingsPage save, conflict and lifecycle', () => {
  it('saves only changed fields with the snapshot revision, adopts the new server snapshot and resets the baseline', async () => {
    const form = createFakeForm(readySnapshot(makeSettings(), 7))
    let calls = 0
    form.mutate.mockImplementation(async (operations, revision) => {
      calls += 1
      if (calls === 1) {
        expect(revision).toBe(7)
        expect(operations).toEqual([
          { op: 'set', path: ['recentUserMessages'], value: 10 },
        ])
        // 服务端把值规范化为 12 并推进 revision；订阅者也可能收到通知。
        form.setCurrent(readySnapshot(makeSettings({ recentUserMessages: 12 }), 8))
        return { ok: true }
      }
      return { ok: true }
    })
    renderPage({ settingsForm: form.port, modelCatalog: { list: neverCatalog() } })
    const input = inputByLabel(FIELD_LABELS.recentUserMessages)
    fireEvent.change(input, { target: { value: '10' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    await waitFor(() => {
      expect(screen.getByText(BASE_MESSAGES['settings.saved'] as string)).toBeInTheDocument()
    })
    const savedStatus = screen.getByText(BASE_MESSAGES['settings.saved'] as string)
    expect(savedStatus).toHaveAttribute('role', 'status')
    expect(savedStatus).toHaveAttribute('aria-live', 'polite')
    expect(form.mutate).toHaveBeenCalledTimes(1)
    expect(input).toHaveValue(12)

    fireEvent.change(input, { target: { value: '9' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    await waitFor(() => expect(form.mutate).toHaveBeenCalledTimes(2))
    expect(form.mutate.mock.calls[1]).toEqual([
      [{ op: 'set', path: ['recentUserMessages'], value: 9 }],
      8,
    ])
    await waitFor(() => expect(input).toHaveValue(9))
  })

  it('reports no changes without calling mutate when clean or after reverting edits', () => {
    const form = createFakeForm(readySnapshot(makeSettings(), 1))
    renderPage({ settingsForm: form.port, modelCatalog: { list: neverCatalog() } })
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    expect(form.mutate).not.toHaveBeenCalled()
    expect(screen.getByText('No changes to save.')).toBeInTheDocument()

    const input = inputByLabel(FIELD_LABELS.recentUserMessages)
    fireEvent.change(input, { target: { value: '7' } })
    expect(screen.queryByText('No changes to save.')).toBeNull()
    fireEvent.change(input, { target: { value: String(DEFAULTS.recentUserMessages) } })
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    expect(form.mutate).not.toHaveBeenCalled()
    expect(screen.getByText('No changes to save.')).toBeInTheDocument()
  })

  it.each(['rejected', 'unavailable', 'thrown'] as const)(
    'preserves the draft and re-enables save after a %s failure',
    async (kind) => {
      const form = createFakeForm(readySnapshot(makeSettings(), 2))
      form.mutate.mockImplementation(async (): Promise<SettingsMutationResult> => {
        if (kind === 'thrown') throw new Error('offline')
        return { ok: false, reason: kind, message: null }
      })
      renderPage({ settingsForm: form.port, modelCatalog: { list: neverCatalog() } })
      const input = inputByLabel(FIELD_LABELS.recentUserMessages)
      fireEvent.change(input, { target: { value: '9' } })
      fireEvent.click(screen.getByRole('button', { name: 'Save settings' }))
      await waitFor(() => {
        expect(screen.getByText(BASE_MESSAGES['settings.saveFailed'] as string)).toBeInTheDocument()
      })
      const failedStatus = screen.getByText(BASE_MESSAGES['settings.saveFailed'] as string)
      expect(failedStatus).toHaveAttribute('role', 'alert')
      expect(failedStatus).toHaveAttribute('aria-live', 'assertive')
      expect(input).toHaveValue(9)
      expect(screen.queryByText(BASE_MESSAGES['settings.conflict.message'] as string)).toBeNull()
      const save = screen.getByRole('button', { name: 'Save settings' })
      expect(save).toBeEnabled()
      expect(form.mutate).toHaveBeenCalledTimes(1)
    },
  )

  it('shows conflict, preserves the draft, disables save and discards the draft on load latest', async () => {
    const form = createFakeForm(readySnapshot(makeSettings(), 3))
    form.mutate.mockImplementation(async () => {
      form.setCurrent(
        readySnapshot(makeSettings({ recentToolCalls: 12, historyLimit: 400 }), 4),
      )
      return { ok: false, reason: 'conflict', message: null }
    })
    renderPage({ settingsForm: form.port, modelCatalog: { list: neverCatalog() } })
    const input = inputByLabel(FIELD_LABELS.recentUserMessages)
    fireEvent.change(input, { target: { value: '9' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    await waitFor(() => {
      expect(
        screen.getByText(BASE_MESSAGES['settings.conflict.message'] as string),
      ).toBeInTheDocument()
    })
    expect(
      screen.getByText(BASE_MESSAGES['settings.conflict.saveFailed'] as string),
    ).toBeInTheDocument()
    expect(input).toHaveValue(9)
    expect(screen.getByRole('button', { name: 'Save settings' })).toBeDisabled()

    const loadLatest = screen.getByRole('button', {
      name: BASE_MESSAGES['settings.conflict.loadLatest'] as string,
    })
    fireEvent.click(loadLatest)
    expect(
      screen.queryByText(BASE_MESSAGES['settings.conflict.message'] as string),
    ).toBeNull()
    expect(input).toHaveValue(DEFAULTS.recentUserMessages)
    expect(inputByLabel(FIELD_LABELS.recentToolCalls)).toHaveValue(12)
    expect(inputByLabel(FIELD_LABELS.historyLimit)).toHaveValue(400)
    expect(screen.getByText(BASE_MESSAGES['settings.conflict.loaded'] as string)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save settings' })).toBeEnabled()
    expect(form.mutate).toHaveBeenCalledTimes(1)

    fireEvent.change(input, { target: { value: '8' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    await waitFor(() => expect(form.mutate).toHaveBeenCalledTimes(2))
    expect(form.mutate.mock.calls[1]).toEqual([
      [{ op: 'set', path: ['recentUserMessages'], value: 8 }],
      4,
    ])
  })

  it('adopts external updates when clean, but keeps dirty edits and flags conflict', async () => {
    const form = createFakeForm(readySnapshot(makeSettings(), 1))
    renderPage({ settingsForm: form.port, modelCatalog: { list: neverCatalog() } })
    const userMessages = inputByLabel(FIELD_LABELS.recentUserMessages)
    const toolCalls = inputByLabel(FIELD_LABELS.recentToolCalls)

    act(() => {
      form.emit(readySnapshot(makeSettings({ recentToolCalls: 12 }), 2))
    })
    expect(toolCalls).toHaveValue(12)
    expect(userMessages).toHaveValue(DEFAULTS.recentUserMessages)
    expect(screen.queryByText(BASE_MESSAGES['settings.conflict.message'] as string)).toBeNull()

    fireEvent.change(userMessages, { target: { value: '9' } })
    act(() => {
      form.emit(readySnapshot(makeSettings({ recentToolCalls: 15, historyLimit: 300 }), 3))
    })
    expect(userMessages).toHaveValue(9)
    expect(toolCalls).toHaveValue(12)
    expect(inputByLabel(FIELD_LABELS.historyLimit)).toHaveValue(DEFAULTS.historyLimit)
    expect(screen.getByText(BASE_MESSAGES['settings.conflict.message'] as string)).toBeVisible()
    expect(screen.getByRole('button', { name: 'Save settings' })).toBeDisabled()

    fireEvent.click(
      screen.getByRole('button', { name: BASE_MESSAGES['settings.conflict.loadLatest'] as string }),
    )
    expect(userMessages).toHaveValue(DEFAULTS.recentUserMessages)
    expect(toolCalls).toHaveValue(15)
    expect(inputByLabel(FIELD_LABELS.historyLimit)).toHaveValue(300)
    expect(screen.queryByText(BASE_MESSAGES['settings.conflict.message'] as string)).toBeNull()
    expect(screen.getByText(BASE_MESSAGES['settings.conflict.loaded'] as string)).toBeVisible()

    // 草稿恰好等于外部新值时只推进基线，不标记冲突。
    fireEvent.change(userMessages, { target: { value: '11' } })
    act(() => {
      form.emit(readySnapshot(makeSettings({ recentToolCalls: 15, historyLimit: 300, recentUserMessages: 11 }), 4))
    })
    expect(userMessages).toHaveValue(11)
    expect(screen.queryByText(BASE_MESSAGES['settings.conflict.message'] as string)).toBeNull()
    expect(screen.getByRole('button', { name: 'Save settings' })).toBeEnabled()
  })

  it('suppresses duplicate saves and keeps the dirty draft while an external snapshot arrives during saving', async () => {
    const pending = deferred<SettingsMutationResult>()
    const form = createFakeForm(readySnapshot(makeSettings(), 1))
    form.mutate.mockImplementation(() => pending.promise)
    renderPage({ settingsForm: form.port, modelCatalog: { list: neverCatalog() } })
    const input = inputByLabel(FIELD_LABELS.recentUserMessages)
    fireEvent.change(input, { target: { value: '9' } })

    const save = screen.getByRole('button', { name: 'Save settings' })
    fireEvent.click(save)
    fireEvent.click(save)
    expect(form.mutate).toHaveBeenCalledTimes(1)
    const saving = screen.getByRole('button', { name: 'Saving…' })
    expect(saving).toBeDisabled()
    expect(saving).toHaveAttribute('aria-busy', 'true')
    expect(input).toBeDisabled()

    act(() => {
      form.emit(readySnapshot(makeSettings({ recentToolCalls: 12, recentUserMessages: 12 }), 2))
    })
    expect(input).toHaveValue(9)
    expect(inputByLabel(FIELD_LABELS.recentToolCalls)).toHaveValue(DEFAULTS.recentToolCalls)
    expect(screen.getByText(BASE_MESSAGES['settings.conflict.message'] as string)).toBeVisible()
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled()
    expect(form.mutate).toHaveBeenCalledTimes(1)

    await act(async () => {
      pending.resolve({ ok: true })
      await pending.promise
    })
    await waitFor(() => {
      expect(screen.getByText(BASE_MESSAGES['settings.saved'] as string)).toBeInTheDocument()
    })
    expect(input).toHaveValue(12)
    expect(inputByLabel(FIELD_LABELS.recentToolCalls)).toHaveValue(12)
    expect(input).toBeEnabled()
    expect(screen.queryByText(BASE_MESSAGES['settings.conflict.message'] as string)).toBeNull()
    expect(screen.getByRole('button', { name: 'Save settings' })).toBeEnabled()
  })

  it('falls back to accepted operations when the port snapshot has not advanced after save', async () => {
    const form = createFakeForm(readySnapshot(makeSettings(), 5))
    form.mutate.mockResolvedValue({ ok: true })
    renderPage({ settingsForm: form.port, modelCatalog: { list: neverCatalog() } })
    const input = inputByLabel(FIELD_LABELS.recentUserMessages)
    fireEvent.change(input, { target: { value: '9' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    await waitFor(() => {
      expect(screen.getByText(BASE_MESSAGES['settings.saved'] as string)).toBeInTheDocument()
    })
    expect(input).toHaveValue(9)
    expect(input).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Save settings' })).toBeEnabled()
    expect(screen.queryByText(BASE_MESSAGES['settings.conflict.message'] as string)).toBeNull()
    // 已采用操作后的基线不再脏，再次保存只报告无更改。
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    expect(form.mutate).toHaveBeenCalledTimes(1)
    expect(screen.getByText('No changes to save.')).toBeInTheDocument()
  })

  it('unsubscribes on unmount and ignores late save and catalog results', async () => {
    const pending = deferred<SettingsMutationResult>()
    const pendingCatalog = deferred<ModelCatalog>()
    const form = createFakeForm(readySnapshot(makeSettings(), 1))
    form.mutate.mockImplementation(() => pending.promise)
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const view = renderPage({
      settingsForm: form.port,
      modelCatalog: { list: createCatalog(() => pendingCatalog.promise) },
    })
    expect(form.listenerCount()).toBe(1)
    fireEvent.change(inputByLabel(FIELD_LABELS.recentUserMessages), { target: { value: '9' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    expect(form.mutate).toHaveBeenCalledTimes(1)
    const callsBeforeUnmount = form.getSnapshotCalls()
    view.unmount()
    expect(form.listenerCount()).toBe(0)
    expect(form.unsubscribeCount()).toBe(1)
    expect(callsBeforeUnmount).toBeGreaterThan(0)

    await act(async () => {
      pending.resolve({ ok: true })
      await pending.promise
      pendingCatalog.resolve(CATALOG)
      await pendingCatalog.promise
    })
    expect(form.getSnapshotCalls()).toBe(callsBeforeUnmount)
    act(() => {
      form.emit(readySnapshot(makeSettings({ recentToolCalls: 12 }), 2))
    })
    expect(form.getSnapshotCalls()).toBe(callsBeforeUnmount)
    expect(consoleError).not.toHaveBeenCalled()
  })

  it('re-renders on locale changes and unsubscribes the locale listener on unmount', () => {
    const locale = createLocale()
    const form = createFakeForm(readySnapshot(makeSettings(), 1))
    const view = renderPage({
      settingsForm: form.port,
      modelCatalog: { list: neverCatalog() },
      locale,
    })
    expect(locale.listenerCount()).toBe(1)
    expect(screen.getByLabelText('Recent user messages')).toBeInTheDocument()
    act(() => {
      locale.setMessages({ 'settings.recentUserMessages.label': 'Recent real user messages' })
      locale.notify()
    })
    expect(screen.getByLabelText('Recent real user messages')).toHaveValue(
      DEFAULTS.recentUserMessages,
    )
    view.unmount()
    expect(locale.listenerCount()).toBe(0)
  })

  it('reads ports from ClientServices context when props omit them and prefers explicit props', async () => {
    const contextForm = createFakeForm(readySnapshot(makeSettings({ recentToolCalls: 13 }), 2))
    const contextCatalog = createCatalog()
    const locale = createLocale()
    const first = render(
      <ClientServicesProvider
        services={{
          settingsForm: contextForm.port,
          modelCatalog: { list: contextCatalog },
          locale,
        }}
      >
        <SettingsPage />
      </ClientServicesProvider>,
    )
    await waitForCatalogReady()
    expect(inputByLabel(FIELD_LABELS.recentToolCalls)).toHaveValue(13)
    first.unmount()

    const explicitForm = createFakeForm(readySnapshot(makeSettings({ recentToolCalls: 17 }), 5))
    const explicitCatalog = createCatalog()
    const second = render(
      <ClientServicesProvider
        services={{
          settingsForm: contextForm.port,
          modelCatalog: { list: contextCatalog },
          locale,
        }}
      >
        <SettingsPage
          settingsForm={explicitForm.port}
          modelCatalog={{ list: explicitCatalog }}
          locale={locale}
        />
      </ClientServicesProvider>,
    )
    await waitForCatalogReady()
    expect(inputByLabel(FIELD_LABELS.recentToolCalls)).toHaveValue(17)
    fireEvent.change(inputByLabel(FIELD_LABELS.recentUserMessages), { target: { value: '7' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    await waitFor(() => expect(explicitForm.mutate).toHaveBeenCalledTimes(1))
    expect(contextForm.mutate).not.toHaveBeenCalled()
    second.unmount()
  })
})
