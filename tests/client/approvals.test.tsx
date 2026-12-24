// @vitest-environment jsdom
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { PRESET_KEY } from '../../src/shared/identity'
import type { HistoryRecord, HistorySnapshot, HistoryTimes } from '../../src/shared/history'
import type { UsageSummary } from '../../src/shared/usage'
import type {
  ConversationPort,
  HistoryProjectionHandle,
  HistoryProjectionPort,
  LocaleParams,
  LocalePort,
  PermissionClientPort,
  UiPort,
} from '../../src/client/ports'
import { ClientServicesProvider } from '../../src/client/services'
import { historySessionUsage, type HistorySessionUsage } from '../../src/client/domain/usage'
import { PermissionControl } from '../../src/client/features/permission-preset/permission-control'
import { createUiPort } from '../../src/client/adapters/dsh/runtime'
import { UI_STYLES } from '../../src/client/ui/styles'
import { ApprovalHistoryButton } from '../../src/client/features/approvals/approval-history-button'
import { HistoryDialog } from '../../src/client/features/approvals/history-dialog'
import { HistoryView } from '../../src/client/features/approvals/history-view'
import {
  CompactRecordDetail,
  HistoryRecordCard,
  RecordDetail,
} from '../../src/client/features/approvals/record-detail'
import { Timeline } from '../../src/client/features/approvals/timeline'
import { UsagePill } from '../../src/client/features/approvals/usage-pill'
import { APPROVALS_STYLES } from '../../src/client/features/approvals/styles'
import { formatHistoryTime } from '../../src/client/features/approvals/history-format'

// 测试用英文字典：覆盖 approvals 组件读取的全部 key，生产字典由 Task 18 提供。
const MESSAGES: Readonly<Record<string, string>> = {
  'history.button': '审批历史',
  'history.buttonTitle': '查看当前会话的审批历史',
  'history.buttonAria': '打开审批历史，共 {count} 条',
  'history.title': 'Approval history',
  'history.close': 'Close approval history',
  'history.back': 'Back',
  'history.viewFull': 'View full record',
  'history.jumpFailed': 'Could not switch to the Approvals tab.',
  'history.fullTitle': 'Auto review approvals',
  'history.detailTitle': 'Approval details',
  'history.selectHint': 'Select an approval on the left to see its full details.',
  'history.notReady': 'Approval history is unavailable or still loading.',
  'history.unavailable': 'Approval history is unavailable. Check that local plugin storage is available.',
  'history.emptyTitle': 'No approval records yet',
  'history.targetMissing': 'Target record {id} is not available yet.',
  'history.noMatch': 'No records match the current filter.',
  'history.clearFilters': 'Clear filters',
  'history.filterLabel': 'Filter by result',
  'history.filter.all': 'All',
  'history.filter.allowed': 'Allowed',
  'history.filter.denied': 'Denied',
  'history.filter.human': 'Sent to human',
  'history.filter.cancelled': 'Cancelled',
  'history.searchPlaceholder': 'Search tool, call ID, reason, or error code',
  'history.defaultEffort': 'Adapter default',
  'history.delegatedNote': 'Handed to native human approval.',
  'history.status.reviewing': 'In progress',
  'history.status.allowedAuto': 'Allowed automatically',
  'history.status.allowedHuman': 'Allowed by human',
  'history.status.allowedHumanReview': 'Reviewer denial overturned by human',
  'history.status.deniedAuto': 'Denied automatically',
  'history.status.deniedHuman': 'Denied by human',
  'history.status.deniedHumanReview': 'Reviewer denial upheld by human',
  'history.status.deniedPolicy': 'Denied by failure policy',
  'history.status.delegated': 'Sent to human',
  'history.status.cancelled': 'Cancelled',
  'history.status.unavailable': 'No approval answerer available',
  'history.decider.reviewer': 'Review model',
  'history.decider.human': 'Human',
  'history.decider.policy': 'Failure policy',
  'history.decider.system': 'System',
  'history.reason.cancelled': 'Approval request was cancelled',
  'history.reason.unavailable': 'No human approval answerer was available',
  'history.reason.configurationInvalid': 'Invalid configuration; sent to a human',
  'history.reason.reviewerNotConfigured': 'Review model is not configured; sent to a human',
  'history.reason.reviewerModelUnavailable': 'Review model is unavailable; sent to a human',
  'history.reason.missingCallId': 'Pending call could not be identified; sent to a human',
  'history.reason.consecutiveDenials': 'Consecutive-denial protection; sent to a human',
  'history.reason.evidenceUnavailable': 'Review evidence is unavailable; sent to a human',
  'history.reason.invalidated': 'Permission or settings changed; sent to a human',
  'history.reason.reviewFailed': 'Review failed; sent to a human',
  'history.reason.invalidVerdict': 'Invalid review verdict; sent to a human',
  'history.reason.reviewerDenied': 'Reviewer model denied; sent to a human for review',
  'history.reason.fallback': 'Sent to a human ({code})',
  'history.field.decider': 'Decided by',
  'history.field.time': 'Time',
  'history.field.duration': 'Duration',
  'history.field.callId': 'Call ID',
  'history.field.requestReason': 'Native approval reason',
  'history.field.arguments': 'Complete pending arguments',
  'history.field.noArguments': 'No argument snapshot is available.',
  'history.field.allowReason': 'Reason to allow',
  'history.field.denyReason': 'Reason to deny',
  'history.field.failureReason': 'Failure reason',
  'history.field.delegationReason': 'Reason for human handoff',
  'history.field.modelRoute': 'Review model',
  'history.field.reasoningEffort': 'Reasoning effort',
  'history.field.usage': 'Token usage',
  'history.field.recordId': 'Record ID',
  'history.field.configSnapshot': 'Configuration snapshot',
  'history.section.review': 'Review and handling',
  'history.section.stages': 'Processing timeline',
  'history.stage.requested': 'Requested',
  'history.stage.evidence': 'Evidence ready',
  'history.stage.reviewStarted': 'Review started',
  'history.stage.verdict': 'Verdict reached',
  'history.stage.delegated': 'Sent to human step',
  'history.stage.finished': 'Finished',
  'history.durationMs': '{ms} ms',
  'history.durationSec': '{s} s',
  'history.usage.input': 'Input',
  'history.usage.output': 'Output',
  'history.usage.total': 'Total',
  'history.usage.cacheRead': 'Cache read',
  'history.usage.cacheWrite': 'Cache write',
  'history.usage.reasoning': 'Reasoning',
  'history.usage.coverage': 'Reported for {reported}/{requests} model requests',
  'history.usage.partial': 'Some requests did not report usage; missing counters are not estimated.',
  'history.usage.unavailable': 'The reviewer model did not report token usage for this request.',
  'history.usage.notRecorded': 'Token usage not recorded',
  'history.usage.roundsTitle': 'Per-request breakdown',
  'history.usage.round': 'Request {request}',
  'history.usage.cacheHit': 'Cache hit {percent}%',
  'history.usage.cacheHitLabel': 'Cache hit',
  'history.usage.uncachedInput': 'Uncached input',
  'history.usage.popupTitle': 'Token usage',
  'history.usage.pillAria': '{title}: {reading}',
  'history.usage.tokens': '{value} tok',
  'history.usage.expand': 'Show per-request usage',
  'history.usage.collapse': 'Hide per-request usage',
  'history.sessionUsage.label': 'Total approval review usage in this session',
  'history.sessionUsage.coverage': 'Reported for {reported}/{requests} reviewer model requests; missing usage is not counted.',
  'history.sessionUsage.unavailable': 'No reviewer token usage yet',
  'history.diagnostics.summary': 'Review diagnostics ({count} model requests)',
  'history.diagnostics.request': 'Request {request}',
  'history.diagnostics.phase': 'Phase',
  'history.diagnostics.phase.initial': 'Initial',
  'history.diagnostics.phase.investigation': 'Investigation',
  'history.diagnostics.phase.formatCorrection': 'Format correction',
  'history.diagnostics.finish': 'Finish reason',
  'history.diagnostics.finish.stop': 'Stopped',
  'history.diagnostics.finish.toolCalls': 'Tool calls',
  'history.diagnostics.finish.maxTokens': 'Max tokens',
  'history.diagnostics.finish.aborted': 'Aborted',
  'history.diagnostics.finish.error': 'Provider error',
  'history.diagnostics.finish.invalid': 'Invalid finish',
  'history.diagnostics.finish.missing': 'Missing finish',
  'history.diagnostics.outcome': 'Outcome',
  'history.diagnostics.outcome.accepted': 'Accepted',
  'history.diagnostics.outcome.investigation': 'Continue investigation',
  'history.diagnostics.outcome.invalidVerdict': 'Invalid verdict',
  'history.diagnostics.outcome.providerFinishError': 'Provider finish error',
  'history.diagnostics.outcome.invalidResponse': 'Invalid response',
  'history.diagnostics.textShape': 'Payload shape',
  'history.diagnostics.textShape.empty': 'Empty',
  'history.diagnostics.textShape.jsonObject': 'JSON object',
  'history.diagnostics.textShape.jsonFenced': 'Fenced JSON',
  'history.diagnostics.textShape.jsonDoubleEncoded': 'Double-encoded JSON',
  'history.diagnostics.textShape.jsonOther': 'Other JSON',
  'history.diagnostics.textShape.jsonMalformed': 'Malformed JSON',
  'history.diagnostics.textShape.prose': 'Plain prose',
  'history.diagnostics.verdictSource': 'Verdict source',
  'history.diagnostics.verdictSource.toolCall': 'structured_output call',
  'history.diagnostics.verdictSource.plainText': 'Plain text',
  'history.diagnostics.blocks': 'Content blocks',
  'history.diagnostics.blocksValue': '{text} text · {reasoning} reasoning · {tools} tool calls',
  'history.diagnostics.chars': 'Characters',
  'history.diagnostics.charsValue': '{text} text / {reasoning} reasoning',
  'history.diagnostics.normalizations': 'Normalization steps',
  'history.diagnostics.normalization.stripBom': 'Remove BOM',
  'history.diagnostics.normalization.trim': 'Trim whitespace',
  'history.diagnostics.normalization.stripJsonFence': 'Remove JSON fence',
  'history.diagnostics.normalization.decodeJsonString': 'Decode JSON string',
  'history.diagnostics.toolCalls': 'Tool calls',
  'history.diagnostics.toolCallValue': '{name} · {chars} arg chars · {fingerprint}',
  'history.diagnostics.toolCallsOmitted': '+{count} more omitted',
  'history.diagnostics.failureDetail': 'Failure detail',
  'history.diagnostics.none': 'None',
  'history.value.emptyObject': 'Empty object',
  'history.value.emptyArray': 'Empty array',
  'history.value.emptyString': 'Empty string',
  'history.value.emptyKey': '(empty key)',
  'history.evidenceLine': 'Review input: latest {users} user messages, latest {tools} tool-call summaries, pending arguments {chars} chars.',
  'history.evidenceTruncated': 'Some history was truncated; pending arguments are complete.',
  'history.evidenceComplete': 'No history was truncated; pending arguments are complete.',
  'history.noEvidence': 'No review evidence was constructed.',
  'history.failure.withCode': '{message} ({code})',
  'history.failure.invalidVerdict': 'The reviewer did not submit a valid verdict',
  'history.failure.roundLimit': 'The reviewer reached the tool-call round limit',
  'history.failure.timeout': 'The reviewer timed out before finishing',
  'history.failure.reviewerFailed': 'The reviewer model request failed',
  'history.failure.modelUnavailable': 'The reviewer model is currently unavailable',
  'history.failure.notConfigured': 'No complete reviewer model route is configured',
  'history.failure.evidenceUnavailable': 'The review input could not be collected',
  'history.failure.configurationInvalid': 'The reviewer configuration is invalid',
  'history.failure.historyUnavailable': 'Approval history could not be saved',
  'history.failure.cancelled': 'The approval request was cancelled',
  'history.failure.unknown': 'The review could not be completed',
  'history.failureDetail.structuredOutputNotCalled': 'The reviewer did not call structured_output.',
  'history.failureDetail.structuredOutputPlainTextNotJson':
    'The reviewer’s plain-text reply was not one valid JSON object.',
  'history.failureDetail.structuredOutputSchemaInvalid':
    'The parsed verdict JSON did not match the two-field verdict schema.',
  'history.failureDetail.unknown': 'The review could not complete ({detail}).',
  'settings.recentUserMessages.label': 'Recent user messages',
  'settings.recentToolCalls.label': 'Recent tool-call summaries',
  'settings.maxUserMessageChars.label': 'User message character limit',
  'settings.maxToolCallSummaryChars.label': 'Summary character limit',
  'settings.reviewerMaxRounds.label': 'Investigation round limit',
  'settings.reviewerReasonLanguage.label': 'Review reason language',
  'settings.reviewerReasonLanguage.auto': 'Automatic',
  'settings.reviewerReasonLanguage.zh': 'Simplified Chinese',
  'settings.reviewerReasonLanguage.en': 'English',
  'settings.reviewerTimeoutMs.label': 'Review timeout (ms)',
  'settings.failurePolicy.label': 'Failure policy',
  'settings.failurePolicy.askHuman': 'Ask a human',
  'settings.failurePolicy.deny': 'Deny',
  'settings.reviewerDenyPolicy.label': 'Reviewer denial policy',
  'settings.reviewerDenyPolicy.deny': 'Reject directly',
  'settings.reviewerDenyPolicy.askHuman': 'Send to human review',
  'permission.modeAria': 'Permission mode: {name}',
  'permission.loading': 'Loading permission options…',
  'permission.menuLabel': 'Permission mode',
  'workspaceAutoReview.label': 'Auto review (workspace)',
  'workspaceAutoReview.description': 'Independent read-only review.',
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
  let messages: Readonly<Record<string, string>> = { ...MESSAGES, ...overrides }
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
      messages = { ...MESSAGES, ...next }
    },
    notify() {
      for (const listener of [...listeners]) listener()
    },
    listenerCount: () => listeners.size,
  }
}

