import { describe, expect, it } from 'vitest'
import {
  CONSECUTIVE_DENIAL_LIMIT,
  DENIAL_WINDOW_MS,
  createDenialTracker,
} from '../../src/core/approval/denial-window'
import { createApprovalGate, type ApprovalGateOptions } from '../../src/core/approval/gate'
import { ReviewFailure } from '../../src/core/errors'
import type {
  ApprovalEvidenceContext,
  ApprovalInvocation,
  ApprovalOutcome,
  HistoryBeginInput,
  HistoryJournal,
  LoggerPort,
  ReviewerSessionPort,
  SessionEvent,
} from '../../src/core/ports'
import type { Verdict } from '../../src/core/review/protocol'
import type { ReviewInput } from '../../src/core/review/reviewer'
import {
  createHistoryRecord,
  historyConfig,
  type HistoryRecord,
} from '../../src/shared/history'
import {
  DEFAULTS,
  effectiveReviewerRoute,
  validateSettings,
  type ReviewerRoute,
  type Settings,
} from '../../src/shared/settings'
import type { UsageSummary } from '../../src/shared/usage'

function makeSettings(overrides: Partial<Settings> = {}): Settings {
  return validateSettings({
    ...DEFAULTS,
    reviewerProvider: 'review-provider',
    reviewerModel: 'review-model',
    reviewerReasoningEffort: 'high',
    ...overrides,
  })
}

const USAGE: UsageSummary = {
  requests: 1,
  reported: 1,
  missing: 0,
  inputTokens: 10,
  outputTokens: 5,
  totalTokens: 15,
  rounds: [{ request: 1, inputTokens: 10, outputTokens: 5, totalTokens: 15 }],
}

function eventsForCall(callId: string, toolName = 'pwsh'): SessionEvent[] {
  return [
    {
      seq: 1,
      type: 'user/message',
      data: { source: { kind: 'user' }, content: 'Please run the test suite.' },
    },
    {
      seq: 2,
      type: 'tool/call',
      data: { callId, name: toolName, arguments: '{"command":"npm test"}' },
    },
  ]
}