const T0 = 1_700_000_000_000

function makeRecord(overrides: Partial<HistoryRecord> = {}): HistoryRecord {
  return {
    schemaVersion: 1,
    id: 'r1',
    sessionId: 'session-a',
    toolName: 'read',
    callId: 'call-1',
    approvalReason: 'Need to read the file',
    arguments: '{"path":"notes.txt"}',
    createdAt: T0,
    updatedAt: T0,
    status: 'settled',
    outcome: 'allowed-once',
    decidedBy: 'reviewer',
    verdict: { decision: 'allow', reason: 'Read-only inspection is safe.' },
    failureCode: null,
    failureDetail: null,
    delegationReason: null,
    model: { provider: 'acme', model: 'reviewer-1', reasoningEffort: 'high' },
    config: {
      recentUserMessages: 6,
      recentToolCalls: 8,
      maxUserMessageChars: 2000,
      maxToolCallSummaryChars: 600,
      reviewerMaxRounds: 8,
      reviewerReasonLanguage: 'zh',
      reviewerTimeoutMs: 60000,
      failurePolicy: 'ask-human',
      reviewerDenyPolicy: 'deny',
    },
    evidence: { userMessages: 2, toolCalls: 3, pendingArgsChars: 128, truncated: false },
    usage: null,
    times: {
      requestedAt: T0,
      evidenceReadyAt: T0 + 25,
      reviewStartedAt: T0 + 30,
      verdictAt: T0 + 900,
      finishedAt: T0 + 1000,
    },
    ...overrides,
  }
}

function snapshot(records: HistoryRecord[], overrides: Partial<HistorySnapshot> = {}): HistorySnapshot {
  return { available: true, limit: 256, records, ...overrides }
}

interface HandleInternal {
  readonly handle: HistoryProjectionHandle
  readonly listeners: Set<() => void>
  disposed: boolean
}

function makeHistoryProjection(initial: Record<string, HistorySnapshot | undefined>) {
  const snapshots = new Map<string, HistorySnapshot | undefined>(Object.entries(initial))
  const active = new Map<string, Set<HandleInternal>>()
  let openCalls = 0
  let disposeCalls = 0
  let listenerTotal = 0
  const port: HistoryProjectionPort = {
    open(sessionId) {
      if (!snapshots.has(sessionId)) return undefined
      openCalls += 1
      let internals = active.get(sessionId)
      if (internals === undefined) {
        internals = new Set<HandleInternal>()
        active.set(sessionId, internals)
      }
      const internal: HandleInternal = {
        disposed: false,
        listeners: new Set<() => void>(),
        handle: undefined as unknown as HistoryProjectionHandle,
      }
      const handle: HistoryProjectionHandle = {
        getSnapshot: () => (internal.disposed ? undefined : snapshots.get(sessionId)),
        subscribe: (listener) => {
          if (internal.disposed) return () => {}
          internal.listeners.add(listener)
          listenerTotal += 1
          let activeListener = true
          return () => {
            if (!activeListener) return
            activeListener = false
            if (internal.listeners.delete(listener)) listenerTotal -= 1
          }
        },
        dispose: () => {
          if (internal.disposed) return
          internal.disposed = true
          disposeCalls += 1
          listenerTotal -= internal.listeners.size
          internal.listeners.clear()
          internals?.delete(internal)
        },
      }
      ;(internal as { handle: HistoryProjectionHandle }).handle = handle
      internals.add(internal)
      return handle
    },
  }
  return {
    port,
    set(sessionId: string, value: HistorySnapshot | undefined) {
      snapshots.set(sessionId, value)
      for (const internal of [...(active.get(sessionId) ?? [])]) {
        if (internal.disposed) continue
        for (const listener of [...internal.listeners]) listener()
      }
    },
    opened: () => openCalls,
    disposed: () => disposeCalls,
    listenerCount: () => listenerTotal,
  }
}

interface OpenCall {
  readonly sessionId: string
  readonly recordId: string | undefined
}

function makeConversation(current: string | null = 'session-a') {
  let currentId = current
  let allowSwitch = true
  const pending = new Map<string, string>()
  const listeners = new Set<() => void>()
  const calls: OpenCall[] = []
  const notify = () => {
    for (const listener of [...listeners]) listener()
  }
  const port: ConversationPort = {
    getCurrentSessionId: () => currentId,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    openApprovalView(sessionId, recordId) {
      calls.push({ sessionId, recordId })
      if (!allowSwitch) return false
      if (recordId !== undefined && recordId.length > 0) {
        pending.set(sessionId, recordId)
        notify()
      }
      return true
    },
    getPendingRecordId: (sessionId) => pending.get(sessionId) ?? null,
    consumePendingRecordId(sessionId, recordId) {
      if (pending.get(sessionId) !== recordId) return
      pending.delete(sessionId)
      notify()
    },
  }
  return {
    port,
    calls,
    listenerCount: () => listeners.size,
    setCurrent(next: string | null) {
      currentId = next
      notify()
    },
    setAllowSwitch(value: boolean) {
      allowSwitch = value
    },
    pending: (sessionId: string) => pending.get(sessionId) ?? null,
  }
}

function makeUi(
  viewport = { width: 1024, height: 768 },
  portalHost: Element | null = null,
): UiPort {
  const state = {
    portalHost,
    theme: 'light' as const,
    viewport,
  }
  return { getSnapshot: () => state, subscribe: () => () => {} }
}

function makeMutableUi(initialViewport = { width: 1200, height: 800 }) {
  let state = {
    portalHost: null,
    theme: 'light' as const,
    viewport: initialViewport,
  }
  const listeners = new Set<() => void>()
  const ui: UiPort = {
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
  return {
    ui,
    listenerCount: () => listeners.size,
    setViewport(viewport: { width: number; height: number }) {
      state = { ...state, viewport }
      for (const listener of [...listeners]) listener()
    },
  }
}

function usageOf(usage: UsageSummary): HistorySessionUsage {
  return historySessionUsage([{ usage }])
}

const RICH_USAGE: UsageSummary = {
  requests: 3,
  reported: 2,
  missing: 1,
  inputTokens: 800,
  cacheReadTokens: 500,
  cacheWriteTokens: 50,
  outputTokens: 150,
  rounds: [
    { request: 1, inputTokens: 600, cacheReadTokens: 400, outputTokens: 100 },
    { request: 3, inputTokens: 200, cacheReadTokens: 100, cacheWriteTokens: 50, outputTokens: 50 },
  ],
}

function richRecord(): HistoryRecord {
  return makeRecord({
    id: 'rich',
    toolName: 'write_file',
    callId: 'call-42',
    approvalReason: 'Write generated report',
    arguments: JSON.stringify({
      path: 'C:\\reports\\out.txt',
      content: 'a < b & <script>alert(1)</script>',
    }),
    outcome: 'rejected',
    decidedBy: 'reviewer',
    verdict: { decision: 'deny', reason: 'Writing outside the workspace is not allowed.' },
    model: { provider: 'acme', model: 'reviewer-pro', reasoningEffort: 'medium' },
    evidence: { userMessages: 7, toolCalls: 4, pendingArgsChars: 321, truncated: true },
    usage: RICH_USAGE,
    times: {
      requestedAt: T0,
      evidenceReadyAt: T0 + 20,
      reviewStartedAt: T0 + 30,
      verdictAt: T0 + 800,
      finishedAt: T0 + 2200,
    },
  })
}

afterEach(() => {
  cleanup()
})

describe('ApprovalHistoryButton', () => {
  it('reports the live record count and opens the overview dialog with focus restoration', async () => {
    const user = userEvent.setup()
    const hp = makeHistoryProjection({
      'session-a': snapshot([makeRecord(), makeRecord({ id: 'r2', toolName: 'glob' })]),
    })
    const conv = makeConversation('session-a')
    const locale = createFakeLocale()
    render(
      <ClientServicesProvider
        services={{ historyProjection: hp.port, conversation: conv.port, locale }}
      >
        <ApprovalHistoryButton sessionId="session-a" />
      </ClientServicesProvider>,
    )
    const button = screen.getByRole('button', { name: '打开审批历史，共 2 条' })
    expect(button).toHaveTextContent('审批历史')
    expect(button).toHaveAttribute('aria-haspopup', 'dialog')
    expect(button).toHaveAttribute('aria-expanded', 'false')

    act(() => {
      hp.set(
        'session-a',
        snapshot([
          makeRecord(),
          makeRecord({ id: 'r2', toolName: 'glob' }),
          makeRecord({ id: 'r3', toolName: 'bash' }),
        ]),
      )
    })
    expect(screen.getByRole('button', { name: '打开审批历史，共 3 条' })).toBe(button)

    await user.click(button)
    expect(button).toHaveAttribute('aria-expanded', 'true')
    const dialog = screen.getByRole('dialog', { name: 'Approval history' })
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    expect(dialog.querySelectorAll('.war-history-row')).toHaveLength(3)
    expect(within(dialog).getAllByText('Read-only inspection is safe.')).toHaveLength(3)

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Approval history' })).toBeNull()
    expect(document.activeElement).toBe(button)
    expect(button).toHaveAttribute('aria-expanded', 'false')
  })

  it('omits the entry without a history port and disables it when requested', () => {
    const locale = createFakeLocale()
    const conv = makeConversation('session-a')
    const { container, rerender } = render(
      <ClientServicesProvider services={{ locale, conversation: conv.port }}>
        <ApprovalHistoryButton sessionId="session-a" />
      </ClientServicesProvider>,
    )
    expect(container.querySelector('.war-history-trigger')).toBeNull()

    const hp = makeHistoryProjection({ 'session-a': snapshot([makeRecord()]) })
    rerender(
      <ClientServicesProvider
        services={{ locale, conversation: conv.port, historyProjection: hp.port }}
      >
        <ApprovalHistoryButton sessionId="session-a" disabled />
      </ClientServicesProvider>,
    )
    const disabled = screen.getByRole('button', { name: '打开审批历史，共 1 条' })
    expect(disabled).toBeDisabled()
    fireEvent.click(disabled)
    expect(screen.queryByRole('dialog', { name: 'Approval history' })).toBeNull()
  })

  it('follows the current conversation session and switches live dialog contents', async () => {
    const user = userEvent.setup()
    const hp = makeHistoryProjection({
      'session-a': snapshot([makeRecord({ id: 'a1', verdict: { decision: 'allow', reason: 'A-only reason' } })]),
      'session-b': snapshot([
        makeRecord({ id: 'b1', verdict: { decision: 'deny', reason: 'B-first reason' } }),
        makeRecord({ id: 'b2', sessionId: 'session-b', verdict: { decision: 'allow', reason: 'B-second reason' } }),
      ]),
    })
    const conv = makeConversation('session-a')
    const locale = createFakeLocale()
    render(
      <ClientServicesProvider
        services={{ historyProjection: hp.port, conversation: conv.port, locale }}
      >
        <ApprovalHistoryButton />
      </ClientServicesProvider>,
    )
    const button = screen.getByRole('button', { name: '打开审批历史，共 1 条' })
    await user.click(button)
    let dialog = screen.getByRole('dialog', { name: 'Approval history' })
    expect(within(dialog).getByText('A-only reason')).toBeInTheDocument()

    act(() => {
      conv.setCurrent('session-b')
    })
    expect(button).toHaveAccessibleName('打开审批历史，共 2 条')
    dialog = screen.getByRole('dialog', { name: 'Approval history' })
    expect(within(dialog).queryByText('A-only reason')).toBeNull()
    expect(within(dialog).getByText('B-first reason')).toBeInTheDocument()
    expect(within(dialog).getByText('B-second reason')).toBeInTheDocument()
  })

  it('can be injected into PermissionControl trailing with its disabled state', async () => {
    const hp = makeHistoryProjection({ 'session-a': snapshot([makeRecord()]) })
    const conv = makeConversation('session-a')
    const locale = createFakeLocale()
    const permissionClient: PermissionClientPort = {
      list: async () => ({
        options: [
          { value: PRESET_KEY, name: 'Auto review (workspace)', description: null },
          { value: 'read-only', name: 'Read only', description: null },
        ],
        defaultOptions: [],
        defaultPreset: 'read-only',
      }),
      setPreset: async () => {},
      subscribe: () => () => {},
    }
    render(
      <ClientServicesProvider
        services={{ permissionClient, historyProjection: hp.port, conversation: conv.port, locale }}
      >
        <PermissionControl
          sessionId="session-a"
          currentValue={PRESET_KEY}
          trailing={(state) => <ApprovalHistoryButton disabled={state.disabled} />}
        />
      </ClientServicesProvider>,
    )
    const trigger = await screen.findByRole('button', {
      name: 'Permission mode: Auto review (workspace)',
    })
    const historyButton = screen.getByRole('button', { name: '打开审批历史，共 1 条' })
    expect(trigger.nextElementSibling).toContainElement(historyButton)
    await waitFor(() => expect(historyButton).toBeEnabled())
  })
})

describe('HistoryView', () => {
  it('renders not-ready, unavailable, empty and live updated states', () => {
    const hp = makeHistoryProjection({ 'session-a': undefined })
    const locale = createFakeLocale()
    render(<HistoryView sessionId="session-a" historyProjection={hp.port} locale={locale} />)
    expect(screen.getByText(MESSAGES['history.notReady']!)).toBeInTheDocument()

    act(() => {
      hp.set('session-a', { available: false, limit: 0, records: [] })
    })
    expect(screen.getByText(MESSAGES['history.unavailable']!)).toBeInTheDocument()

    act(() => {
      hp.set('session-a', snapshot([]))
    })
    expect(screen.getByText('No approval records yet')).toBeInTheDocument()
    expect(screen.queryByText(/Only calls that actually require approval/)).toBeNull()

    act(() => {
      hp.set('session-a', snapshot([makeRecord()]))
    })
    expect(screen.getByText('Auto review approvals')).toBeInTheDocument()
    expect(screen.queryByText(/up to 256 records/)).toBeNull()
    expect(document.querySelectorAll('.war-history-row')).toHaveLength(1)
  })

  it('filters by result groups and searches case-insensitively without mutating records', async () => {
    const user = userEvent.setup()
    const records: HistoryRecord[] = [
      makeRecord({ id: 'allowed', toolName: 'read', callId: 'call-read' }),
      makeRecord({
        id: 'denied',
        toolName: 'glob',
        callId: 'call-GLOB',
        verdict: { decision: 'deny', reason: 'Secret leaks are forbidden' },
        outcome: 'rejected',
      }),
      makeRecord({
        id: 'human',
        status: 'delegated',
        outcome: null,
        decidedBy: null,
        verdict: null,
        delegationReason: 'consecutive-denials',
        toolName: 'bash',
        callId: 'call-bash',
      }),
      makeRecord({
        id: 'cancelled',
        outcome: 'cancelled',
        decidedBy: 'system',
        verdict: null,
        toolName: 'write',
        callId: 'call-write',
      }),
    ]
    const before = JSON.stringify(records)
    Object.freeze(records)
    for (const record of records) Object.freeze(record)
    const hp = makeHistoryProjection({ 'session-a': snapshot(records) })
    const locale = createFakeLocale()
    const { container } = render(
      <HistoryView sessionId="session-a" historyProjection={hp.port} locale={locale} />,
    )
    const rows = () => container.querySelectorAll('.war-history-row')
    expect(rows()).toHaveLength(4)
    const filter = (name: string) => screen.getByRole('button', { name })
    expect(filter('All 4')).toHaveAttribute('aria-pressed', 'true')
    expect(filter('Denied 1')).toHaveAttribute('aria-pressed', 'false')

    await user.click(filter('Denied 1'))
    expect(rows()).toHaveLength(1)
    expect(rows()[0]).toHaveTextContent('glob')
    expect(rows()[0]).toHaveTextContent('Secret leaks are forbidden')
    expect(filter('Denied 1')).toHaveAttribute('aria-pressed', 'true')

    await user.click(filter('Sent to human 1'))
    expect(rows()).toHaveLength(1)
    expect(rows()[0]).toHaveTextContent('bash')
    expect(rows()[0]).toHaveTextContent('Consecutive-denial protection; sent to a human')

    const search = screen.getByRole('searchbox', { name: MESSAGES['history.searchPlaceholder']! })
    await user.click(filter('All 4'))
    await user.type(search, 'GLOB')
    expect(rows()).toHaveLength(1)
    expect(rows()[0]).toHaveTextContent('glob')
    expect(filter('Denied 1')).toHaveTextContent('Denied 1')
    await user.click(filter('Sent to human 1'))
    expect(rows()).toHaveLength(0)
    expect(screen.getByText(MESSAGES['history.noMatch']!)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: MESSAGES['history.clearFilters']! }))
    expect(rows()).toHaveLength(4)
    expect(search).toHaveValue('')
    expect(filter('All 4')).toHaveAttribute('aria-pressed', 'true')
    expect(JSON.stringify(records)).toBe(before)
  })

  it('selects records by mouse, Enter and Space and shows detail in a separate pane', async () => {
    const user = userEvent.setup()
    const records = [
      makeRecord({ id: 'allowed', toolName: 'read' }),
      makeRecord({
        id: 'human',
        status: 'delegated',
        outcome: null,
        decidedBy: null,
        verdict: null,
        delegationReason: 'consecutive-denials',
        toolName: 'bash',
        callId: 'call-bash',
      }),
    ]
    const hp = makeHistoryProjection({ 'session-a': snapshot(records) })
    const locale = createFakeLocale()
    const { container } = render(
      <HistoryView sessionId="session-a" historyProjection={hp.port} locale={locale} />,
    )
    const detailPane = container.querySelector('.war-history-pane-detail')!
    expect(detailPane).toHaveTextContent(MESSAGES['history.selectHint']!)
    expect(container.querySelector('.war-history-full')).toBeNull()

    const rows = () => container.querySelectorAll<HTMLElement>('.war-history-row')
    const openButton = (index: number) => rows()[index]!.querySelector<HTMLButtonElement>('.war-history-row-open')!
    await user.click(openButton(0))
    expect(openButton(0)).toHaveAttribute('aria-pressed', 'true')
    expect(rows()[0]).toHaveClass('is-selected')
    expect(detailPane.querySelector('.war-history-full')).not.toBeNull()
    expect(detailPane).toHaveTextContent('Read-only inspection is safe.')
    expect(detailPane).toHaveTextContent('Review model')
    expect(container.querySelector('.war-history-workspace')).toHaveClass('is-detail-open')

    openButton(1).focus()
    await user.keyboard('{Enter}')
    expect(openButton(1)).toHaveAttribute('aria-pressed', 'true')
    expect(detailPane).toHaveTextContent('Consecutive-denial protection; sent to a human')
    expect(detailPane).toHaveTextContent('bash')

    openButton(0).focus()
    await user.keyboard(' ')
    expect(openButton(0)).toHaveAttribute('aria-pressed', 'true')
    expect(detailPane).toHaveTextContent('Read-only inspection is safe.')

    // 点击详情内的返回（窄屏）只收起详情，不清除选中记录。
    const back = container.querySelector<HTMLButtonElement>('.war-history-mobile-back')!
    await user.click(back)
    expect(container.querySelector('.war-history-workspace')).not.toHaveClass('is-detail-open')
    expect(detailPane).toHaveTextContent('Read-only inspection is safe.')
  })

  it('moves focus between list and detail when the narrow layout hides the focused pane', async () => {
    const user = userEvent.setup()
    const hp = makeHistoryProjection({
      'session-a': snapshot([
        makeRecord({ id: 'allowed', toolName: 'read' }),
        makeRecord({
          id: 'human',
          status: 'delegated',
          outcome: null,
          decidedBy: null,
          verdict: null,
          delegationReason: 'consecutive-denials',
          toolName: 'bash',
          callId: 'call-bash',
        }),
      ]),
    })
    const locale = createFakeLocale()
    const mutable = makeMutableUi({ width: 1200, height: 800 })
    const { container, unmount } = render(
      <HistoryView
        sessionId="session-a"
        historyProjection={hp.port}
        locale={locale}
        ui={mutable.ui}
      />,
    )
    const rowButtons = () =>
      Array.from(container.querySelectorAll<HTMLButtonElement>('.war-history-row-open'))
    const back = () => container.querySelector<HTMLButtonElement>('.war-history-mobile-back')!
    const detailPane = () => container.querySelector<HTMLDivElement>('.war-history-pane-detail')!
    const expectFocusInDetail = (): void => {
      const active = document.activeElement
      expect(active === back() || active === detailPane() || detailPane().contains(active)).toBe(true)
    }
    // jsdom 的可见性/可聚焦性判断使用 window.innerWidth 评估样式表中的媒体查询；
    // 同步设置它，使窄屏 CSS 规则与注入的 UiPort 视口一致。
    const applyViewport = (width: number): void => {
      Object.defineProperty(window, 'innerWidth', {
        value: width,
        configurable: true,
        writable: true,
      })
      mutable.setViewport({ width, height: 800 })
    }

    // 宽屏：两栏都可见，选中记录不强制抢走列表行的焦点。
    await user.click(rowButtons()[0]!)
    expect(document.activeElement).toBe(rowButtons()[0])
    expect(container.querySelector('.war-history-full')).toHaveTextContent(
      'Read-only inspection is safe.',
    )

    // 视口收窄：详情已打开而列表被 CSS 隐藏，焦点从列表行移到详情返回按钮。
    act(() => {
      applyViewport(700)
    })
    expectFocusInDetail()
    expect(mutable.listenerCount()).toBeGreaterThan(0)

    // 窄屏返回：详情隐藏、列表显示，焦点回到当前选中行。
    await user.click(back())
    expect(document.activeElement).toBe(rowButtons()[0])
    expect(rowButtons()[0]).toHaveAttribute('aria-pressed', 'true')
    expect(rowButtons()[0]).toHaveClass('war-history-row-open')

    // 窄屏选中另一条记录：焦点的列表行将被隐藏，焦点移到详情返回按钮。
    await user.click(rowButtons()[1]!)
    expect(container.querySelector('.war-history-full')).toHaveTextContent('bash')
    expectFocusInDetail()
    const focusedInDetail = document.activeElement

    // 放宽：两栏都可见，不打断当前焦点。
    act(() => {
      applyViewport(1200)
    })
    expect(document.activeElement).toBe(focusedInDetail)

    // 宽屏下收起详情后焦点仍在详情内；再次收窄时详情被隐藏，焦点回到选中行走廊。
    await user.click(back())
    act(() => {
      applyViewport(700)
    })
    expect(document.activeElement).toBe(rowButtons()[1])
    unmount()
    expect(mutable.listenerCount()).toBe(0)
    Object.defineProperty(window, 'innerWidth', { value: 1024, configurable: true, writable: true })
  })

  it('consumes Escape for an open usage popover even after focus moves to another control', async () => {
    const user = userEvent.setup()
    const hp = makeHistoryProjection({
      'session-a': snapshot([makeRecord({ id: 'with-usage', usage: RICH_USAGE })]),
    })
    const locale = createFakeLocale()
    const runtimeUi = createUiPort(undefined, { window: null, portalHost: null })
    const view = render(
      <ClientServicesProvider services={{ ui: runtimeUi, locale }}>
        <HistoryView
          sessionId="session-a"
          historyProjection={hp.port}
          locale={locale}
          ui={runtimeUi}
        />
      </ClientServicesProvider>,
    )
    const row = view.container.querySelector<HTMLElement>('.war-history-row')!
    const pill = within(row).getByRole('button', {
      name: 'Token usage: 1.5K tok · Cache hit 37%',
    })
    await user.click(pill)
    expect(screen.getByRole('dialog', { name: 'Token usage' })).toBeInTheDocument()

    const filter = screen.getByRole('button', { name: 'All 1' })
    filter.focus()
    expect(document.activeElement).toBe(filter)
    fireEvent.keyDown(filter, { key: 'Escape', bubbles: true, cancelable: true })
    expect(screen.queryByRole('dialog', { name: 'Token usage' })).toBeNull()
    expect(pill).toHaveAttribute('aria-expanded', 'false')
    expect(document.activeElement).toBe(pill)
    view.unmount()
    runtimeUi.dispose()
  })

  it('switches sessions, disposes handles and resets selection', () => {
    const hp = makeHistoryProjection({
      'session-a': snapshot([makeRecord({ id: 'a1' }), makeRecord({ id: 'a2', toolName: 'glob' })]),
      'session-b': snapshot([makeRecord({ id: 'b1', sessionId: 'session-b', toolName: 'bash' })]),
    })
    const locale = createFakeLocale()
    const conv = makeConversation('session-a')
    const { container, rerender, unmount } = render(
      <HistoryView
        sessionId="session-a"
        historyProjection={hp.port}
        conversation={conv.port}
        locale={locale}
      />,
    )
    expect(container.querySelectorAll('.war-history-row')).toHaveLength(2)
    fireEvent.click(container.querySelectorAll('.war-history-row')[0]!)
    expect(container.querySelector('.war-history-full')).not.toBeNull()

    rerender(
      <HistoryView
        sessionId="session-b"
        historyProjection={hp.port}
        conversation={conv.port}
        locale={locale}
      />,
    )
    expect(container.querySelectorAll('.war-history-row')).toHaveLength(1)
    expect(container.querySelector('.war-history-row')).toHaveTextContent('bash')
    expect(container.querySelector('.war-history-full')).toBeNull()
    expect(hp.disposed()).toBe(1)
    expect(hp.listenerCount()).toBe(1)

    act(() => {
      hp.set('session-a', snapshot([makeRecord({ id: 'a1' })]))
    })
    expect(container.querySelector('.war-history-row')).toHaveTextContent('bash')
    act(() => {
      hp.set('session-b', snapshot([]))
    })
    expect(screen.getByText('No approval records yet')).toBeInTheDocument()

    rerender(
      <HistoryView
        sessionId="session-c"
        historyProjection={hp.port}
        conversation={conv.port}
        locale={locale}
      />,
    )
    expect(screen.getByText(MESSAGES['history.notReady']!)).toBeInTheDocument()
    expect(hp.listenerCount()).toBe(0)
    unmount()
    expect(hp.listenerCount()).toBe(0)
    expect(conv.listenerCount()).toBe(0)
    expect(locale.listenerCount()).toBe(0)
  })

  it('selects the pending target, consumes it only when found and resets filters', async () => {
    const user = userEvent.setup()
    const hp = makeHistoryProjection({
      'session-a': snapshot([
        makeRecord({ id: 'allowed' }),
        makeRecord({
          id: 'human',
          status: 'delegated',
          outcome: null,
          decidedBy: null,
          verdict: null,
          delegationReason: 'consecutive-denials',
          toolName: 'bash',
        }),
      ]),
    })
    const conv = makeConversation('session-a')
    const locale = createFakeLocale()
    const { container } = render(
      <HistoryView
        sessionId="session-a"
        historyProjection={hp.port}
        conversation={conv.port}
        locale={locale}
      />,
    )
    expect(container.querySelector('.war-history-full')).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Denied 0' }))
    await user.type(screen.getByRole('searchbox'), 'zzz')
    expect(screen.getByText(MESSAGES['history.noMatch']!)).toBeInTheDocument()

    act(() => {
      conv.port.openApprovalView('session-a', 'human')
    })
    await waitFor(() => {
      expect(container.querySelector('.war-history-full')).not.toBeNull()
    })
    expect(container.querySelector('.war-history-full')).toHaveTextContent('bash')
    expect(screen.getByRole('button', { name: 'All 2' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('searchbox')).toHaveValue('')
    expect(conv.pending('session-a')).toBeNull()
    expect(container.querySelectorAll('.war-history-row')[1]!.querySelector('.war-history-row-open')).toHaveAttribute(
      'aria-pressed',
      'true',
    )
  })

  it('keeps a missing pending target across remounts until its record appears', () => {
    const hp = makeHistoryProjection({ 'session-a': snapshot([makeRecord({ id: 'allowed' })]) })
    const conv = makeConversation('session-a')
    const locale = createFakeLocale()
    conv.port.openApprovalView('session-a', 'ghost')
    const first = render(
      <HistoryView
        sessionId="session-a"
        historyProjection={hp.port}
        conversation={conv.port}
        locale={locale}
      />,
    )
    expect(screen.getByText('Target record ghost is not available yet.')).toBeInTheDocument()
    expect(first.container.querySelector('.war-history-full')).toBeNull()
    expect(conv.pending('session-a')).toBe('ghost')
    first.unmount()
    expect(conv.pending('session-a')).toBe('ghost')

    const ghost = makeRecord({ id: 'ghost', toolName: 'bash', sessionId: 'session-a' })
    const second = render(
      <HistoryView
        sessionId="session-a"
        historyProjection={hp.port}
        conversation={conv.port}
        locale={locale}
      />,
    )
    expect(second.container.querySelector('.war-history-full')).toBeNull()
    act(() => {
      hp.set('session-a', snapshot([makeRecord({ id: 'allowed' }), ghost]))
    })
    expect(second.container.querySelector('.war-history-full')).not.toBeNull()
    expect(second.container.querySelector('.war-history-full')).toHaveTextContent('bash')
    expect(conv.pending('session-a')).toBeNull()
    expect(screen.queryByText(/Target record ghost/)).toBeNull()
  })
})

describe('HistoryDialog', () => {
  it('is closed when open is false', () => {
    const hp = makeHistoryProjection({ 'session-a': snapshot([makeRecord()]) })
    const locale = createFakeLocale()
    const { container } = render(
      <HistoryDialog
        open={false}
        sessionId="session-a"
        historyProjection={hp.port}
        locale={locale}
        onClose={() => {}}
      />,
    )
    expect(container).toBeEmptyDOMElement()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('opens records by click, Enter and Space and navigates back from compact detail', async () => {
    const user = userEvent.setup()
    const hp = makeHistoryProjection({
      'session-a': snapshot([
        makeRecord({ id: 'allowed', toolName: 'read' }),
        makeRecord({
          id: 'human',
          status: 'delegated',
          outcome: null,
          decidedBy: null,
          verdict: null,
          delegationReason: 'consecutive-denials',
          toolName: 'bash',
        }),
      ]),
    })
    const locale = createFakeLocale()
    const onClose = vi.fn()
    render(
      <HistoryDialog
        open
        sessionId="session-a"
        historyProjection={hp.port}
        locale={locale}
        onClose={onClose}
      />,
    )
    const dialog = screen.getByRole('dialog', { name: 'Approval history' })
    const cards = dialog.querySelectorAll<HTMLElement>('.war-history-row')
    expect(cards).toHaveLength(2)
    expect(dialog.querySelector('.war-history-full')).toBeNull()

    fireEvent.click(cards[0]!)
    expect(dialog.querySelector('.war-history-compact')).not.toBeNull()
    expect(within(dialog).getByText('Read-only inspection is safe.')).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'View full record' })).toBeInTheDocument()
    const back = within(dialog).getAllByRole('button', { name: 'Back' })
    expect(back.length).toBeGreaterThan(0)
    fireEvent.click(back[0]!)
    expect(dialog.querySelector('.war-history-compact')).toBeNull()
    expect(dialog.querySelectorAll('.war-history-row')).toHaveLength(2)

    const fresh = dialog.querySelectorAll<HTMLElement>('.war-history-row')[1]!
    const freshButton = fresh.querySelector<HTMLButtonElement>('.war-history-row-open')!
    expect(fresh).not.toHaveAttribute('role')
    expect(freshButton.contains(fresh.querySelector('.war-usage-pill'))).toBe(false)
    freshButton.focus()
    await user.keyboard('{Enter}')
    expect(dialog.querySelector('.war-history-compact')).toHaveTextContent('bash')
    expect(dialog.querySelector('.war-history-compact')).toHaveTextContent(
      'Consecutive-denial protection; sent to a human',
    )
    fireEvent.click(within(dialog).getAllByRole('button', { name: 'Back' })[0]!)

    const firstAgain = dialog.querySelectorAll<HTMLElement>('.war-history-row')[0]!
    const firstButton = firstAgain.querySelector<HTMLButtonElement>('.war-history-row-open')!
    expect(firstAgain.querySelectorAll('button button')).toHaveLength(0)
    expect(firstButton.contains(firstAgain.querySelector('.war-usage-pill'))).toBe(false)
    firstButton.focus()
    await user.keyboard(' ')
    expect(dialog.querySelector('.war-history-compact')).toHaveTextContent('read')
    expect(onClose).not.toHaveBeenCalled()
    expect(hp.disposed()).toBe(0)
  })

  it('switches to the approvals view with the target id, and reports failed jumps inline', async () => {
    const user = userEvent.setup()
    const target = makeRecord({ id: 'target-record', toolName: 'bash' })
    const hp = makeHistoryProjection({ 'session-a': snapshot([target]) })
    const conv = makeConversation('session-a')
    const locale = createFakeLocale()
    const onClose = vi.fn()
    render(
      <HistoryDialog
        open
        sessionId="session-a"
        historyProjection={hp.port}
        conversation={conv.port}
        locale={locale}
        onClose={onClose}
      />,
    )
    const dialog = screen.getByRole('dialog', { name: 'Approval history' })
    fireEvent.click(dialog.querySelector('.war-history-row')!)
    conv.setAllowSwitch(false)
    await user.click(within(dialog).getByRole('button', { name: 'View full record' }))
    expect(conv.calls).toEqual([{ sessionId: 'session-a', recordId: 'target-record' }])
    expect(within(dialog).getByRole('alert')).toHaveTextContent(
      'Could not switch to the Approvals tab.',
    )
    expect(onClose).not.toHaveBeenCalled()
    expect(dialog.querySelector('.war-history-compact')).not.toBeNull()
    expect(conv.pending('session-a')).toBeNull()

    conv.setAllowSwitch(true)
    await user.click(within(dialog).getByRole('button', { name: 'View full record' }))
    expect(conv.calls).toHaveLength(2)
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(conv.pending('session-a')).toBe('target-record')

    const view = render(
      <HistoryView
        sessionId="session-a"
        historyProjection={hp.port}
        conversation={conv.port}
        locale={locale}
      />,
    )
    expect(view.container.querySelector('.war-history-full')).toHaveTextContent('bash')
    expect(conv.pending('session-a')).toBeNull()
  })

  it('closes on Escape and restores focus to the opener', async () => {
    const user = userEvent.setup()
    const hp = makeHistoryProjection({ 'session-a': snapshot([makeRecord()]) })
    const locale = createFakeLocale()
    function Harness() {
      const [open, setOpen] = useState(false)
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            open-history
          </button>
          <HistoryDialog
            open={open}
            sessionId="session-a"
            historyProjection={hp.port}
            locale={locale}
            onClose={() => setOpen(false)}
          />
        </>
      )
    }
    render(<Harness />)
    const opener = screen.getByRole('button', { name: 'open-history' })
    await user.click(opener)
    const dialog = screen.getByRole('dialog', { name: 'Approval history' })
    expect(document.activeElement).toBe(
      within(dialog).getByRole('button', { name: 'Close approval history' }),
    )
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Approval history' })).toBeNull()
    expect(document.activeElement).toBe(opener)
    expect(hp.listenerCount()).toBe(0)
  })

  it('places the close button in the modal header at the top right and omits empty-state helper copy', () => {
    const hp = makeHistoryProjection({ 'session-a': snapshot([]) })
    const locale = createFakeLocale()
    render(
      <HistoryDialog
        open
        sessionId="session-a"
        historyProjection={hp.port}
        locale={locale}
        onClose={() => {}}
      />,
    )
    const dialog = screen.getByRole('dialog', { name: 'Approval history' })
    const title = within(dialog).getByRole('heading', { name: 'Approval history' })
    const close = within(dialog).getByRole('button', { name: 'Close approval history' })
    const header = title.parentElement

    expect(dialog.firstElementChild).toBe(header)
    expect(header).toHaveClass('war-modal-head')
    expect(header?.firstElementChild).toBe(title)
    expect(header?.lastElementChild).toBe(close)
    expect(close.closest('.war-history-dialog-toolbar')).toBeNull()
    expect(within(dialog).getByText('No approval records yet')).toBeInTheDocument()
    expect(within(dialog).queryByText(/Only calls that actually require approval/)).toBeNull()
  })

  it('closes only the usage popover on Escape or an inside click without opening the card or dialog', async () => {
    const user = userEvent.setup()
    const hp = makeHistoryProjection({
      'session-a': snapshot([makeRecord({ id: 'with-usage', usage: RICH_USAGE })]),
    })
    const locale = createFakeLocale()
    render(
      <HistoryDialog
        open
        sessionId="session-a"
        historyProjection={hp.port}
        locale={locale}
        ui={makeUi()}
        onClose={() => {}}
      />,
    )
    const dialog = screen.getByRole('dialog', { name: 'Approval history' })
    const pill = within(dialog).getByRole('button', {
      name: 'Token usage: 1.5K tok · Cache hit 37%',
    })
    await user.click(pill)
    expect(screen.getByRole('dialog', { name: 'Token usage' })).toBeInTheDocument()
    expect(dialog.querySelector('.war-history-compact')).toBeNull()
    expect(dialog.querySelector('.war-history-row')).not.toHaveAttribute('role')
    expect(dialog.querySelector('.war-history-row-open')).toHaveAttribute('aria-pressed', 'false')

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Token usage' })).toBeNull()
    expect(screen.getByRole('dialog', { name: 'Approval history' })).toBe(dialog)
    expect(document.activeElement).toBe(pill)

    await user.click(pill)
    expect(screen.getByRole('dialog', { name: 'Token usage' })).toBeInTheDocument()
    const backdrop = document.querySelector<HTMLElement>('.war-usage-backdrop')
    expect(backdrop).not.toBeNull()
    fireEvent.mouseDown(backdrop!)
    expect(screen.queryByRole('dialog', { name: 'Token usage' })).toBeNull()
    expect(screen.getByRole('dialog', { name: 'Approval history' })).toBe(dialog)
    expect(dialog.querySelector('.war-history-compact')).toBeNull()
  })

  it('consumes Escape for an open usage popover at the UI layer before Dialog, even when focus is elsewhere', async () => {
    const user = userEvent.setup()
    const hp = makeHistoryProjection({
      'session-a': snapshot([makeRecord({ id: 'with-usage', usage: RICH_USAGE })]),
    })
    const locale = createFakeLocale()
    const runtimeUi = createUiPort(undefined, { window: null, portalHost: null })
    const onClose = vi.fn()
    const { unmount } = render(
      <ClientServicesProvider services={{ ui: runtimeUi, locale }}>
        <HistoryDialog
          open
          sessionId="session-a"
          historyProjection={hp.port}
          locale={locale}
          ui={runtimeUi}
          onClose={onClose}
        />
      </ClientServicesProvider>,
    )
    const dialog = screen.getByRole('dialog', { name: 'Approval history' })
    const pill = within(dialog).getByRole('button', {
      name: 'Token usage: 1.5K tok · Cache hit 37%',
    })
    await user.click(pill)
    expect(screen.getByRole('dialog', { name: 'Token usage' })).toBeInTheDocument()

    // 焦点移到弹窗的关闭按钮（在用量胶囊之外）后再按 Escape。
    const close = within(dialog).getByRole('button', { name: 'Close approval history' })
    close.focus()
    expect(document.activeElement).toBe(close)
    fireEvent.keyDown(close, { key: 'Escape', bubbles: true, cancelable: true })
    expect(screen.queryByRole('dialog', { name: 'Token usage' })).toBeNull()
    expect(screen.getByRole('dialog', { name: 'Approval history' })).toBe(dialog)
    expect(onClose).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(pill)

    // 弹层关闭后退订已释放；第二次 Escape 才由 Dialog 处理。
    fireEvent.keyDown(pill, { key: 'Escape', bubbles: true, cancelable: true })
    expect(onClose).toHaveBeenCalledTimes(1)
    unmount()
    runtimeUi.dispose()
  })
})