function createTestClock(start = 1_000_000) {
  let current = start
  return {
    now: (): number => current,
    advance(ms: number): void {
      current += ms
    },
    set(value: number): void {
      current = value
    },
    get value(): number {
      return current
    },
  }
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

async function flushMicrotasks(rounds = 20): Promise<void> {
  for (let index = 0; index < rounds; index += 1) await Promise.resolve()
}

type SaveCallback = (record: HistoryRecord, call: number) => void | Promise<void>

interface FakeHistoryState {
  closed: boolean
  saveCalls: number
  onSave?: SaveCallback | undefined
  failSave?: ((record: HistoryRecord, call: number) => boolean) | undefined
}

interface FakeHistory {
  journal: HistoryJournal<HistoryRecord>
  saved: HistoryRecord[]
  beginInputs: HistoryBeginInput[]
  state: FakeHistoryState
  closed: boolean
  readonly saveCalls: number
}

function createFakeHistory(): FakeHistory {
  const saved: HistoryRecord[] = []
  const beginInputs: HistoryBeginInput[] = []
  const state: FakeHistoryState = { closed: false, saveCalls: 0 }
  let nextId = 0

  const journal: HistoryJournal<HistoryRecord> = {
    get closed() {
      return state.closed
    },
    begin(input) {
      beginInputs.push(input)
      nextId += 1
      return createHistoryRecord({
        id: `history-${nextId}`,
        sessionId: input.sessionId,
        toolName: input.toolName,
        callId: input.callId ?? null,
        approvalReason: input.approvalReason ?? null,
        arguments: input.arguments,
        now: input.now ?? 0,
      })
    },
    async save(record) {
      state.saveCalls += 1
      const call = state.saveCalls
      if (state.onSave !== undefined) await state.onSave(record, call)
      if (state.closed) throw new Error('history is closed')
      if (state.failSave !== undefined && state.failSave(record, call)) {
        throw new Error('history save failed')
      }
      saved.push(structuredClone(record))
    },
    async dispose() {
      state.closed = true
    },
  }

  return {
    journal,
    saved,
    beginInputs,
    state,
    get closed() {
      return state.closed
    },
    set closed(value: boolean) {
      state.closed = value
    },
    get saveCalls() {
      return state.saveCalls
    },
  }
}

interface InvocationOptions {
  sessionId?: string
  toolName?: string
  /** null 表示显式缺少 callId；缺省为 call-1。 */
  callId?: string | null
  approvalReason?: string
  signal?: AbortSignal | undefined
  isSelected?: () => boolean
  route?: ReviewerRoute
  agentRoute?: Partial<ReviewerRoute> | undefined
  resolveRoute?: (settings: Settings) => ReviewerRoute
  loadEvidenceContext?: (signal?: AbortSignal) => Promise<ApprovalEvidenceContext>
  next?: () => Promise<ApprovalOutcome>
}

function createInvocation(options: InvocationOptions = {}) {
  const stats = {
    nextCalls: 0,
    isSelectedCalls: 0,
    loadEvidenceCalls: 0,
    resolveRouteCalls: 0,
  }
  const loadSignals: Array<AbortSignal | undefined> = []
  const resolveRouteSettings: Settings[] = []
  const nextImpl = options.next ?? (async (): Promise<ApprovalOutcome> => 'rejected')
  const selectedImpl = options.isSelected ?? (() => true)
  const loadImpl =
    options.loadEvidenceContext ??
    (async (): Promise<ApprovalEvidenceContext> => ({
      cwd: '/workspace/demo',
      workspaceRoot: '/workspace/demo/root',
      platform: 'win32',
      events: eventsForCall('call-1'),
    }))
  const resolveImpl =
    options.resolveRoute ??
    ((settings: Settings): ReviewerRoute =>
      options.route ?? effectiveReviewerRoute(settings, options.agentRoute))

  const reviewer: ReviewerSessionPort = {
    resolveRoute(settings) {
      stats.resolveRouteCalls += 1
      resolveRouteSettings.push(settings)
      return resolveImpl(settings)
    },
    tools: [],
    languageHint: () => undefined,
    async verifyRoute() {},
    async complete() {
      throw new Error('unexpected reviewer model request in gate test')
    },
    async executeTools() {
      return []
    },
  }

  const invocation: ApprovalInvocation = {
    sessionId: options.sessionId ?? 'session-1',
    toolName: options.toolName ?? 'pwsh',
    callId: options.callId === null ? undefined : (options.callId ?? 'call-1'),
    approvalReason: options.approvalReason ?? 'run tests outside sandbox',
    signal: options.signal,
    reviewer,
    isSelected() {
      stats.isSelectedCalls += 1
      return selectedImpl()
    },
    async loadEvidenceContext(signal) {
      stats.loadEvidenceCalls += 1
      loadSignals.push(signal)
      return loadImpl(signal)
    },
    async next() {
      stats.nextCalls += 1
      return nextImpl()
    },
  }
  return { invocation, stats, loadSignals, resolveRouteSettings, reviewer }
}

type ReviewHandler = (input: ReviewInput, call: number) => Verdict | Promise<Verdict>

function createReviewStub(handler?: ReviewHandler) {
  const calls: ReviewInput[] = []
  const review = async (input: ReviewInput): Promise<Verdict> => {
    calls.push(input)
    const call = calls.length
    if (handler !== undefined) return handler(input, call)
    return { decision: 'allow', reason: 'The requested command is explicitly authorized.' }
  }
  return { review, calls }
}

interface HarnessOptions {
  settings?: Settings
  readSettings?: () => Settings
  history?: FakeHistory | null
  logger?: LoggerPort
  onReview?: ReviewHandler
  startTime?: number
}

function setupHarness(options: HarnessOptions = {}) {
  const clock = createTestClock(options.startTime)
  const history = options.history === undefined ? createFakeHistory() : options.history
  const state = { settings: options.settings ?? makeSettings() }
  const readSettings = options.readSettings ?? (() => state.settings)
  const reviewed = createReviewStub(options.onReview)
  const gate = createApprovalGate({
    readSettings,
    review: reviewed.review,
    history: history === null ? null : history.journal,
    now: clock.now,
    ...(options.logger === undefined ? {} : { logger: options.logger }),
  })
  return { clock, history, state, reviewed, gate }
}

function savedOutcomes(history: FakeHistory | null): Array<string | null> {
  return history === null ? [] : history.saved.map((record) => record.outcome)
}

describe('denial tracker', () => {
  it('exports a threshold of three denials within a ten-minute window', () => {
    expect(CONSECUTIVE_DENIAL_LIMIT).toBe(3)
    expect(DENIAL_WINDOW_MS).toBe(600_000)
  })

  it('opens only after the third recorded denial in one window', () => {
    const clock = createTestClock(0)
    const tracker = createDenialTracker({ now: clock.now })
    expect(tracker.isOpen('session-1')).toBe(false)
    tracker.recordDenial('session-1')
    tracker.recordDenial('session-1')
    expect(tracker.isOpen('session-1')).toBe(false)
    tracker.recordDenial('session-1')
    expect(tracker.isOpen('session-1')).toBe(true)
  })

  it('measures the window from the first denial and starts fresh after expiry', () => {
    const clock = createTestClock(0)
    const tracker = createDenialTracker({ now: clock.now })
    tracker.recordDenial('session-1')
    clock.advance(4 * 60_000)
    tracker.recordDenial('session-1')
    clock.advance(4 * 60_000)
    tracker.recordDenial('session-1')
    expect(tracker.isOpen('session-1')).toBe(true)

    clock.advance(DENIAL_WINDOW_MS - 8 * 60_000 - 1)
    expect(tracker.isOpen('session-1')).toBe(true)
    clock.advance(1)
    expect(tracker.isOpen('session-1')).toBe(false)

    tracker.recordDenial('session-1')
    tracker.recordDenial('session-1')
    expect(tracker.isOpen('session-1')).toBe(false)
    tracker.recordDenial('session-1')
    expect(tracker.isOpen('session-1')).toBe(true)
  })

  it('keeps sessions independent and clears one or all explicitly', () => {
    const clock = createTestClock(10_000)
    const tracker = createDenialTracker({ now: clock.now })
    tracker.recordDenial('session-a')
    tracker.recordDenial('session-a')
    tracker.recordDenial('session-b')
    tracker.recordDenial('session-b')
    expect(tracker.isOpen('session-a')).toBe(false)
    expect(tracker.isOpen('session-b')).toBe(false)

    tracker.recordDenial('session-b')
    expect(tracker.isOpen('session-a')).toBe(false)
    expect(tracker.isOpen('session-b')).toBe(true)

    tracker.clear('session-a')
    tracker.recordDenial('session-a')
    expect(tracker.isOpen('session-a')).toBe(false)
    expect(tracker.isOpen('session-b')).toBe(true)

    tracker.clearAll()
    expect(tracker.isOpen('session-a')).toBe(false)
    expect(tracker.isOpen('session-b')).toBe(false)
  })
})

describe('approval gate preconditions', () => {
  it('delegates directly to next without recording when the preset is not selected', async () => {
    const harness = setupHarness({
      onReview: () => {
        throw new Error('review must not run when the preset is not selected')
      },
    })
    const { invocation, stats } = createInvocation({
      isSelected: () => false,
      next: async () => 'allowed-once',
    })
    expect(await harness.gate.handle(invocation)).toBe('allowed-once')
    expect(stats.nextCalls).toBe(1)
    expect(stats.loadEvidenceCalls).toBe(0)
    expect(stats.resolveRouteCalls).toBe(0)
    expect(harness.reviewed.calls).toHaveLength(0)
    expect(harness.history!.beginInputs).toHaveLength(0)
    expect(harness.history!.saved).toHaveLength(0)
  })

  it('treats a throwing preset query as not selected', async () => {
    const harness = setupHarness()
    const { invocation, stats } = createInvocation({
      isSelected: () => {
        throw new Error('preset lookup failed')
      },
      next: async () => 'rejected',
    })
    expect(await harness.gate.handle(invocation)).toBe('rejected')
    expect(stats.nextCalls).toBe(1)
    expect(harness.reviewed.calls).toHaveLength(0)
    expect(harness.history!.saved).toHaveLength(0)
  })

  it('maps a throwing direct answerer to unavailable', async () => {
    const harness = setupHarness()
    const { invocation, stats } = createInvocation({
      isSelected: () => false,
      next: async () => {
        throw new Error('answerer exploded')
      },
    })
    expect(await harness.gate.handle(invocation)).toBe('unavailable')
    expect(stats.nextCalls).toBe(1)
    expect(harness.reviewed.calls).toHaveLength(0)
  })

  it('delegates directly after dispose and performs no new recording', async () => {
    const harness = setupHarness()
    await harness.gate.dispose()
    const { invocation, stats } = createInvocation({ next: async () => 'cancelled' })
    expect(await harness.gate.handle(invocation)).toBe('cancelled')
    expect(stats.nextCalls).toBe(1)
    expect(stats.loadEvidenceCalls).toBe(0)
    expect(harness.reviewed.calls).toHaveLength(0)
    expect(harness.history!.beginInputs).toHaveLength(0)
    expect(harness.history!.saved).toHaveLength(0)
  })

  it('delegates when reading settings throws, even under failurePolicy=deny', async () => {
    const harness = setupHarness({
      readSettings: () => {
        throw new Error('config reference is unavailable')
      },
      onReview: () => {
        throw new Error('review must not run with unreadable settings')
      },
    })
    const { invocation, stats } = createInvocation({ next: async () => 'allowed-once' })
    expect(await harness.gate.handle(invocation)).toBe('allowed-once')
    expect(stats.nextCalls).toBe(1)
    expect(stats.loadEvidenceCalls).toBe(0)
    expect(harness.reviewed.calls).toHaveLength(0)
    expect(harness.history!.saved).toHaveLength(2)
    expect(harness.history!.saved[0]).toMatchObject({
      status: 'delegated',
      outcome: null,
      delegationReason: 'configuration-invalid',
      failureCode: 'CONFIGURATION_INVALID',
    })
    expect(harness.history!.saved[1]).toMatchObject({
      status: 'settled',
      outcome: 'allowed-once',
      decidedBy: 'human',
    })
  })

  it('delegates for malformed settings returned by the source under deny policy', async () => {
    const malformed = {
      ...makeSettings({ failurePolicy: 'deny' }),
      reviewerMaxRounds: 0,
    } as Settings
    const harness = setupHarness({ readSettings: () => malformed })
    const { invocation, stats } = createInvocation({ next: async () => 'rejected' })
    expect(await harness.gate.handle(invocation)).toBe('rejected')
    expect(stats.nextCalls).toBe(1)
    expect(harness.reviewed.calls).toHaveLength(0)
    expect(harness.history!.saved[0]).toMatchObject({
      status: 'delegated',
      delegationReason: 'configuration-invalid',
      failureCode: 'CONFIGURATION_INVALID',
    })
  })

  it('delegates for an incomplete independent route even under deny policy', async () => {
    const settings = makeSettings({
      reviewerProvider: '',
      reviewerModel: '',
      reviewerReasoningEffort: '',
      failurePolicy: 'deny',
    })
    const harness = setupHarness({ settings })
    const { invocation, stats } = createInvocation({ next: async () => 'rejected' })
    expect(await harness.gate.handle(invocation)).toBe('rejected')
    expect(stats.nextCalls).toBe(1)
    expect(stats.loadEvidenceCalls).toBe(0)
    expect(harness.reviewed.calls).toHaveLength(0)
    expect(harness.history!.saved[0]).toMatchObject({
      status: 'delegated',
      delegationReason: 'reviewer-not-configured',
      failureCode: 'REVIEWER_NOT_CONFIGURED',
    })
  })

  it('delegates for an incomplete follow route or failing route resolver under deny policy', async () => {
    const followSettings = makeSettings({ reviewerRouteMode: 'follow', failurePolicy: 'deny' })
    const incomplete = setupHarness({ settings: followSettings })
    const first = createInvocation({
      agentRoute: { provider: 'agent-provider', model: '', reasoningEffort: 'high' },
      next: async () => 'rejected',
    })
    expect(await incomplete.gate.handle(first.invocation)).toBe('rejected')
    expect(first.stats.nextCalls).toBe(1)
    expect(incomplete.reviewed.calls).toHaveLength(0)
    expect(incomplete.history!.saved[0]).toMatchObject({
      delegationReason: 'reviewer-not-configured',
      failureCode: 'REVIEWER_NOT_CONFIGURED',
    })

    const throwing = setupHarness({ settings: makeSettings({ failurePolicy: 'deny' }) })
    const second = createInvocation({
      resolveRoute: () => {
        throw new Error('route resolver failed')
      },
      next: async () => 'cancelled',
    })
    expect(await throwing.gate.handle(second.invocation)).toBe('cancelled')
    expect(second.stats.nextCalls).toBe(1)
    expect(second.stats.loadEvidenceCalls).toBe(0)
    expect(throwing.reviewed.calls).toHaveLength(0)
    expect(throwing.history!.saved[0]).toMatchObject({
      delegationReason: 'reviewer-not-configured',
      failureCode: 'REVIEWER_NOT_CONFIGURED',
    })
  })

  it('delegates a missing or empty callId under deny policy without touching evidence', async () => {
    for (const callId of [null, ''] as const) {
      const harness = setupHarness({ settings: makeSettings({ failurePolicy: 'deny' }) })
      const { invocation, stats } = createInvocation({
        callId,
        next: async () => 'rejected',
      })
      expect(await harness.gate.handle(invocation)).toBe('rejected')
      expect(stats.nextCalls).toBe(1)
      expect(stats.loadEvidenceCalls).toBe(0)
      expect(stats.resolveRouteCalls).toBe(1)
      expect(harness.reviewed.calls).toHaveLength(0)
      expect(harness.history!.beginInputs[0]?.callId).toBeUndefined()
      expect(harness.history!.saved).toHaveLength(2)
      expect(harness.history!.saved[0]).toMatchObject({
        status: 'delegated',
        delegationReason: 'missing-call-id',
        callId: null,
      })
    }
  })

  it('delegates when loading evidence fails or is refused, never using the raw error text', async () => {
    const loaderFailure = setupHarness({ settings: makeSettings({ failurePolicy: 'deny' }) })
    const first = createInvocation({
      loadEvidenceContext: async () => {
        throw new Error('SECRET raw loader failure')
      },
      next: async () => 'rejected',
    })
    expect(await loaderFailure.gate.handle(first.invocation)).toBe('rejected')
    expect(first.stats.nextCalls).toBe(1)
    expect(first.stats.loadEvidenceCalls).toBe(1)
    expect(loaderFailure.reviewed.calls).toHaveLength(0)
    const firstDelegated = loaderFailure.history!.saved[0]!
    expect(firstDelegated).toMatchObject({
      status: 'delegated',
      delegationReason: 'evidence-unavailable',
      failureCode: 'EVIDENCE_UNAVAILABLE',
    })
    expect(JSON.stringify(firstDelegated)).not.toContain('SECRET')

    const buildFailure = setupHarness({ settings: makeSettings({ failurePolicy: 'deny' }) })
    const second = createInvocation({
      callId: 'missing-call',
      loadEvidenceContext: async () => ({ cwd: '/workspace/demo', events: eventsForCall('call-1') }),
      next: async () => 'rejected',
    })
    expect(await buildFailure.gate.handle(second.invocation)).toBe('rejected')
    expect(second.stats.nextCalls).toBe(1)
    expect(buildFailure.reviewed.calls).toHaveLength(0)
    expect(buildFailure.history!.saved[0]).toMatchObject({
      status: 'delegated',
      delegationReason: 'evidence-unavailable',
      failureCode: 'PENDING_CALL_NOT_FOUND',
    })
    expect(JSON.stringify(buildFailure.history!.saved[0])).not.toContain('missing from the session log')
  })
})

describe('approval gate allow path', () => {
  it('allows once only after the terminal history save and records a complete snapshot', async () => {
    const harness = setupHarness({
      startTime: 500_000,
      onReview: async (input) => {
        input.onUsage?.(USAGE)
        return { decision: 'allow', reason: 'Authorized by the latest user message.' }
      },
    })
    const { invocation, stats, loadSignals } = createInvocation()
    expect(await harness.gate.handle(invocation)).toBe('allowed-once')

    expect(stats.nextCalls).toBe(0)
    expect(stats.loadEvidenceCalls).toBe(1)
    // 初次解析后，证据就绪、审查前、结论后与 allow 落盘后各重新核对一次路由。
    expect(stats.resolveRouteCalls).toBe(5)
    expect(harness.reviewed.calls).toHaveLength(1)
    const reviewInput = harness.reviewed.calls[0]!
    expect(reviewInput.session).not.toBe(invocation.reviewer)
    expect(reviewInput.session.resolveRoute(reviewInput.settings)).toEqual({
      provider: 'review-provider',
      model: 'review-model',
      reasoningEffort: 'high',
    })
    expect(reviewInput.settings).toEqual(harness.state.settings)
    expect(reviewInput.signal?.aborted).toBe(false)
    expect(loadSignals[0]?.aborted).toBe(false)
    expect(reviewInput.evidence.pending.callId).toBe('call-1')
    expect(reviewInput.evidence.pending.arguments).toBe('{"command":"npm test"}')
    expect(reviewInput.evidence.workspaceRoot).toBe('/workspace/demo/root')
    expect(reviewInput.evidence.launchCwd).toBe('/workspace/demo')
    expect(reviewInput.evidence.platform).toBe('win32')
    expect(reviewInput.evidence.requestedSandbox).toBe('workspace-write')
    expect(reviewInput.logger).toBeUndefined()

    expect(harness.history!.beginInputs).toEqual([
      {
        sessionId: 'session-1',
        toolName: 'pwsh',
        callId: 'call-1',
        approvalReason: 'run tests outside sandbox',
        now: 500_000,
      },
    ])
    expect(harness.history!.saved).toHaveLength(1)
    const record = harness.history!.saved[0]!
    expect(record).toMatchObject({
      schemaVersion: 1,
      sessionId: 'session-1',
      toolName: 'pwsh',
      callId: 'call-1',
      approvalReason: 'run tests outside sandbox',
      arguments: '{"command":"npm test"}',
      status: 'settled',
      outcome: 'allowed-once',
      decidedBy: 'reviewer',
      verdict: { decision: 'allow', reason: 'Authorized by the latest user message.' },
      failureCode: null,
      failureDetail: null,
      delegationReason: null,
      model: { provider: 'review-provider', model: 'review-model', reasoningEffort: 'high' },
      config: historyConfig(harness.state.settings),
      evidence: { userMessages: 1, toolCalls: 0, pendingArgsChars: 22, truncated: false },
      usage: USAGE,
    })
    expect(Object.keys(record.config ?? {})).not.toContain('historyLimit')
    expect(record.config).not.toHaveProperty('reviewerProvider')
    expect(record.times).toEqual({
      requestedAt: 500_000,
      evidenceReadyAt: 500_000,
      reviewStartedAt: 500_000,
      verdictAt: 500_000,
      finishedAt: 500_000,
    })
    expect(record.updatedAt).toBe(500_000)
    expect(record.createdAt).toBe(500_000)
  })

  it('persists sanitized reviewer diagnostics reported before a terminal allow', async () => {
    const diagnostics = {
      schemaVersion: 1,
      attempts: [
        {
          request: 1,
          phase: 'format-correction',
          finish: 'stop',
          blocks: { text: 1, reasoning: 0, toolCalls: 0 },
          textChars: 66,
          reasoningChars: 0,
          textShape: 'json-fenced',
          toolCalls: [],
          toolCallsOmitted: 0,
          normalizations: ['strip-json-fence'],
          verdictSource: 'plain-text',
          outcome: 'accepted',
          failureDetail: null,
          rawModelText: 'SECRET-MODEL-TEXT',
        },
      ],
    } as unknown as NonNullable<HistoryRecord['diagnostics']>
    const harness = setupHarness({
      onReview: async (input) => {
        input.onDiagnostics?.(diagnostics)
        return { decision: 'allow', reason: 'Authorized by the latest user message.' }
      },
    })

    expect(await harness.gate.handle(createInvocation().invocation)).toBe('allowed-once')
    const record = harness.history!.saved.at(-1)!
    expect(record.diagnostics).toEqual({
      schemaVersion: 1,
      attempts: [
        {
          request: 1,
          phase: 'format-correction',
          finish: 'stop',
          blocks: { text: 1, reasoning: 0, toolCalls: 0 },
          textChars: 66,
          reasoningChars: 0,
          textShape: 'json-fenced',
          toolCalls: [],
          toolCallsOmitted: 0,
          normalizations: ['strip-json-fence'],
          verdictSource: 'plain-text',
          outcome: 'accepted',
          failureDetail: null,
        },
      ],
    })
    expect(JSON.stringify(record)).not.toContain('SECRET-MODEL-TEXT')
  })

  it('records the effective follow-mode agent route in the model snapshot', async () => {
    const settings = makeSettings({
      reviewerRouteMode: 'follow',
      reviewerProvider: 'saved-provider',
      reviewerModel: 'saved-model',
      reviewerReasoningEffort: 'saved-effort',
    })
    const harness = setupHarness({ settings })
    const agentRoute = {
      provider: 'agent-provider',
      model: 'agent-model',
      reasoningEffort: 'agent-reasoning',
    }
    const { invocation, resolveRouteSettings } = createInvocation({ agentRoute })
    expect(await harness.gate.handle(invocation)).toBe('allowed-once')
    expect(resolveRouteSettings.length).toBeGreaterThanOrEqual(1)
    expect(resolveRouteSettings.every((called) => called.reviewerRouteMode === 'follow')).toBe(true)
    const reviewInput = harness.reviewed.calls[0]!
    // 核心审查循环拿到的会话被锁定为同一有效路由，而不是再次读取实时代理路由。
    expect(reviewInput.session).not.toBe(invocation.reviewer)
    expect(reviewInput.session.resolveRoute(reviewInput.settings)).toEqual(agentRoute)
    const saved = harness.history!.saved[0]!
    expect(saved.model).toEqual({
      provider: 'agent-provider',
      model: 'agent-model',
      reasoningEffort: 'agent-reasoning',
    })
    expect(saved.config).toEqual(historyConfig(settings))
  })

  it('allows each valid request separately without caching approval', async () => {
    const harness = setupHarness()
    const first = createInvocation({ callId: 'call-1' })
    const second = createInvocation({
      callId: 'call-2',
      loadEvidenceContext: async () => ({ cwd: '/workspace/demo', events: eventsForCall('call-2') }),
    })
    expect(await harness.gate.handle(first.invocation)).toBe('allowed-once')
    expect(await harness.gate.handle(second.invocation)).toBe('allowed-once')
    expect(harness.reviewed.calls).toHaveLength(2)
    expect(harness.history!.saved).toHaveLength(2)
    expect(harness.history!.saved.map((record) => record.callId)).toEqual(['call-1', 'call-2'])
    expect(first.stats.nextCalls).toBe(0)
    expect(second.stats.nextCalls).toBe(0)
  })

  it('delegates under ask-human when the allow record cannot be saved', async () => {
    const harness = setupHarness()
    harness.history!.state.failSave = (record, call) =>
      call === 1 && record.outcome === 'allowed-once'
    const { invocation, stats } = createInvocation({ next: async () => 'rejected' })
    expect(await harness.gate.handle(invocation)).toBe('rejected')
    expect(stats.nextCalls).toBe(1)
    expect(harness.reviewed.calls).toHaveLength(1)
    expect(harness.history!.saved.map((record) => record.status)).toEqual(['delegated', 'settled'])
    expect(harness.history!.saved.map((record) => record.outcome)).toEqual([null, 'rejected'])
    expect(harness.history!.saved[0]).toMatchObject({
      delegationReason: 'review-failed',
      failureCode: 'HISTORY_UNAVAILABLE',
    })
    expect(harness.history!.saved[1]).toMatchObject({
      decidedBy: 'human',
      status: 'settled',
      outcome: 'rejected',
    })
    expect(harness.history!.saved[1]?.verdict).toEqual({
      decision: 'allow',
      reason: 'The requested command is explicitly authorized.',
    })
  })

  it('rejects under deny policy and attempts a failure-policy record when the allow save fails', async () => {
    const harness = setupHarness({ settings: makeSettings({ failurePolicy: 'deny' }) })
    harness.history!.state.failSave = (record, call) =>
      call === 1 && record.outcome === 'allowed-once'
    const { invocation, stats } = createInvocation({ next: async () => 'allowed-once' })
    expect(await harness.gate.handle(invocation)).toBe('rejected')
    expect(stats.nextCalls).toBe(0)
    expect(harness.history!.saveCalls).toBe(2)
    expect(harness.history!.saved).toHaveLength(1)
    expect(harness.history!.saved[0]).toMatchObject({
      status: 'settled',
      outcome: 'rejected',
      decidedBy: 'failure-policy',
      failureCode: 'HISTORY_UNAVAILABLE',
      verdict: { decision: 'allow', reason: 'The requested command is explicitly authorized.' },
    })
    const reason = harness.gate.takeDenialReason('session-1', 'call-1')
    expect(reason).toContain('record could not be saved')
    expect(harness.gate.takeDenialReason('session-1', 'call-1')).toBeUndefined()
  })

  it('never auto-allows when history is closed or absent', async () => {
    const closed = setupHarness()
    closed.history!.closed = true
    const first = createInvocation({ next: async () => 'cancelled' })
    expect(await closed.gate.handle(first.invocation)).toBe('cancelled')
    expect(first.stats.nextCalls).toBe(1)
    expect(closed.reviewed.calls).toHaveLength(1)
    expect(closed.history!.saved).toHaveLength(0)

    const absent = setupHarness({ history: null })
    const second = createInvocation({ next: async () => 'rejected' })
    expect(await absent.gate.handle(second.invocation)).toBe('rejected')
    expect(second.stats.nextCalls).toBe(1)
    expect(absent.reviewed.calls).toHaveLength(1)

    const denied = setupHarness({ history: null, settings: makeSettings({ failurePolicy: 'deny' }) })
    const third = createInvocation({ next: async () => 'allowed-once' })
    expect(await denied.gate.handle(third.invocation)).toBe('rejected')
    expect(third.stats.nextCalls).toBe(0)
    expect(denied.gate.takeDenialReason('session-1', 'call-1')).toContain('record could not be saved')
  })

  it('does not allow when the request is aborted while the allow record is being saved', async () => {
    const controller = new AbortController()
    const harness = setupHarness()
    harness.history!.state.onSave = (_record, call) => {
      if (call === 1) controller.abort()
    }
    const { invocation, stats } = createInvocation({ signal: controller.signal })
    expect(await harness.gate.handle(invocation)).toBe('cancelled')
    expect(stats.nextCalls).toBe(0)
    expect(harness.history!.saved.map((record) => record.outcome)).toEqual([
      'allowed-once',
      'cancelled',
    ])
    const last = harness.history!.saved.at(-1)!
    expect(last).toMatchObject({
      status: 'settled',
      outcome: 'cancelled',
      decidedBy: 'system',
    })
  })

  it('does not allow when eligibility changes while the allow record is being saved', async () => {
    const harness = setupHarness()
    let selected = true
    harness.history!.state.onSave = (_record, call) => {
      if (call === 1) selected = false
    }
    const { invocation, stats } = createInvocation({
      isSelected: () => selected,
      next: async () => 'rejected',
    })
    expect(await harness.gate.handle(invocation)).toBe('rejected')
    expect(stats.nextCalls).toBe(1)
    const last = harness.history!.saved.at(-1)!
    expect(last).toMatchObject({
      status: 'settled',
      outcome: 'rejected',
      decidedBy: 'human',
      delegationReason: 'invalidated',
    })
    expect(last.times.delegatedAt).toBeDefined()
    expect(last.times.finishedAt).toBeDefined()
  })
})

describe('injected clock requirement', () => {
  it('requires an injected clock and never falls back to the wall clock', () => {
    const settings = makeSettings()
    const history = createFakeHistory()
    const reviewed = createReviewStub()
    const base = {
      readSettings: () => settings,
      review: reviewed.review,
      history: history.journal,
    }
    expect(() =>
      createApprovalGate({ ...base, now: undefined } as unknown as ApprovalGateOptions),
    ).toThrow(TypeError)
    expect(() =>
      createApprovalGate(base as unknown as ApprovalGateOptions),
    ).toThrow('injected now clock')
    expect(() =>
      createApprovalGate({ ...base, now: 42 } as unknown as ApprovalGateOptions),
    ).toThrow(TypeError)
    expect(reviewed.calls).toHaveLength(0)
    expect(history.beginInputs).toHaveLength(0)
    expect(history.saved).toHaveLength(0)
  })
})

describe('follow-mode route stability', () => {
  const ROUTE_A: ReviewerRoute = {
    provider: 'agent-provider-a',
    model: 'agent-model-a',
    reasoningEffort: 'high',
  }
  const ROUTE_B: ReviewerRoute = {
    provider: 'agent-provider-b',
    model: 'agent-model-b',
    reasoningEffort: 'low',
  }

  it('invalidates when the follow-mode route changes while evidence is loading', async () => {
    const pending = deferred<ApprovalEvidenceContext>()
    let currentRoute: ReviewerRoute = ROUTE_A
    const harness = setupHarness({
      settings: makeSettings({ reviewerRouteMode: 'follow' }),
      onReview: () => {
        throw new Error('review must not run after the effective route changed')
      },
    })
    const { invocation, stats } = createInvocation({
      resolveRoute: () => currentRoute,
      loadEvidenceContext: () => pending.promise,
      next: async () => 'rejected',
    })
    const outcome = harness.gate.handle(invocation)
    await flushMicrotasks()
    currentRoute = ROUTE_B
    pending.resolve({ cwd: '/workspace/demo', events: eventsForCall('call-1') })
    expect(await outcome).toBe('rejected')
    expect(stats.nextCalls).toBe(1)
    expect(harness.reviewed.calls).toHaveLength(0)
    expect(harness.history!.saved[0]).toMatchObject({
      status: 'delegated',
      delegationReason: 'invalidated',
      model: ROUTE_A,
    })
    expect(harness.history!.saved.some((record) => record.outcome === 'allowed-once')).toBe(false)
  })

  it('locks the route for the review loop and invalidates when the follow-mode route changes during review', async () => {
    const pending = deferred<Verdict>()
    let currentRoute: ReviewerRoute = ROUTE_A
    let routeUsedByReview: ReviewerRoute | undefined
    const harness = setupHarness({
      settings: makeSettings({ reviewerRouteMode: 'follow' }),
      onReview: (input) => {
        // 模拟代理在审查进行中切换主模型路由：底层端口已返回 B，锁定会话仍须给审查循环 A。
        currentRoute = ROUTE_B
        routeUsedByReview = input.session.resolveRoute(input.settings)
        return pending.promise
      },
    })
    const { invocation, stats } = createInvocation({
      resolveRoute: () => currentRoute,
      next: async () => 'rejected',
    })
    const outcome = harness.gate.handle(invocation)
    await flushMicrotasks()
    expect(harness.reviewed.calls).toHaveLength(1)
    expect(routeUsedByReview).toEqual(ROUTE_A)
    expect(invocation.reviewer.resolveRoute(harness.state.settings)).toEqual(ROUTE_B)

    pending.resolve({ decision: 'allow', reason: 'Allowed under the old agent route.' })
    expect(await outcome).toBe('rejected')
    expect(stats.nextCalls).toBe(1)
    expect(harness.history!.saved[0]).toMatchObject({
      status: 'delegated',
      delegationReason: 'invalidated',
      failureCode: null,
      model: ROUTE_A,
    })
    expect(harness.history!.saved.some((record) => record.outcome === 'allowed-once')).toBe(false)
    expect(harness.history!.saved.at(-1)).toMatchObject({
      status: 'settled',
      outcome: 'rejected',
      decidedBy: 'human',
      model: ROUTE_A,
    })
  })

  it('does not allow when the follow-mode route changes while the allow record is being saved', async () => {
    let currentRoute: ReviewerRoute = ROUTE_A
    const harness = setupHarness({
      settings: makeSettings({ reviewerRouteMode: 'follow' }),
      onReview: () => ({ decision: 'allow', reason: 'Authorized under route A.' }),
    })
    harness.history!.state.onSave = (_record, call) => {
      if (call === 1) currentRoute = ROUTE_B
    }
    const { invocation, stats } = createInvocation({
      resolveRoute: () => currentRoute,
      next: async () => 'rejected',
    })
    expect(await harness.gate.handle(invocation)).toBe('rejected')
    expect(stats.nextCalls).toBe(1)
    expect(harness.history!.saved.at(-1)).toMatchObject({
      status: 'settled',
      outcome: 'rejected',
      decidedBy: 'human',
      delegationReason: 'invalidated',
      model: ROUTE_A,
    })
  })
})

describe('approval gate cancellation and invalidation', () => {
  it('returns cancelled for a pre-aborted request and records the cancelled terminal state', async () => {
    const controller = new AbortController()
    controller.abort()
    const harness = setupHarness({
      settings: makeSettings({ failurePolicy: 'deny' }),
      onReview: () => {
        throw new Error('review must not run for an aborted request')
      },
    })
    const { invocation, stats } = createInvocation({ signal: controller.signal })
    expect(await harness.gate.handle(invocation)).toBe('cancelled')
    expect(stats.nextCalls).toBe(0)
    expect(stats.loadEvidenceCalls).toBe(0)
    expect(stats.resolveRouteCalls).toBe(0)
    expect(harness.reviewed.calls).toHaveLength(0)
    expect(harness.history!.saved).toHaveLength(1)
    expect(harness.history!.saved[0]).toMatchObject({
      status: 'settled',
      outcome: 'cancelled',
      decidedBy: 'system',
      verdict: null,
    })
    expect(harness.history!.saved[0]?.times.finishedAt).toBe(1_000_000)
  })

  it('returns cancelled during review even when the review resolves allow', async () => {
    const controller = new AbortController()
    const pending = deferred<Verdict>()
    const harness = setupHarness({ onReview: () => pending.promise })
    const { invocation, stats } = createInvocation({ signal: controller.signal })
    const outcome = harness.gate.handle(invocation)
    await flushMicrotasks()
    expect(harness.reviewed.calls).toHaveLength(1)
    controller.abort()
    pending.resolve({ decision: 'allow', reason: 'Too late to allow.' })
    expect(await outcome).toBe('cancelled')
    expect(stats.nextCalls).toBe(0)
    const last = harness.history!.saved.at(-1)!
    expect(last).toMatchObject({
      status: 'settled',
      outcome: 'cancelled',
      decidedBy: 'system',
      verdict: { decision: 'allow', reason: 'Too late to allow.' },
    })
  })

  it('returns cancelled even when history is closed', async () => {
    const controller = new AbortController()
    controller.abort()
    const harness = setupHarness()
    harness.history!.closed = true
    const { invocation, stats } = createInvocation({ signal: controller.signal })
    expect(await harness.gate.handle(invocation)).toBe('cancelled')
    expect(stats.nextCalls).toBe(0)
    expect(harness.history!.saved).toHaveLength(0)
  })

  it('discards an allow when the preset changes during review', async () => {
    const pending = deferred<Verdict>()
    let selected = true
    const harness = setupHarness({ onReview: () => pending.promise })
    const { invocation, stats } = createInvocation({
      isSelected: () => selected,
      next: async () => 'rejected',
    })
    const outcome = harness.gate.handle(invocation)
    await flushMicrotasks()
    expect(harness.reviewed.calls).toHaveLength(1)
    selected = false
    pending.resolve({ decision: 'allow', reason: 'Would have been allowed.' })
    expect(await outcome).toBe('rejected')
    expect(stats.nextCalls).toBe(1)
    expect(savedOutcomes(harness.history)).toEqual([null, 'rejected'])
    expect(harness.history!.saved[0]).toMatchObject({
      status: 'delegated',
      delegationReason: 'invalidated',
      outcome: null,
      decidedBy: null,
    })
    expect(harness.history!.saved.some((record) => record.outcome === 'allowed-once')).toBe(false)
  })

  it('discards an allow when another setting changes during review', async () => {
    const pending = deferred<Verdict>()
    const harness = setupHarness({ onReview: () => pending.promise })
    const { invocation, stats } = createInvocation({ next: async () => 'unavailable' })
    const outcome = harness.gate.handle(invocation)
    await flushMicrotasks()
    harness.state.settings = makeSettings({ reviewerMaxRounds: 9 })
    pending.resolve({ decision: 'allow', reason: 'Based on the old settings.' })
    expect(await outcome).toBe('unavailable')
    expect(stats.nextCalls).toBe(1)
    expect(harness.history!.saved[0]).toMatchObject({
      status: 'delegated',
      delegationReason: 'invalidated',
    })
    expect(harness.history!.saved.some((record) => record.outcome === 'allowed-once')).toBe(false)
  })

  it('treats an unreadable changed setting as invalidated during review', async () => {
    const pending = deferred<Verdict>()
    let failReads = false
    const initial = makeSettings()
    const harness = setupHarness({
      readSettings: () => {
        if (failReads) throw new Error('config changed and cannot be read')
        return initial
      },
      onReview: () => pending.promise,
    })
    const { invocation, stats } = createInvocation({ next: async () => 'rejected' })
    const outcome = harness.gate.handle(invocation)
    await flushMicrotasks()
    failReads = true
    pending.resolve({ decision: 'allow', reason: 'Stale.' })
    expect(await outcome).toBe('rejected')
    expect(stats.nextCalls).toBe(1)
    expect(harness.history!.saved[0]?.delegationReason).toBe('invalidated')
  })

  it('does not invalidate an allow when only historyLimit changes during review', async () => {
    const pending = deferred<Verdict>()
    const harness = setupHarness({ onReview: () => pending.promise })
    const { invocation, stats } = createInvocation()
    const outcome = harness.gate.handle(invocation)
    await flushMicrotasks()
    harness.state.settings = makeSettings({ historyLimit: harness.state.settings.historyLimit + 1 })
    pending.resolve({ decision: 'allow', reason: 'Authorized.' })
    expect(await outcome).toBe('allowed-once')
    expect(stats.nextCalls).toBe(0)
    expect(harness.history!.saved).toHaveLength(1)
    expect(harness.history!.saved[0]).toMatchObject({
      status: 'settled',
      outcome: 'allowed-once',
      decidedBy: 'reviewer',
    })
    expect(harness.history!.saved[0]?.config).toEqual(historyConfig(makeSettings()))
  })

  it('discards an allow when the preset changes while evidence is loading', async () => {
    const pending = deferred<ApprovalEvidenceContext>()
    let selected = true
    const harness = setupHarness({
      settings: makeSettings({ failurePolicy: 'deny' }),
      onReview: () => {
        throw new Error('review must not run after invalidation')
      },
    })
    const { invocation, stats } = createInvocation({
      isSelected: () => selected,
      loadEvidenceContext: () => pending.promise,
      next: async () => 'rejected',
    })
    const outcome = harness.gate.handle(invocation)
    await flushMicrotasks()
    selected = false
    pending.resolve({ cwd: '/workspace/demo', events: eventsForCall('call-1') })
    expect(await outcome).toBe('rejected')
    expect(stats.nextCalls).toBe(1)
    expect(stats.loadEvidenceCalls).toBe(1)
    expect(harness.reviewed.calls).toHaveLength(0)
    expect(harness.history!.saved[0]).toMatchObject({
      status: 'delegated',
      delegationReason: 'invalidated',
    })
  })

  it('discards an allow when the preset changes while the evidence loader rejects the abort', async () => {
    const pending = deferred<ApprovalEvidenceContext>()
    let selected = true
    const harness = setupHarness({ onReview: () => { throw new Error('review must not run') } })
    const { invocation, stats } = createInvocation({
      isSelected: () => selected,
      loadEvidenceContext: () => pending.promise,
      next: async () => 'rejected',
    })
    const outcome = harness.gate.handle(invocation)
    await flushMicrotasks()
    selected = false
    pending.reject(new Error('evidence access failed after switch'))
    expect(await outcome).toBe('rejected')
    expect(stats.nextCalls).toBe(1)
    expect(harness.reviewed.calls).toHaveLength(0)
    expect(harness.history!.saved[0]).toMatchObject({
      status: 'delegated',
      delegationReason: 'invalidated',
    })
  })

  it('discards an allow when settings change during evidence loading', async () => {
    const pending = deferred<ApprovalEvidenceContext>()
    const harness = setupHarness({ onReview: () => { throw new Error('review must not run') } })
    const { invocation, stats } = createInvocation({
      loadEvidenceContext: () => pending.promise,
      next: async () => 'rejected',
    })
    const outcome = harness.gate.handle(invocation)
    await flushMicrotasks()
    harness.state.settings = makeSettings({ maxToolCallSummaryChars: 700 })
    pending.resolve({ cwd: '/workspace/demo', events: eventsForCall('call-1') })
    expect(await outcome).toBe('rejected')
    expect(stats.nextCalls).toBe(1)
    expect(harness.reviewed.calls).toHaveLength(0)
    expect(harness.history!.saved[0]?.delegationReason).toBe('invalidated')
  })

  it('dispose aborts an in-flight review, discards the allow, and does not wait for the pending human answer', async () => {
    const pendingReview = deferred<Verdict>()
    const pendingHuman = deferred<ApprovalOutcome>()
    const harness = setupHarness({ onReview: () => pendingReview.promise })
    const { invocation, stats } = createInvocation({ next: () => pendingHuman.promise })
    let handleSettled = false
    const outcome = harness.gate.handle(invocation).then((value) => {
      handleSettled = true
      return value
    })
    await flushMicrotasks()
    expect(harness.reviewed.calls).toHaveLength(1)
    const reviewSignal = harness.reviewed.calls[0]!.signal
    expect(reviewSignal?.aborted).toBe(false)

    const disposePromise = harness.gate.dispose()
    expect(reviewSignal?.aborted).toBe(true)
    pendingReview.resolve({ decision: 'allow', reason: 'Stale allow after dispose.' })
    await disposePromise
    expect(handleSettled).toBe(false)
    expect(stats.nextCalls).toBe(1)
    expect(harness.history!.saved.map((record) => record.status)).toEqual(['delegated'])
    expect(harness.history!.saved[0]).toMatchObject({
      delegationReason: 'invalidated',
      outcome: null,
      decidedBy: null,
    })

    pendingHuman.resolve('rejected')
    expect(await outcome).toBe('rejected')
    expect(handleSettled).toBe(true)
    expect(harness.history!.saved.map((record) => record.status)).toEqual(['delegated', 'settled'])
    expect(harness.history!.saved[1]).toMatchObject({
      outcome: 'rejected',
      decidedBy: 'human',
    })
  })

  it('dispose is idempotent and clears denial state so a later request is not told the window is open', async () => {
    const harness = setupHarness({
      onReview: (_input, call) => ({ decision: 'deny', reason: `denied ${call}` }),
    })
    for (let index = 1; index <= 3; index += 1) {
      const callId = `call-${index}`
      const { invocation } = createInvocation({
        callId,
        loadEvidenceContext: async () => ({ cwd: '/workspace/demo', events: eventsForCall(callId) }),
      })
      expect(await harness.gate.handle(invocation)).toBe('rejected')
    }
    expect(harness.gate.takeDenialReason('session-1', 'call-1')).toBe('denied 1')
    const firstDispose = harness.gate.dispose()
    const secondDispose = harness.gate.dispose()
    expect(secondDispose).toBe(firstDispose)
    await firstDispose
    expect(harness.gate.takeDenialReason('session-1', 'call-2')).toBeUndefined()

    const fresh = createInvocation({
      callId: 'call-4',
      loadEvidenceContext: async () => ({ cwd: '/workspace/demo', events: eventsForCall('call-4') }),
      next: async () => 'cancelled',
    })
    expect(await harness.gate.handle(fresh.invocation)).toBe('cancelled')
    expect(fresh.stats.nextCalls).toBe(1)
    expect(harness.reviewed.calls).toHaveLength(3)
  })
})

describe('reviewer denials and denial feedback', () => {
  it('rejects a reviewer denial, saves the reviewer record, and returns its reason once', async () => {
    const harness = setupHarness({
      onReview: () => ({ decision: 'deny', reason: 'The pending command is not authorized.' }),
    })
    const { invocation, stats } = createInvocation()
    expect(await harness.gate.handle(invocation)).toBe('rejected')
    expect(stats.nextCalls).toBe(0)
    expect(harness.history!.saved).toHaveLength(1)
    expect(harness.history!.saved[0]).toMatchObject({
      status: 'settled',
      outcome: 'rejected',
      decidedBy: 'reviewer',
      failureCode: null,
      verdict: { decision: 'deny', reason: 'The pending command is not authorized.' },
    })

    expect(harness.gate.takeDenialReason('session-1', 'call-1')).toBe(
      'The pending command is not authorized.',
    )
    expect(harness.gate.takeDenialReason('session-1', 'call-1')).toBeUndefined()
    expect(harness.gate.takeDenialReason('session-2', 'call-1')).toBeUndefined()
    expect(harness.gate.takeDenialReason('session-1', 'call-2')).toBeUndefined()
  })

  it('labels default reviewer denials as reviewer-model automatic denials', async () => {
    expect(makeSettings().reviewerDenyPolicy).toBe('deny')
    const harness = setupHarness({
      settings: makeSettings(),
      onReview: () => ({ decision: 'deny', reason: 'The pending command is not authorized.' }),
    })
    const { invocation } = createInvocation()
    expect(await harness.gate.handle(invocation)).toBe('rejected')
    expect(harness.gate.takeDenialNotice('session-1', 'call-1')).toEqual({
      kind: 'reviewer-auto',
      reason: 'The pending command is not authorized.',
    })
    expect(harness.gate.takeDenialNotice('session-1', 'call-1')).toBeUndefined()
  })

  it('sends a reviewer denial to human review when configured and marks a human rejection as reviewed denial', async () => {
    const harness = setupHarness({
      settings: makeSettings({ reviewerDenyPolicy: 'ask-human' }),
      onReview: () => ({ decision: 'deny', reason: 'The pending command is not authorized.' }),
    })
    const { invocation, stats } = createInvocation({ next: async () => 'rejected' })

    expect(await harness.gate.handle(invocation)).toBe('rejected')
    expect(stats.nextCalls).toBe(1)
    expect(harness.history!.saved.map((record) => record.status)).toEqual(['delegated', 'settled'])
    expect(harness.history!.saved[0]).toMatchObject({
      status: 'delegated',
      delegationReason: 'reviewer-denied',
      verdict: { decision: 'deny', reason: 'The pending command is not authorized.' },
    })
    expect(harness.history!.saved[1]).toMatchObject({
      status: 'settled',
      outcome: 'rejected',
      decidedBy: 'human',
      delegationReason: 'reviewer-denied',
      verdict: { decision: 'deny', reason: 'The pending command is not authorized.' },
    })
    expect(harness.gate.takeDenialNotice('session-1', 'call-1')).toEqual({
      kind: 'reviewer-human',
      reason: 'The pending command is not authorized.',
    })
  })

  it('allows a human to override a reviewer denial without emitting a denial notice', async () => {
    const harness = setupHarness({
      settings: makeSettings({ reviewerDenyPolicy: 'ask-human' }),
      onReview: () => ({ decision: 'deny', reason: 'The reviewer was overly cautious.' }),
    })
    const { invocation, stats } = createInvocation({ next: async () => 'allowed-once' })

    expect(await harness.gate.handle(invocation)).toBe('allowed-once')
    expect(stats.nextCalls).toBe(1)
    expect(harness.history!.saved.at(-1)).toMatchObject({
      status: 'settled',
      outcome: 'allowed-once',
      decidedBy: 'human',
      delegationReason: 'reviewer-denied',
      verdict: { decision: 'deny', reason: 'The reviewer was overly cautious.' },
    })
    expect(harness.gate.takeDenialNotice('session-1', 'call-1')).toBeUndefined()
  })

  it('labels human rejection after a failed review as a direct human denial without a reviewer reason', async () => {
    const harness = setupHarness({
      settings: makeSettings({ failurePolicy: 'ask-human' }),
      onReview: async () => {
        throw new ReviewFailure('REVIEWER_FAILED', 'model failed', 'stream_error')
      },
    })
    const { invocation } = createInvocation({ next: async () => 'rejected' })

    expect(await harness.gate.handle(invocation)).toBe('rejected')
    expect(harness.history!.saved.at(-1)).toMatchObject({
      outcome: 'rejected',
      decidedBy: 'human',
      failureCode: 'REVIEWER_FAILED',
    })
    expect(harness.gate.takeDenialNotice('session-1', 'call-1')).toEqual({
      kind: 'human-direct',
    })
  })

  it('labels failure-policy automatic rejection as a policy denial rather than a reviewer-model denial', async () => {
    const harness = setupHarness({
      settings: makeSettings({ failurePolicy: 'deny' }),
      onReview: async () => {
        throw new ReviewFailure('REVIEWER_FAILED', 'model failed', 'stream_error')
      },
    })
    const { invocation } = createInvocation()
    expect(await harness.gate.handle(invocation)).toBe('rejected')
    const notice = harness.gate.takeDenialNotice('session-1', 'call-1')
    expect(notice?.kind).toBe('failure-policy')
    expect(notice?.reason).toContain('failurePolicy=deny')
  })

  it('caps a denial reason to 1200 characters', async () => {
    const longReason = 'r'.repeat(1500)
    const harness = setupHarness({ onReview: () => ({ decision: 'deny', reason: longReason }) })
    const { invocation } = createInvocation()
    expect(await harness.gate.handle(invocation)).toBe('rejected')
    const reason = harness.gate.takeDenialReason('session-1', 'call-1')
    expect(reason).toHaveLength(1200)
    expect(reason).toBe(longReason.slice(0, 1200))
    expect(harness.gate.takeDenialReason('session-1', 'call-1')).toBeUndefined()
  })

  it('expires a denial reason after 60 seconds and keeps reasons for other calls separate', async () => {
    const harness = setupHarness({
      onReview: (input) => ({ decision: 'deny', reason: `denied ${input.evidence.pending.callId}` }),
    })
    const call = async (callId: string): Promise<ApprovalOutcome> => {
      const { invocation } = createInvocation({
        callId,
        loadEvidenceContext: async () => ({ cwd: '/workspace/demo', events: eventsForCall(callId) }),
      })
      return harness.gate.handle(invocation)
    }
    expect(await call('call-1')).toBe('rejected')
    expect(await call('call-2')).toBe('rejected')
    harness.clock.advance(59_999)
    expect(harness.gate.takeDenialReason('session-1', 'call-1')).toBe('denied call-1')
    harness.clock.advance(1)
    expect(harness.gate.takeDenialReason('session-1', 'call-2')).toBeUndefined()
    expect(harness.gate.takeDenialReason('session-1', 'call-1')).toBeUndefined()
  })

  it('rejects the third consecutive denial, records it, and delegates later requests in the window', async () => {
    const harness = setupHarness({
      onReview: (input) => ({ decision: 'deny', reason: `denied ${input.evidence.pending.callId}` }),
    })
    const makeCall = (index: number) => {
      const callId = `call-${index}`
      return createInvocation({
        callId,
        loadEvidenceContext: async () => ({ cwd: '/workspace/demo', events: eventsForCall(callId) }),
        next: async () => 'unavailable',
      })
    }
    for (let index = 1; index <= 3; index += 1) {
      const current = makeCall(index)
      expect(await harness.gate.handle(current.invocation)).toBe('rejected')
      expect(current.stats.nextCalls).toBe(0)
      expect(harness.gate.takeDenialReason('session-1', `call-${index}`)).toBe(`denied call-${index}`)
    }
    expect(harness.reviewed.calls).toHaveLength(3)
    expect(harness.history!.saved).toHaveLength(3)
    expect(harness.history!.saved.every((record) => record.decidedBy === 'reviewer')).toBe(true)

    const fourth = makeCall(4)
    harness.clock.advance(4 * 60_000)
    expect(await harness.gate.handle(fourth.invocation)).toBe('unavailable')
    expect(fourth.stats.nextCalls).toBe(1)
    expect(fourth.stats.loadEvidenceCalls).toBe(0)
    expect(harness.reviewed.calls).toHaveLength(3)
    expect(harness.history!.saved).toHaveLength(5)
    expect(harness.history!.saved[3]).toMatchObject({
      status: 'delegated',
      delegationReason: 'consecutive-denials',
      failureCode: null,
    })
    expect(harness.history!.saved[4]).toMatchObject({
      status: 'settled',
      outcome: 'unavailable',
      decidedBy: 'human',
    })

    const fifth = makeCall(5)
    expect(await harness.gate.handle(fifth.invocation)).toBe('unavailable')
    expect(fifth.stats.nextCalls).toBe(1)
    expect(harness.reviewed.calls).toHaveLength(3)

    const otherSession = createInvocation({
      sessionId: 'session-2',
      callId: 'call-6',
      loadEvidenceContext: async () => ({ cwd: '/workspace/demo', events: eventsForCall('call-6') }),
    })
    expect(await harness.gate.handle(otherSession.invocation)).toBe('rejected')
    expect(harness.reviewed.calls).toHaveLength(4)
  })

  it('clears consecutive denials after a successful reviewer allow', async () => {
    const harness = setupHarness({
      onReview: (_input, call) =>
        call === 3
          ? { decision: 'allow', reason: 'Authorized.' }
          : { decision: 'deny', reason: `denied ${call}` },
    })
    const call = async (index: number): Promise<ApprovalOutcome> => {
      const callId = `call-${index}`
      const { invocation, stats } = createInvocation({
        callId,
        loadEvidenceContext: async () => ({ cwd: '/workspace/demo', events: eventsForCall(callId) }),
      })
      const outcome = await harness.gate.handle(invocation)
      expect(stats.nextCalls).toBe(0)
      return outcome
    }
    expect(await call(1)).toBe('rejected')
    expect(await call(2)).toBe('rejected')
    expect(await call(3)).toBe('allowed-once')
    expect(await call(4)).toBe('rejected')
    expect(await call(5)).toBe('rejected')
    expect(harness.reviewed.calls).toHaveLength(5)

    const sixth = createInvocation({
      callId: 'call-6',
      loadEvidenceContext: async () => ({ cwd: '/workspace/demo', events: eventsForCall('call-6') }),
    })
    expect(await harness.gate.handle(sixth.invocation)).toBe('rejected')
    expect(sixth.stats.nextCalls).toBe(0)
    expect(harness.reviewed.calls).toHaveLength(6)
  })

  it('lets the denial window expire and then requires three fresh denials', async () => {
    const harness = setupHarness({
      onReview: (input) => ({ decision: 'deny', reason: `denied ${input.evidence.pending.callId}` }),
    })
    const call = async (index: number) => {
      const callId = `call-${index}`
      const current = createInvocation({
        callId,
        loadEvidenceContext: async () => ({ cwd: '/workspace/demo', events: eventsForCall(callId) }),
      })
      return { outcome: await harness.gate.handle(current.invocation), current }
    }
    for (let index = 1; index <= 3; index += 1) {
      expect((await call(index)).outcome).toBe('rejected')
    }
    harness.clock.advance(DENIAL_WINDOW_MS)
    const afterExpiry = await call(4)
    expect(afterExpiry.outcome).toBe('rejected')
    expect(afterExpiry.current.stats.nextCalls).toBe(0)
    expect(afterExpiry.current.stats.loadEvidenceCalls).toBe(1)
    const fifth = await call(5)
    expect(fifth.outcome).toBe('rejected')
    expect(fifth.current.stats.nextCalls).toBe(0)
    expect(harness.reviewed.calls).toHaveLength(5)

    const sixth = await call(6)
    expect(sixth.outcome).toBe('rejected')
    expect(sixth.current.stats.nextCalls).toBe(0)
    const seventh = await call(7)
    expect(seventh.outcome).toBe('rejected')
    expect(seventh.current.stats.nextCalls).toBe(1)
    expect(seventh.current.stats.loadEvidenceCalls).toBe(0)
    expect(harness.reviewed.calls).toHaveLength(6)
  })
})

describe('review failures and failure policy', () => {
  it('always delegates reviewer unavailable and not-configured failures under deny policy', async () => {
    const cases = [
      ['REVIEWER_MODEL_UNAVAILABLE', 'reviewer-model-unavailable'],
      ['REVIEWER_NOT_CONFIGURED', 'reviewer-not-configured'],
    ] as const
    for (const [code, delegationReason] of cases) {
      const harness = setupHarness({
        settings: makeSettings({ failurePolicy: 'deny' }),
        onReview: () => {
          throw new ReviewFailure(code, 'reviewer unavailable', 'route_failure')
        },
      })
      const { invocation, stats } = createInvocation({ next: async () => 'rejected' })
      expect(await harness.gate.handle(invocation)).toBe('rejected')
      expect(stats.nextCalls).toBe(1)
      expect(harness.history!.saved).toHaveLength(2)
      expect(harness.history!.saved[0]).toMatchObject({
        status: 'delegated',
        delegationReason,
        failureCode: code,
      })
      expect(harness.history!.saved[1]).toMatchObject({
        status: 'settled',
        outcome: 'rejected',
        decidedBy: 'human',
        failureCode: code,
      })
    }
  })

  it('delegates other review failures under ask-human with safe failure details', async () => {
    const harness = setupHarness({
      onReview: () => {
        throw new ReviewFailure('REVIEWER_FAILED', 'provider exploded with SECRET', 'stream_error')
      },
    })
    const { invocation, stats } = createInvocation({ next: async () => 'rejected' })
    expect(await harness.gate.handle(invocation)).toBe('rejected')
    expect(stats.nextCalls).toBe(1)
    expect(harness.history!.saved).toHaveLength(2)
    expect(harness.history!.saved[0]).toMatchObject({
      status: 'delegated',
      delegationReason: 'review-failed',
      failureCode: 'REVIEWER_FAILED',
      failureDetail: 'stream_error',
    })
    expect(JSON.stringify(harness.history!.saved)).not.toContain('SECRET')
    expect(harness.history!.saved[1]).toMatchObject({
      status: 'settled',
      outcome: 'rejected',
      decidedBy: 'human',
    })
  })

  it('rejects and records failure-policy under deny without calling the human', async () => {
    const harness = setupHarness({
      settings: makeSettings({ failurePolicy: 'deny' }),
      onReview: () => {
        throw new ReviewFailure('REVIEWER_TIMEOUT', 'reviewer timed out', 'reviewer_timeout')
      },
    })
    const { invocation, stats } = createInvocation({ next: async () => 'allowed-once' })
    expect(await harness.gate.handle(invocation)).toBe('rejected')
    expect(stats.nextCalls).toBe(0)
    expect(harness.history!.saved).toHaveLength(1)
    expect(harness.history!.saved[0]).toMatchObject({
      status: 'settled',
      outcome: 'rejected',
      decidedBy: 'failure-policy',
      failureCode: 'REVIEWER_TIMEOUT',
      failureDetail: 'reviewer_timeout',
    })
    expect(harness.history!.saved[0]?.times.finishedAt).toBeDefined()
    const reason = harness.gate.takeDenialReason('session-1', 'call-1')
    expect(reason).toContain('REVIEWER_TIMEOUT')
    expect(harness.gate.takeDenialReason('session-1', 'call-1')).toBeUndefined()
  })

  it('maps unknown thrown errors to REVIEWER_FAILED without leaking their message', async () => {
    const harness = setupHarness({
      settings: makeSettings({ failurePolicy: 'deny' }),
      onReview: () => {
        throw new Error('SECRET plain exception')
      },
    })
    const { invocation, stats } = createInvocation()
    expect(await harness.gate.handle(invocation)).toBe('rejected')
    expect(stats.nextCalls).toBe(0)
    expect(harness.history!.saved).toHaveLength(1)
    expect(harness.history!.saved[0]).toMatchObject({
      outcome: 'rejected',
      decidedBy: 'failure-policy',
      failureCode: 'REVIEWER_FAILED',
      failureDetail: null,
    })
    expect(JSON.stringify(harness.history!.saved[0])).not.toContain('SECRET')
  })

  it('returns cancelled when the review itself reports cancellation, regardless of failurePolicy', async () => {
    const harness = setupHarness({
      settings: makeSettings({ failurePolicy: 'deny' }),
      onReview: () => {
        throw new ReviewFailure('CANCELLED', 'review was cancelled')
      },
    })
    const { invocation, stats } = createInvocation()
    expect(await harness.gate.handle(invocation)).toBe('cancelled')
    expect(stats.nextCalls).toBe(0)
    expect(harness.history!.saved).toHaveLength(1)
    expect(harness.history!.saved[0]).toMatchObject({
      status: 'settled',
      outcome: 'cancelled',
      decidedBy: 'system',
    })
  })

  it('does not count failure-policy rejections toward the reviewer denial window', async () => {
    const harness = setupHarness({
      settings: makeSettings({ failurePolicy: 'deny' }),
      onReview: () => {
        throw new ReviewFailure('REVIEWER_FAILED', 'failure', 'stream_error')
      },
    })
    for (let index = 1; index <= 4; index += 1) {
      const callId = `call-${index}`
      const { invocation, stats } = createInvocation({
        callId,
        loadEvidenceContext: async () => ({ cwd: '/workspace/demo', events: eventsForCall(callId) }),
      })
      expect(await harness.gate.handle(invocation)).toBe('rejected')
      expect(stats.nextCalls).toBe(0)
    }
    expect(harness.reviewed.calls).toHaveLength(4)
    expect(harness.history!.saved.every((record) => record.decidedBy === 'failure-policy')).toBe(true)
  })
})

describe('human delegation', () => {
  it('records delegated before next and settled with each human outcome', async () => {
    const outcomes: ApprovalOutcome[] = ['allowed-once', 'rejected', 'cancelled', 'unavailable']
    for (const humanOutcome of outcomes) {
      const harness = setupHarness({
        startTime: 700_000,
        onReview: () => {
          throw new ReviewFailure('REVIEWER_FAILED', 'review failed', 'stream_error')
        },
      })
      let observedDuringNext: HistoryRecord | undefined
      const { invocation, stats } = createInvocation({
        next: async () => {
          observedDuringNext = harness.history!.saved.at(-1)
          return humanOutcome
        },
      })
      expect(await harness.gate.handle(invocation)).toBe(humanOutcome)
      expect(stats.nextCalls).toBe(1)
      expect(observedDuringNext).toMatchObject({
        status: 'delegated',
        outcome: null,
        decidedBy: null,
        delegationReason: 'review-failed',
        failureCode: 'REVIEWER_FAILED',
        times: { delegatedAt: 700_000 },
      })
      expect(harness.history!.saved).toHaveLength(2)
      expect(harness.history!.saved[0]?.status).toBe('delegated')
      expect(harness.history!.saved[1]).toMatchObject({
        status: 'settled',
        outcome: humanOutcome,
        decidedBy: 'human',
      })
      expect(harness.history!.saved[1]?.times.delegatedAt).toBe(700_000)
      expect(harness.history!.saved[1]?.times.finishedAt).toBe(700_000)
    }
  })

  it('maps a thrown next() to unavailable and still settles the record as human', async () => {
    const harness = setupHarness({
      onReview: () => {
        throw new ReviewFailure('REVIEWER_FAILED', 'review failed', 'stream_error')
      },
    })
    const { invocation, stats } = createInvocation({
      next: async () => {
        throw new Error('SECRET human failure')
      },
    })
    expect(await harness.gate.handle(invocation)).toBe('unavailable')
    expect(stats.nextCalls).toBe(1)
    expect(harness.history!.saved).toHaveLength(2)
    expect(harness.history!.saved[1]).toMatchObject({
      status: 'settled',
      outcome: 'unavailable',
      decidedBy: 'human',
    })
    expect(JSON.stringify(harness.history!.saved)).not.toContain('SECRET')
  })

  it('maps an unknown runtime human result to unavailable', async () => {
    const harness = setupHarness({
      onReview: () => {
        throw new ReviewFailure('REVIEWER_FAILED', 'review failed', 'stream_error')
      },
    })
    const { invocation } = createInvocation({
      next: async () => 'unexpected-outcome' as unknown as ApprovalOutcome,
    })
    expect(await harness.gate.handle(invocation)).toBe('unavailable')
    expect(harness.history!.saved[1]).toMatchObject({ outcome: 'unavailable', decidedBy: 'human' })
  })

  it('returns the human outcome unchanged when saving the delegated or settled record fails', async () => {
    const harness = setupHarness({
      onReview: () => {
        throw new ReviewFailure('REVIEWER_FAILED', 'review failed', 'stream_error')
      },
    })
    harness.history!.state.failSave = () => true
    const { invocation, stats } = createInvocation({ next: async () => 'allowed-once' })
    expect(await harness.gate.handle(invocation)).toBe('allowed-once')
    expect(stats.nextCalls).toBe(1)
    expect(harness.history!.saveCalls).toBe(2)
    expect(harness.history!.saved).toHaveLength(0)
  })

  it('checks cancellation before delegating to next', async () => {
    const controller = new AbortController()
    const harness = setupHarness({
      onReview: () => {
        throw new ReviewFailure('REVIEWER_FAILED', 'review failed', 'stream_error')
      },
    })
    harness.history!.state.onSave = (_record, call) => {
      if (call === 1) controller.abort()
    }
    const { invocation, stats } = createInvocation({
      signal: controller.signal,
      next: async () => 'allowed-once',
    })
    expect(await harness.gate.handle(invocation)).toBe('cancelled')
    expect(stats.nextCalls).toBe(0)
    expect(harness.history!.saved.map((record) => record.status)).toEqual(['delegated', 'settled'])
    const last = harness.history!.saved.at(-1)!
    expect(last).toMatchObject({
      outcome: 'cancelled',
      decidedBy: 'system',
    })
  })

  it('checks cancellation before delegating during precheck saves', async () => {
    const controller = new AbortController()
    const harness = setupHarness({ settings: makeSettings({ failurePolicy: 'deny' }) })
    harness.history!.state.onSave = (_record, call) => {
      if (call === 1) controller.abort()
    }
    const { invocation, stats } = createInvocation({
      signal: controller.signal,
      callId: null,
      next: async () => 'allowed-once',
    })
    expect(await harness.gate.handle(invocation)).toBe('cancelled')
    expect(stats.nextCalls).toBe(0)
    expect(harness.reviewed.calls).toHaveLength(0)
    expect(harness.history!.saved.at(-1)).toMatchObject({
      status: 'settled',
      outcome: 'cancelled',
      decidedBy: 'system',
    })
  })
})

describe('logging isolation', () => {
  const throwingLogger: LoggerPort = {
    debug() {
      throw new Error('logger debug failed')
    },
    info() {
      throw new Error('logger info failed')
    },
    warn() {
      throw new Error('logger warn failed')
    },
    error() {
      throw new Error('logger error failed')
    },
  }

  it('never lets logger exceptions change a failure-policy rejection or feedback', async () => {
    const harness = setupHarness({
      settings: makeSettings({ failurePolicy: 'deny' }),
      logger: throwingLogger,
      onReview: () => {
        throw new ReviewFailure('REVIEWER_FAILED', 'review failed', 'stream_error')
      },
    })
    const { invocation, stats } = createInvocation({ next: async () => 'allowed-once' })
    expect(await harness.gate.handle(invocation)).toBe('rejected')
    expect(stats.nextCalls).toBe(0)
    expect(harness.history!.saved[0]).toMatchObject({
      outcome: 'rejected',
      decidedBy: 'failure-policy',
    })
    expect(harness.gate.takeDenialReason('session-1', 'call-1')).toContain('REVIEWER_FAILED')
  })

  it('never lets logger exceptions change a human delegation error mapping', async () => {
    const harness = setupHarness({
      logger: throwingLogger,
      onReview: () => {
        throw new ReviewFailure('REVIEWER_FAILED', 'review failed', 'stream_error')
      },
    })
    const { invocation, stats } = createInvocation({
      next: async () => {
        throw new Error('human failed')
      },
    })
    expect(await harness.gate.handle(invocation)).toBe('unavailable')
    expect(stats.nextCalls).toBe(1)
    expect(harness.history!.saved[1]).toMatchObject({
      outcome: 'unavailable',
      decidedBy: 'human',
    })
  })

  it('never lets logger exceptions change reviewer denial decisions or the denial window', async () => {
    const harness = setupHarness({
      logger: throwingLogger,
      onReview: (_input, call) => ({ decision: 'deny', reason: `denied ${call}` }),
    })
    for (let index = 1; index <= 3; index += 1) {
      const callId = `call-${index}`
      const { invocation } = createInvocation({
        callId,
        loadEvidenceContext: async () => ({ cwd: '/workspace/demo', events: eventsForCall(callId) }),
      })
      expect(await harness.gate.handle(invocation)).toBe('rejected')
    }
    const fourth = createInvocation({
      callId: 'call-4',
      loadEvidenceContext: async () => ({ cwd: '/workspace/demo', events: eventsForCall('call-4') }),
    })
    expect(await harness.gate.handle(fourth.invocation)).toBe('rejected')
    expect(fourth.stats.nextCalls).toBe(1)
    expect(harness.history!.saved.some((record) => record.delegationReason === 'consecutive-denials')).toBe(true)
  })
})