describe('UsagePill and record cards', () => {
  it('shows time only today and a localized date with time on cards for earlier days', () => {
    const now = new Date(2026, 11, 24, 18, 30).getTime()
    const today = new Date(2026, 11, 24, 10, 25).getTime()
    const earlier = new Date(2026, 10, 20, 9, 5).getTime()
    const zh = { ...createFakeLocale(), getLanguage: () => 'zh-CN' } as LocalePort
    const en = { ...createFakeLocale(), getLanguage: () => 'en-US' } as LocalePort

    const expectedZhToday = new Date(today).toLocaleTimeString('zh-CN', {
      hour: '2-digit',
      minute: '2-digit',
    })
    expect(formatHistoryTime(today, false, zh, now)).toBe(expectedZhToday)
    expect(formatHistoryTime(today, false, zh, now)).not.toContain('2026')
    const expectedZhEarlier = new Date(earlier).toLocaleString('zh-CN', {
      dateStyle: 'short',
      timeStyle: 'short',
    })
    expect(formatHistoryTime(earlier, false, zh, now)).toBe(expectedZhEarlier)
    expect(expectedZhEarlier).toContain('2026')
    const expectedEnEarlier = new Date(earlier).toLocaleString('en-US', {
      dateStyle: 'short',
      timeStyle: 'short',
    })
    expect(formatHistoryTime(earlier, false, en, now)).toBe(expectedEnEarlier)

    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(now)
    try {
      const record = makeRecord({
        id: 'earlier-record',
        createdAt: earlier,
        times: { requestedAt: earlier, finishedAt: earlier },
      })
      const card = render(
        <HistoryRecordCard
          record={record}
          locale={zh}
          ui={makeUi()}
          onSelect={() => {}}
        />,
      )
      expect(card.container.querySelector('time.war-history-time')).toHaveTextContent(
        expectedZhEarlier,
      )
      card.unmount()

      const todayRecord = makeRecord({
        id: 'today-record',
        createdAt: today,
        times: { requestedAt: today, finishedAt: today },
      })
      const todayCard = render(
        <HistoryRecordCard
          record={todayRecord}
          locale={zh}
          ui={makeUi()}
          onSelect={() => {}}
        />,
      )
      expect(todayCard.container.querySelector('time.war-history-time')).toHaveTextContent(
        expectedZhToday,
      )
      expect(todayCard.container.querySelector('time.war-history-time')).not.toHaveTextContent(
        '2026',
      )
    } finally {
      nowSpy.mockRestore()
    }
  })

  it('shows compact reading, exact popover rows, hides zero cache write and does not open the card', async () => {
    const user = userEvent.setup()
    const locale = createFakeLocale()
    const record = makeRecord({ id: 'with-usage', usage: RICH_USAGE })
    const onSelect = vi.fn()
    const { container } = render(
      <HistoryRecordCard record={record} locale={locale} ui={makeUi()} onSelect={onSelect} />,
    )
    const row = container.querySelector<HTMLElement>('.war-history-row')!
    expect(row).not.toHaveAttribute('role')
    expect(row).not.toHaveAttribute('tabindex')
    const pill = screen.getByRole('button', {
      name: 'Token usage: 1.5K tok · Cache hit 37%',
    })
    const openButton = within(row).getByRole('button', { name: /Allowed automatically/ })
    expect(openButton).toHaveClass('war-history-row-open')
    expect(row.querySelectorAll('button button')).toHaveLength(0)
    expect(openButton.contains(pill)).toBe(false)
    expect(pill.parentElement?.parentElement).toBe(row)
    const body = row.querySelector<HTMLElement>('.war-history-row-body')!
    expect(body.parentElement).toBe(row)
    expect(openButton.contains(body)).toBe(false)
    expect(openButton).toHaveTextContent('Allowed automatically')
    expect(openButton).not.toHaveTextContent('Read-only inspection is safe.')
    expect(body).toHaveTextContent('Review model')
    expect(body).toHaveTextContent('Read-only inspection is safe.')
    expect(pill).toHaveAttribute('aria-haspopup', 'dialog')
    expect(pill).toHaveAttribute('aria-expanded', 'false')
    expect(pill).toHaveTextContent('1.5K tok')
    expect(pill).toHaveTextContent('Cache hit 37%')

    await user.click(pill)
    expect(pill).toHaveAttribute('aria-expanded', 'true')
    expect(onSelect).not.toHaveBeenCalled()
    const popup = screen.getByRole('dialog', { name: 'Token usage' })
    expect(within(popup).getByText('Total')).toBeInTheDocument()
    expect(within(popup).getByText('1,500 tok')).toBeInTheDocument()
    expect(within(popup).getByText('Cache hit')).toBeInTheDocument()
    expect(within(popup).getByText('37%')).toBeInTheDocument()
    expect(within(popup).getByText('Uncached input')).toBeInTheDocument()
    expect(within(popup).getByText('800 tok')).toBeInTheDocument()
    expect(within(popup).getByText('Cache read')).toBeInTheDocument()
    expect(within(popup).getByText('500 tok')).toBeInTheDocument()
    expect(within(popup).getByText('Cache write')).toBeInTheDocument()
    expect(within(popup).getByText('50 tok')).toBeInTheDocument()
    expect(within(popup).getByText('Output')).toBeInTheDocument()
    expect(within(popup).getByText('150 tok')).toBeInTheDocument()

    act(() => {
      locale.setMessages({ 'history.usage.total': '总计' })
      locale.notify()
    })
    expect(within(screen.getByRole('dialog', { name: 'Token usage' })).getByText('总计')).toBeInTheDocument()

    const backdrop = document.querySelector<HTMLElement>('.war-usage-backdrop')
    expect(backdrop).not.toBeNull()
    fireEvent.mouseDown(backdrop!)
    expect(screen.queryByRole('dialog', { name: 'Token usage' })).toBeNull()
    expect(pill).toHaveAttribute('aria-expanded', 'false')

    pill.focus()
    await user.keyboard('{Enter}')
    expect(screen.getByRole('dialog', { name: 'Token usage' })).toBeInTheDocument()
    expect(onSelect).not.toHaveBeenCalled()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Token usage' })).toBeNull()
    expect(document.activeElement).toBe(pill)
    expect(onSelect).not.toHaveBeenCalled()

    openButton.focus()
    await user.keyboard('{Enter}')
    expect(onSelect).toHaveBeenCalledTimes(1)
    expect(onSelect).toHaveBeenCalledWith('with-usage')
    await user.keyboard(' ')
    expect(onSelect).toHaveBeenCalledTimes(2)
    fireEvent.click(row)
    expect(onSelect).toHaveBeenCalledTimes(3)
  })

  it('omits zero cache write and null cache hit rows and renders nothing without data', async () => {
    const user = userEvent.setup()
    const locale = createFakeLocale()
    const noCacheWrite = usageOf({
      requests: 1,
      reported: 1,
      missing: 0,
      inputTokens: 800,
      cacheReadTokens: 500,
      outputTokens: 150,
      rounds: [{ request: 1, inputTokens: 800, cacheReadTokens: 500, outputTokens: 150 }],
    })
    const noPrompt = usageOf({
      requests: 1,
      reported: 1,
      missing: 0,
      outputTokens: 5,
      rounds: [{ request: 1, outputTokens: 5 }],
    })
    const noData = usageOf({ requests: 1, reported: 0, missing: 1, rounds: [] })
    expect(noData.hasData).toBe(false)
    const empty = render(<UsagePill usage={noData} locale={locale} />)
    expect(empty.container).toBeEmptyDOMElement()
    empty.unmount()

    const { rerender } = render(<UsagePill usage={noCacheWrite} locale={locale} />)
    await user.click(screen.getByRole('button', { name: /^Token usage:/ }))
    let popup = screen.getByRole('dialog', { name: 'Token usage' })
    expect(within(popup).queryByText('Cache write')).toBeNull()
    expect(within(popup).getByText('Cache hit')).toBeInTheDocument()
    fireEvent.mouseDown(document.querySelector<HTMLElement>('.war-usage-backdrop')!)

    rerender(<UsagePill usage={noPrompt} locale={locale} />)
    await user.click(screen.getByRole('button', { name: /^Token usage:/ }))
    popup = screen.getByRole('dialog', { name: 'Token usage' })
    expect(within(popup).queryByText('Cache hit')).toBeNull()
    expect(within(popup).queryByText('Cache write')).toBeNull()
    expect(within(popup).getAllByText('5 tok').length).toBeGreaterThan(0)

    const big = usageOf({
      requests: 1,
      reported: 1,
      missing: 0,
      inputTokens: 1_250_000,
      outputTokens: 10,
      rounds: [{ request: 1, inputTokens: 1_250_000, outputTokens: 10 }],
    })
    const other = render(<UsagePill usage={big} locale={locale} />)
    expect(other.getByRole('button', { name: /1\.3M tok/ })).toBeInTheDocument()
  })

  it('hides cache hit when cacheRead was not reported, but keeps an explicitly reported 0%', async () => {
    const user = userEvent.setup()
    const locale = createFakeLocale()
    const inputOnlyUsage: UsageSummary = {
      requests: 1,
      reported: 1,
      missing: 0,
      inputTokens: 700,
      outputTokens: 30,
      rounds: [{ request: 1, inputTokens: 700, outputTokens: 30 }],
    }
    const inputOnlyAggregate = usageOf(inputOnlyUsage)
    // domain 对“未报告缓存读取”的输入型用量会算出 '0'，界面必须结合报告字段遮蔽。
    expect(inputOnlyAggregate.cacheHitPercent).toBe('0')

    const record = makeRecord({ id: 'input-only', usage: inputOnlyUsage })
    const first = render(
      <HistoryRecordCard record={record} locale={locale} ui={makeUi()} onSelect={() => {}} />,
    )
    const pill = screen.getByRole('button', { name: 'Token usage: 730 tok' })
    expect(pill).not.toHaveTextContent('Cache hit')
    expect(pill).not.toHaveTextContent('0%')
    await user.click(pill)
    const popup = screen.getByRole('dialog', { name: 'Token usage' })
    expect(within(popup).queryByText('Cache hit')).toBeNull()
    expect(within(popup).queryByText('0%')).toBeNull()
    await user.keyboard('{Escape}')
    first.unmount()

    // 直接使用 UsagePill（没有 reportedFields）时也不能把未知的缓存读取暗示为 0%。
    const direct = render(<UsagePill usage={inputOnlyAggregate} locale={locale} />)
    const directPill = direct.getByRole('button', { name: 'Token usage: 730 tok' })
    expect(directPill).not.toHaveTextContent('Cache hit')
    await user.click(directPill)
    const directPopup = screen.getByRole('dialog', { name: 'Token usage' })
    expect(within(directPopup).queryByText('Cache hit')).toBeNull()
    await user.keyboard('{Escape}')
    direct.unmount()

    // 明确报告了 cacheReadTokens=0 时，0% 是真实读数，应保留显示。
    const explicitZero: UsageSummary = {
      requests: 1,
      reported: 1,
      missing: 0,
      inputTokens: 700,
      cacheReadTokens: 0,
      outputTokens: 30,
      rounds: [{ request: 1, inputTokens: 700, cacheReadTokens: 0, outputTokens: 30 }],
    }
    render(
      <HistoryRecordCard
        record={makeRecord({ id: 'explicit-zero', usage: explicitZero })}
        locale={locale}
        ui={makeUi()}
        onSelect={() => {}}
      />,
    )
    expect(
      screen.getByRole('button', { name: 'Token usage: 730 tok · Cache hit 0%' }),
    ).toBeInTheDocument()
  })

  it('exposes a capture-phase, exception-isolated keydown subscription through UiPort', () => {
    const added: Array<{ type: string; listener: (event: KeyboardEvent) => void; capture: unknown }> = []
    const removed: Array<{ type: string; listener: (event: KeyboardEvent) => void; capture: unknown }> = []
    const fakeDocument = {
      addEventListener(type: string, listener: (event: KeyboardEvent) => void, capture?: boolean) {
        added.push({ type, listener, capture })
      },
      removeEventListener(type: string, listener: (event: KeyboardEvent) => void, capture?: boolean) {
        removed.push({ type, listener, capture })
      },
    }
    const port = createUiPort(undefined, {
      window: null,
      portalHost: null,
      document: fakeDocument,
    })
    const first = vi.fn(() => {
      throw new Error('listener failure must not block other subscribers')
    })
    const second = vi.fn()
    const offFirst = port.subscribeKeyDown!(first)
    const offSecond = port.subscribeKeyDown!(second)
    expect(added).toHaveLength(1)
    expect(added[0]!.type).toBe('keydown')
    expect(added[0]!.capture).toBe(true)
    const event = { key: 'Escape' } as KeyboardEvent
    added[0]!.listener(event)
    expect(first).toHaveBeenCalledWith(event)
    expect(second).toHaveBeenCalledWith(event)
    offFirst()
    offFirst()
    expect(removed).toHaveLength(0)
    offSecond()
    offSecond()
    expect(removed).toHaveLength(1)
    expect(removed[0]!.type).toBe('keydown')
    expect(removed[0]!.capture).toBe(true)
    port.dispose()
    expect(removed).toHaveLength(1)
  })
})

describe('RecordDetail', () => {
  it('distinguishes a human-upheld reviewer denial and shows the rejection policy snapshot', () => {
    const locale = createFakeLocale()
    const base = makeRecord({
      id: 'reviewed-denial',
      status: 'settled',
      outcome: 'rejected',
      decidedBy: 'human',
      verdict: { decision: 'deny', reason: 'Reviewer concern.' },
      delegationReason: 'reviewer-denied',
      failureCode: null,
      failureDetail: null,
    })
    const record: HistoryRecord = {
      ...base,
      config: base.config === null ? null : { ...base.config, reviewerDenyPolicy: 'ask-human' },
    }
    const { container } = render(<RecordDetail record={record} locale={locale} />)
    expect(screen.getByText('Reviewer denial upheld by human')).toBeInTheDocument()
    expect(screen.getByText('Reviewer model denied; sent to a human for review')).toBeInTheDocument()
    expect(container.querySelector('[data-war-config]')).toHaveTextContent('Reviewer denial policy')
    expect(container.querySelector('[data-war-config]')).toHaveTextContent('Send to human review')

    const overridden = render(
      <RecordDetail
        record={{ ...record, id: 'reviewed-allow', outcome: 'allowed-once' }}
        locale={locale}
      />,
    )
    expect(overridden.container).toHaveTextContent('Reviewer denial overturned by human')
  })

  it('shows safe protocol diagnostics in full details without raw model text', () => {
    const locale = createFakeLocale()
    const record = makeRecord({
      id: 'diag-record',
      status: 'delegated',
      outcome: null,
      decidedBy: null,
      failureCode: 'INVALID_VERDICT',
      failureDetail: 'structured_output_plain_text_not_json_after_retry',
      diagnostics: {
        schemaVersion: 1,
        attempts: [
          {
            request: 1,
            phase: 'initial',
            finish: 'stop',
            blocks: { text: 1, reasoning: 0, toolCalls: 0 },
            textChars: 42,
            reasoningChars: 0,
            textShape: 'prose',
            toolCalls: [],
            toolCallsOmitted: 0,
            normalizations: [],
            verdictSource: null,
            outcome: 'invalid-verdict',
            failureDetail: 'structured_output_plain_text_not_json',
          },
          {
            request: 2,
            phase: 'format-correction',
            finish: 'stop',
            blocks: { text: 1, reasoning: 0, toolCalls: 0 },
            textChars: 38,
            reasoningChars: 0,
            textShape: 'json-fenced',
            toolCalls: [],
            toolCallsOmitted: 0,
            normalizations: ['strip-json-fence'],
            verdictSource: null,
            outcome: 'invalid-verdict',
            failureDetail: 'structured_output_schema_invalid',
          },
        ],
      },
    })
    const { container } = render(<RecordDetail record={record} locale={locale} />)
    const details = container.querySelector<HTMLDetailsElement>('details.war-history-diagnostics')
    expect(details).not.toBeNull()
    expect(details).toHaveClass('war-history-widget-card')
    expect(details?.open).toBe(false)
    expect(details?.querySelector('summary')).toHaveTextContent(
      'Review diagnostics (2 model requests)',
    )
    expect(details?.querySelector('pre')).toBeNull()
    const attempts = details?.querySelectorAll<HTMLElement>('.war-history-attempt-card')
    expect(attempts).toHaveLength(2)
    expect(attempts?.[0]).toHaveTextContent('Request 1')
    expect(attempts?.[0]).toHaveTextContent('Initial')
    expect(attempts?.[0]).toHaveTextContent('Invalid verdict')
    expect(attempts?.[0]).toHaveTextContent('Plain prose')
    expect(attempts?.[0]).toHaveTextContent('1 text · 0 reasoning · 0 tool calls')
    expect(attempts?.[0]).toHaveTextContent('42 text / 0 reasoning')
    expect(attempts?.[0]).toHaveTextContent(
      'The reviewer’s plain-text reply was not one valid JSON object.',
    )
    expect(attempts?.[1]).toHaveTextContent('Format correction')
    expect(attempts?.[1]).toHaveTextContent('Fenced JSON')
    expect(attempts?.[1]).toHaveTextContent('Remove JSON fence')
    expect(details?.textContent).not.toContain('"schemaVersion"')
    expect(details?.textContent).not.toContain('Only calls that actually require approval')
  })

  it('renders every recorded fact, full safe arguments, usage rounds and timeline', async () => {
    const user = userEvent.setup()
    const locale = createFakeLocale()
    const record = richRecord()
    const { container } = render(
      <RecordDetail record={record} locale={locale} ui={makeUi()} />,
    )
    const article = container.querySelector('article.war-history-full')!
    expect(article).toHaveAttribute('aria-label', 'Approval details')
    expect(article).toHaveClass('has-stages-float')

    // 概览头部、决定者与耗时。
    expect(within(article as HTMLElement).getByText('Denied automatically')).toBeInTheDocument()
    expect(within(article as HTMLElement).getByRole('heading', { name: 'Review and handling' })).toBeInTheDocument()
    const facts = article.querySelector('dl.war-history-facts')!
    expect(facts.children).toHaveLength(3)
    expect(facts.children[0]).toHaveTextContent('Decided by')
    expect(facts.children[0]).toHaveTextContent('Review model')
    expect(facts.children[1]).toHaveTextContent('Duration')
    expect(facts.children[1]).toHaveTextContent('2.2 s')
    expect(facts.children[2]).toHaveTextContent('Call ID')
    expect(facts.children[2]).toHaveTextContent('call-42')

    // 理由、模型路由与配置快照。
    expect(within(article as HTMLElement).getByText('Native approval reason')).toBeInTheDocument()
    expect(article).toHaveTextContent('Write generated report')
    expect(article).toHaveTextContent('Reason to deny')
    expect(article).toHaveTextContent('Writing outside the workspace is not allowed.')
    const model = article.querySelector('[data-war-model]')!
    expect(model).toHaveTextContent('acme / reviewer-pro')
    expect(model).toHaveTextContent('Reasoning effort')
    expect(model).toHaveTextContent('medium')
    const config = article.querySelector('[data-war-config]')!
    expect(config).toHaveTextContent('Configuration snapshot')
    expect(config).toHaveTextContent('Recent user messages')
    expect(config).toHaveTextContent('Recent tool-call summaries')
    expect(config).toHaveTextContent('User message character limit')
    expect(config).toHaveTextContent('Summary character limit')
    expect(config).toHaveTextContent('Investigation round limit')
    expect(config).toHaveTextContent('Review reason language')
    expect(config).toHaveTextContent('Simplified Chinese')
    expect(config).toHaveTextContent('Review timeout (ms)')
    expect(config).toHaveTextContent('60000')
    expect(config).toHaveTextContent('Failure policy')
    expect(config).toHaveTextContent('Ask a human')
    expect(config.textContent).not.toMatch(/recentUserMessages|reviewerMaxRounds|\(n\)|\(m\)/)

    // 证据统计与截断说明。
    expect(article).toHaveTextContent(
      'Review input: latest 7 user messages, latest 4 tool-call summaries, pending arguments 321 chars.',
    )
    expect(article).toHaveTextContent(MESSAGES['history.evidenceTruncated']!)

    // 完整待审参数：以卡片字段显示完整内容，不直接倾倒原始 JSON 文本。
    const argsCard = article.querySelector<HTMLElement>('[data-war-arguments-card]')!
    expect(argsCard).toHaveClass('war-history-widget-card')
    expect(argsCard.querySelector('pre')).toBeNull()
    expect(argsCard).toHaveTextContent('path')
    expect(argsCard).toHaveTextContent('C:\\reports\\out.txt')
    expect(argsCard).toHaveTextContent('content')
    expect(argsCard).toHaveTextContent('a < b & <script>alert(1)</script>')
    expect(argsCard).not.toHaveTextContent('"path"')
    expect(container.querySelector('script')).toBeNull()

    // 详情首行复用用量胶囊；分次列表可展开/收起。
    const usageLine = article.querySelector('.war-history-usage-line')!
    const usagePill = within(usageLine as HTMLElement).getByRole('button', {
      name: 'Token usage: 1.5K tok · Cache hit 37%',
    })
    expect(usagePill).toBeInTheDocument()
    expect(article).toHaveTextContent('Reported for 2/3 model requests')
    expect(article).toHaveTextContent(MESSAGES['history.usage.partial']!)
    const toggle = within(article as HTMLElement).getByRole('button', { name: 'Show per-request usage' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(article.querySelector('.war-history-usage-rounds')).toBeNull()
    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(toggle).toHaveAccessibleName('Hide per-request usage')
    const rounds = article.querySelector('ol.war-history-usage-rounds')!
    expect(rounds).toHaveAttribute('aria-label', 'Per-request breakdown')
    const items = rounds.querySelectorAll('li')
    expect(items).toHaveLength(2)
    expect(items[0]).toHaveTextContent('Request 1')
    expect(items[0]).toHaveTextContent('Cache hit 40%')
    expect(items[0]).toHaveTextContent('Uncached input 600 tok')
    expect(items[0]).toHaveTextContent('Cache read 400 tok')
    expect(items[0]).toHaveTextContent('Output 100 tok')
    expect(items[0]).not.toHaveTextContent('Cache write')
    expect(items[1]).toHaveTextContent('Request 3')
    expect(items[1]).toHaveTextContent('Cache hit 29%')
    expect(items[1]).toHaveTextContent('Uncached input 200 tok')
    expect(items[1]).toHaveTextContent('Cache read 100 tok')
    expect(items[1]).toHaveTextContent('Cache write 50 tok')
    expect(items[1]).toHaveTextContent('Output 50 tok')
    await user.click(toggle)
    expect(article.querySelector('.war-history-usage-rounds')).toBeNull()

    // 时间线是详情右侧的内嵌浮动卡片，按固定阶段顺序列出已记录时间。
    const timeline = article.querySelector('aside.war-history-stages-float')!
    expect(timeline).toBeInTheDocument()
    expect(within(timeline as HTMLElement).getByRole('heading', { name: 'Processing timeline' })).toBeInTheDocument()
    const stages = Array.from(timeline.querySelectorAll('li')).map((item) =>
      item.getAttribute('data-war-stage'),
    )
    expect(stages).toEqual([
      'requestedAt',
      'evidenceReadyAt',
      'reviewStartedAt',
      'verdictAt',
      'finishedAt',
    ])
    expect(timeline.querySelectorAll('time')).toHaveLength(5)
    expect(article).toHaveTextContent('Record ID · rich')

  })

  it('renders pending arguments as fields while preserving large integers, duplicate keys and markup', () => {
    const raw =
      '{"count":12345678901234567890,"duplicate":1,"duplicate":2,"markup":"</pre><script>alert(1)</script>"}'
    const { container } = render(
      <RecordDetail
        record={makeRecord({ id: 'literal-args', arguments: raw })}
        locale={createFakeLocale()}
      />,
    )
    const card = container.querySelector<HTMLElement>('[data-war-arguments-card]')!
    expect(card.querySelector('pre')).toBeNull()
    const keys = Array.from(card.querySelectorAll('dt')).map((node) => node.textContent)
    const values = Array.from(card.querySelectorAll('dd')).map((node) => node.textContent)
    expect(keys).toEqual(['count', 'duplicate', 'duplicate', 'markup'])
    expect(values).toEqual([
      '12345678901234567890',
      '1',
      '2',
      '</pre><script>alert(1)</script>',
    ])
    expect(container.querySelector('script')).toBeNull()
  })

  it('falls back to a safe code control for malformed pending arguments', () => {
    const raw = 'not-json <script>alert(1)</script>'
    const { container } = render(
      <RecordDetail
        record={makeRecord({ id: 'raw-args', arguments: raw })}
        locale={createFakeLocale()}
      />,
    )
    const card = container.querySelector<HTMLElement>('[data-war-arguments-card]')!
    expect(card.querySelector('pre.war-history-raw-value')?.textContent).toBe(raw)
    expect(container.querySelector('script')).toBeNull()
  })

  it('renders nested pending argument objects, arrays, literals and empty values as readable fields', () => {
    const record = makeRecord({
      id: 'nested-args',
      arguments: JSON.stringify({
        command: 'dotnet build --no-restore',
        timeoutMs: 120000,
        flags: ['--no-restore', '-c', 'Release'],
        metadata: { enabled: true, nothing: null, empty: '' },
        emptyObject: {},
        emptyArray: [],
      }),
    })
    const { container } = render(
      <RecordDetail record={record} locale={createFakeLocale()} />,
    )
    const card = container.querySelector<HTMLElement>('[data-war-arguments-card]')!
    expect(card.querySelector('pre')).toBeNull()
    expect(card).toHaveTextContent('command')
    expect(card).toHaveTextContent('dotnet build --no-restore')
    expect(card).toHaveTextContent('120000')
    expect(card).toHaveTextContent('--no-restore')
    expect(card).toHaveTextContent('Release')
    expect(card).toHaveTextContent('enabled')
    expect(card).toHaveTextContent('true')
    expect(card).toHaveTextContent('nothing')
    expect(card).toHaveTextContent('null')
    expect(card).toHaveTextContent('Empty string')
    expect(card).toHaveTextContent('Empty object')
    expect(card).toHaveTextContent('Empty array')
    expect(card.textContent).not.toContain('{"')
  })

  it('translates failure code and unknown failure detail with the detail parameter', () => {
    const locale = createFakeLocale()
    const unknown = makeRecord({
      id: 'unknown-detail',
      outcome: 'unavailable',
      decidedBy: 'failure-policy',
      verdict: null,
      failureCode: 'REVIEWER_FAILED',
      failureDetail: 'mystery_tag',
      usage: null,
      model: null,
      config: null,
      evidence: null,
      arguments: null,
      callId: null,
    })
    const { container, rerender } = render(<RecordDetail record={unknown} locale={locale} />)
    expect(container).toHaveTextContent('The reviewer model request failed (REVIEWER_FAILED)')
    expect(container).toHaveTextContent('The review could not complete (mystery_tag).')
    expect(container).not.toHaveTextContent('{detail}')
    expect(container).toHaveTextContent('Failure policy')
    expect(container).not.toHaveTextContent('Review model (route)')
    expect(container).toHaveTextContent(MESSAGES['history.noEvidence']!)
    expect(container).toHaveTextContent(MESSAGES['history.field.noArguments']!)
    expect(container).toHaveTextContent('—')

    rerender(
      <RecordDetail
        record={makeRecord({
          id: 'known-detail',
          failureCode: 'INVALID_VERDICT',
          failureDetail: 'structured_output_not_called',
          verdict: null,
        })}
        locale={locale}
      />,
    )
    expect(container).toHaveTextContent(
      'The reviewer did not submit a valid verdict (INVALID_VERDICT)',
    )
    expect(container).toHaveTextContent('The reviewer did not call structured_output.')
    expect(container).not.toHaveTextContent('{detail}')
  })

  it('translates known and fallback delegation reasons and reports missing usage', () => {
    const locale = createFakeLocale()
    const record = makeRecord({
      id: 'delegated',
      status: 'delegated',
      outcome: null,
      decidedBy: null,
      verdict: null,
      delegationReason: 'brand-new-reason',
      usage: { requests: 1, reported: 0, missing: 1, rounds: [] },
      model: null,
      config: null,
      evidence: null,
    })
    const { container, rerender } = render(<RecordDetail record={record} locale={locale} />)
    expect(container).toHaveTextContent('Sent to human')
    expect(container).toHaveTextContent('Reason for human handoff')
    expect(container).toHaveTextContent('Sent to a human (brand-new-reason)')
    expect(container).toHaveTextContent('Handed to native human approval.')
    expect(container).toHaveTextContent(MESSAGES['history.usage.unavailable']!)
    expect(container.querySelector('.war-history-usage-line')).toBeNull()
    expect(container.querySelector('.war-history-usage-toggle')).toBeNull()
    expect(container.querySelector('[data-war-model]')).toBeNull()

    rerender(
      <RecordDetail
        record={makeRecord({
          id: 'delegated-known',
          status: 'delegated',
          outcome: null,
          decidedBy: null,
          verdict: null,
          delegationReason: 'consecutive-denials',
        })}
        locale={locale}
      />,
    )
    expect(container).toHaveTextContent('Consecutive-denial protection; sent to a human')
    expect(container).not.toHaveTextContent('(consecutive-denials)')
  })

  it('renders the compact overview detail with the shared facts layout class', () => {
    const locale = createFakeLocale()
    const record = makeRecord()
    const { container } = render(<CompactRecordDetail record={record} locale={locale} />)
    const compact = container.querySelector('.war-history-compact')!
    const facts = compact.querySelector('dl.war-history-facts')!
    expect(facts.className).toBe('war-history-facts')
    expect(facts.children).toHaveLength(3)
    expect(facts.children[0]).toHaveTextContent('Decided by')
    expect(facts.children[1]).toHaveTextContent('Time')
    expect(facts.children[2]).toHaveTextContent('Call ID')
    expect(compact).toHaveTextContent('Read-only inspection is safe.')

    const withoutCallId = makeRecord({ callId: null })
    const second = render(<CompactRecordDetail record={withoutCallId} locale={locale} />)
    expect(second.container.querySelector('dl.war-history-facts')?.children).toHaveLength(2)
  })

  it('renders only recorded timeline stages and omits invalid timestamps', () => {
    const locale = createFakeLocale()
    const times: HistoryTimes = { requestedAt: T0, delegatedAt: T0 + 500, finishedAt: Number.NaN }
    const { container } = render(<Timeline times={times} locale={locale} />)
    const items = Array.from(container.querySelectorAll('li')).map((item) =>
      item.getAttribute('data-war-stage'),
    )
    expect(items).toEqual(['requestedAt', 'delegatedAt'])
    expect(container.querySelectorAll('time')).toHaveLength(2)
  })

  it('does not present unreported usage counters as zero in the popover or rounds', async () => {
    const user = userEvent.setup()
    const locale = createFakeLocale()
    const partial: UsageSummary = {
      requests: 1,
      reported: 1,
      missing: 0,
      outputTokens: 5,
      rounds: [{ request: 1, outputTokens: 5 }],
    }
    const record = makeRecord({ id: 'partial-usage', usage: partial })
    const { container } = render(<RecordDetail record={record} locale={locale} ui={makeUi()} />)
    const pill = screen.getByRole('button', { name: 'Token usage: 5 tok' })
    await user.click(pill)
    const popup = screen.getByRole('dialog', { name: 'Token usage' })
    expect(within(popup).getByText('Total')).toBeInTheDocument()
    expect(within(popup).getByText('Output')).toBeInTheDocument()
    expect(within(popup).getAllByText('5 tok').length).toBeGreaterThan(0)
    for (const missingLabel of ['Cache hit', 'Uncached input', 'Cache read', 'Cache write']) {
      expect(within(popup).queryByText(missingLabel)).toBeNull()
    }
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Token usage' })).toBeNull()

    const toggle = within(container.querySelector('.war-history-full') as HTMLElement).getByRole(
      'button',
      { name: 'Show per-request usage' },
    )
    await user.click(toggle)
    const round = container.querySelector('.war-history-usage-rounds li')!
    expect(round).toHaveTextContent('Request 1')
    expect(round).toHaveTextContent('Output 5 tok')
    expect(round.textContent).not.toMatch(/Cache hit|Uncached input|Cache read|Cache write/)
  })
})

describe('approvals layout and CSS contract', () => {
  const css = APPROVALS_STYLES.replace(/\s+/g, ' ')

  it('places usage in its own title-row grid column and spans the review opinion across both columns', () => {
    expect(css).toMatch(
      /\.war-history-row\{[^}]*display:grid;[^}]*grid-template-columns:minmax\(0,1fr\) auto;[^}]*align-items:center/,
    )
    expect(css).toMatch(
      /\.war-history-row-open\{grid-column:1;grid-row:1;[^}]*width:100%/,
    )
    expect(css).toMatch(
      /\.war-history-row-top\{[^}]*align-items:center;[^}]*min-height:24px/,
    )
    expect(css).toMatch(
      /\.war-history-row-body\{grid-column:1 \/ -1;grid-row:2;[^}]*min-width:0/,
    )
    expect(css).toMatch(
      /\.war-history-row-usage\{grid-column:2;grid-row:1;[^}]*align-self:center;[^}]*justify-self:end/,
    )
    expect(css).not.toMatch(/\.war-history-row-usage\{position:absolute/)
  })

  it('styles arguments and diagnostics as bounded structured widget cards', () => {
    expect(css).toMatch(
      /\.war-history-widget-card\{[^}]*border:1px solid var\(--dsw-alias-border-l1\);[^}]*border-radius:10px/,
    )
    expect(css).toMatch(
      /\.war-history-value-row\{[^}]*display:grid;[^}]*grid-template-columns:/,
    )
    expect(css).toMatch(
      /\.war-history-diagnostics>summary\{[^}]*display:flex;[^}]*align-items:center/,
    )
    expect(css).toMatch(/\.war-history-attempt-card\{[^}]*border:1px solid/)
  })

  it('uses one equal two-column facts layout with a full-row third item and no 160px cap', () => {
    expect(css).toMatch(
      /\.war-history-facts\{[^}]*display:grid;[^}]*grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/,
    )
    expect(css).toMatch(/\.war-history-facts>div:nth-child\(3\)\{grid-column:1 \/ -1\}/)
    expect(APPROVALS_STYLES).not.toContain('160px')
    expect(css).not.toMatch(/\.war-history-compact \.war-history-facts\{[^}]*grid-template-columns/)
    expect(css).not.toMatch(/\.war-history-full \.war-history-facts\{[^}]*grid-template-columns/)
  })

  it('floats the timeline at the right of full detail and reserves space for it', () => {
    expect(css).toMatch(
      /\.war-history-full>\.war-history-stages-float\{[^}]*float:right;[^}]*width:clamp\(200px,36%,232px\)/,
    )
    expect(css).toMatch(
      /\.war-history-full\.has-stages-float \.war-history-facts\{[^}]*max-width:calc\(100% - clamp\(200px,36%,232px\) - 16px\)/,
    )
    expect(css).toMatch(
      /\.war-history-full\.has-stages-float \.war-history-full-head\{[^}]*max-width:calc\(100% - clamp\(200px,36%,232px\) - 16px\)/,
    )
    expect(css).toMatch(/\.war-history-full>\.war-history-rule\{[^}]*clear:both/)
  })

  it('cancels the float on narrow screens and gives timeline and facts the full row', () => {
    const media = css.match(/@media \(max-width:820px\)\{(.*)\}\s*$/)
    expect(media).not.toBeNull()
    const narrow = media?.[1] ?? ''
    expect(narrow).toMatch(
      /\.war-history-full>\.war-history-stages-float\{[^}]*float:none;[^}]*width:100%;[^}]*max-width:none/,
    )
    expect(narrow).toMatch(
      /\.war-history-full\.has-stages-float \.war-history-facts\{max-width:100%\}/,
    )
    expect(narrow).toMatch(
      /\.war-history-full\.has-stages-float \.war-history-full-head\{max-width:100%\}/,
    )
    expect(narrow).toMatch(/\.war-history-workspace\{grid-template-columns:minmax\(0,1fr\)\}/)
  })

  it('keeps list and detail independently scrollable and reserves composer space', () => {
    expect(css).toMatch(/\.war-history-view\{[^}]*overflow:hidden/)
    expect(css).toMatch(/\.war-history-view\{[^}]*padding:[^;}]*calc\(var\(--dsh-composer-height, 152px\) \+ 16px\)/)
    expect(css).toMatch(/\.war-history-pane-detail\{[^}]*overflow:auto/)
    expect(css).toMatch(/\.war-history-rows\{[^}]*overflow:auto/)
    expect(css).toMatch(/\.war-history-workspace\{[^}]*grid-template-columns:minmax\(260px,0\.85fr\) minmax\(0,1\.4fr\)/)
  })

  it('layers usage overlay above the modal backdrop and does not trap the expanded pill in view isolation', () => {
    expect(css).not.toMatch(/\.war-history-view\{[^}]*isolation:isolate/)
    expect(css).toMatch(/\.war-usage-backdrop\{[^}]*z-index:10050/)
    expect(css).toMatch(/\.war-usage-popup\{[^}]*z-index:10051/)
    expect(css).toMatch(/\.war-usage-popup\.is-inline\{[^}]*z-index:10051/)
    expect(css).toMatch(/\.war-usage-pill\[aria-expanded="true"\]\{[^}]*z-index:10052/)
    const modalCss = UI_STYLES.replace(/\s+/g, ' ')
    expect(modalCss).toMatch(/\.war-backdrop\{[^}]*z-index:10002/)
  })

  it('keeps the usage overlay inside the view/dialog DOM instead of root-portaling above the pill', async () => {
    const user = userEvent.setup()
    const host = document.createElement('div')
    document.body.appendChild(host)
    try {
      const hp = makeHistoryProjection({
        'session-a': snapshot([makeRecord({ id: 'with-usage', usage: RICH_USAGE })]),
      })
      const locale = createFakeLocale()
      const ui = makeUi({ width: 1024, height: 768 }, host)
      const view = render(
        <HistoryView sessionId="session-a" historyProjection={hp.port} locale={locale} ui={ui} />,
      )
      const viewPill = within(view.container.querySelector<HTMLElement>('.war-history-row')!).getByRole(
        'button',
        { name: 'Token usage: 1.5K tok · Cache hit 37%' },
      )
      await user.click(viewPill)
      expect(view.container.querySelector('.war-usage-popup')).not.toBeNull()
      expect(view.container.querySelector('.war-usage-backdrop')).not.toBeNull()
      // 即使 UiPort 提供宿主门户，用量遮罩/弹层也不离开视图被单独 portal 到宿主根。
      expect(host.querySelector('.war-usage-popup')).toBeNull()
      expect(host.querySelector('.war-usage-backdrop')).toBeNull()
      fireEvent.mouseDown(view.container.querySelector('.war-usage-backdrop')!)
      expect(screen.queryByRole('dialog', { name: 'Token usage' })).toBeNull()
      view.unmount()

      const dialogRender = render(
        <HistoryDialog
          open
          sessionId="session-a"
          historyProjection={hp.port}
          locale={locale}
          ui={ui}
          portalTarget={host}
          onClose={() => {}}
        />,
      )
      const dialog = screen.getByRole('dialog', { name: 'Approval history' })
      expect(host.contains(dialog)).toBe(true)
      const dialogPill = within(dialog).getByRole('button', {
        name: 'Token usage: 1.5K tok · Cache hit 37%',
      })
      await user.click(dialogPill)
      const popup = screen.getByRole('dialog', { name: 'Token usage' })
      expect(dialog.contains(popup)).toBe(true)
      expect(dialog.contains(document.querySelector('.war-usage-backdrop'))).toBe(true)
      // 宿主根只保留 Dialog 自身的 modal backdrop，没有额外的用量根门户层。
      expect(host.children).toHaveLength(1)
      dialogRender.unmount()
    } finally {
      host.remove()
    }
  })

  it('emits the scoped styles from the view and applies the same facts class in view and dialog', async () => {
    const user = userEvent.setup()
    const hp = makeHistoryProjection({ 'session-a': snapshot([makeRecord()]) })
    const locale = createFakeLocale()
    const view = render(
      <HistoryView sessionId="session-a" historyProjection={hp.port} locale={locale} />,
    )
    const root = view.container.querySelector('.war-history-view')!
    expect(root).toHaveAttribute('data-conversation-composer-overlay')
    expect(view.container.querySelector('style[data-war-style]')?.textContent).toContain(
      '.war-history-facts',
    )
    await user.click(view.container.querySelector('.war-history-row')!)
    const fullFacts = view.container.querySelector('.war-history-full .war-history-facts')!
    expect(fullFacts.className).toBe('war-history-facts')

    const dialogRender = render(
      <HistoryDialog
        open
        sessionId="session-a"
        historyProjection={hp.port}
        locale={locale}
        onClose={() => {}}
      />,
    )
    const dialog = screen.getByRole('dialog', { name: 'Approval history' })
    fireEvent.click(dialog.querySelector('.war-history-row')!)
    const compactFacts = dialog.querySelector('.war-history-compact .war-history-facts')!
    expect(compactFacts.className).toBe(fullFacts.className)
    expect(dialogRender.container).toBeTruthy()
  })
})
