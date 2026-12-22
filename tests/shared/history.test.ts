import { describe, expect, it } from 'vitest'
import { buildEvidence } from '../../src/core/review/evidence'
import { assertHistoryTransition, toHistorySnapshot } from '../../src/core/history/ledger'
import {
  HISTORY_DECIDERS,
  HISTORY_OUTCOMES,
  HISTORY_SCHEMA_VERSION,
  HISTORY_STATUSES,
  boundHistoryRecords,
  createHistoryRecord,
  historyConfig,
  historyEvidence,
  historyModel,
  historyOutcomeOf,
  updateHistoryRecord,
  upsertHistoryRecords,
  type HistoryConfig,
  type HistoryCreateInput,
  type HistoryDecider,
  type HistoryEvidence,
  type HistoryEvidenceInput,
  type HistoryModel,
  type HistoryOutcome,
  type HistoryRecord,
  type HistoryRecordPatch,
  type HistorySnapshot,
  type HistoryStatus,
  type HistoryTimesPatch,
  type HistoryVerdict,
} from '../../src/shared/history'
import { validateSettings, type Settings } from '../../src/shared/settings'
import type { UsageSummary } from '../../src/shared/usage'

const FIELD_ORDER = [
  'schemaVersion',
  'id',
  'sessionId',
  'toolName',
  'callId',
  'approvalReason',
  'arguments',
  'createdAt',
  'updatedAt',
  'status',
  'outcome',
  'decidedBy',
  'verdict',
  'failureCode',
  'failureDetail',
  'delegationReason',
  'model',
  'config',
  'evidence',
  'usage',
  'times',
] as const satisfies readonly (keyof HistoryRecord)[]

const MODEL_FIELDS = ['provider', 'model', 'reasoningEffort'] as const
const CONFIG_FIELDS = [
  'recentUserMessages',
  'recentToolCalls',
  'maxUserMessageChars',
  'maxToolCallSummaryChars',
  'reviewerMaxRounds',
  'reviewerReasonLanguage',
  'reviewerTimeoutMs',
  'failurePolicy',
  'reviewerDenyPolicy',
] as const satisfies readonly (keyof HistoryConfig)[]
const EVIDENCE_FIELDS = ['userMessages', 'toolCalls', 'pendingArgsChars', 'truncated'] as const

function makeRecord(id: string, createdAt: number, sessionId = 'session-1'): HistoryRecord {
  return createHistoryRecord({
    id,
    sessionId,
    toolName: 'pwsh',
    callId: `call-${id}`,
    approvalReason: 'needs approval',
    arguments: `{"id":"${id}"}`,
    now: createdAt,
  })
}

function customSettings(overrides: Record<string, unknown> = {}): Settings {
  return validateSettings({
    recentUserMessages: 3,
    recentToolCalls: 4,
    maxUserMessageChars: 500,
    maxToolCallSummaryChars: 300,
    reviewerProvider: 'acme',
    reviewerModel: 'review-1',
    reviewerReasoningEffort: 'high',
    reviewerRouteMode: 'follow',
    reviewerReasonLanguage: 'zh',
    reviewerMaxRounds: 4,
    reviewerTimeoutMs: 30_000,
    historyLimit: 42,
    failurePolicy: 'deny',
    reviewerDenyPolicy: 'ask-human',
    ...overrides,
  })
}

describe('history contract constants and record creation', () => {
  it('pins the schema version and allowed status, outcome, and decider sets', () => {
    expect(HISTORY_SCHEMA_VERSION).toBe(1)
    expect(HISTORY_STATUSES).toEqual(['reviewing', 'delegated', 'settled'])
    expect(HISTORY_OUTCOMES).toEqual(['allowed-once', 'rejected', 'cancelled', 'unavailable'])
    expect(HISTORY_DECIDERS).toEqual(['reviewer', 'human', 'failure-policy', 'system'])
    expect(Object.isFrozen(HISTORY_STATUSES)).toBe(true)
    expect(Object.isFrozen(HISTORY_OUTCOMES)).toBe(true)
    expect(Object.isFrozen(HISTORY_DECIDERS)).toBe(true)
  })

  it('creates a reviewing record with the fixed field order and no fabricated conclusion', () => {
    const record = createHistoryRecord({
      id: 'rec-1',
      sessionId: 'session-1',
      toolName: 'pwsh',
      callId: 'call-1',
      approvalReason: 'needs approval',
      arguments: '{"command":"echo hi"}',
      now: 1000,
    })

    expect(record).toEqual({
      schemaVersion: 1,
      id: 'rec-1',
      sessionId: 'session-1',
      toolName: 'pwsh',
      callId: 'call-1',
      approvalReason: 'needs approval',
      arguments: '{"command":"echo hi"}',
      createdAt: 1000,
      updatedAt: 1000,
      status: 'reviewing',
      outcome: null,
      decidedBy: null,
      verdict: null,
      failureCode: null,
      failureDetail: null,
      delegationReason: null,
      model: null,
      config: null,
      evidence: null,
      usage: null,
      times: { requestedAt: 1000 },
    })
    expect(Object.keys(record)).toEqual(FIELD_ORDER)
  })

  it('defaults optional begin fields and stays deterministic without hidden clock or id sources', () => {
    const input: HistoryCreateInput = {
      id: 'rec-2',
      sessionId: 'session-1',
      toolName: 'read',
      now: 2000,
    }
    const first = createHistoryRecord(input)
    const second = createHistoryRecord(input)

    expect(first).toEqual(second)
    expect(first).not.toBe(second)
    expect(first.callId).toBeNull()
    expect(first.approvalReason).toBe('')
    expect(first.arguments).toBeNull()
    expect(first.createdAt).toBe(2000)
    expect(first.times).toEqual({ requestedAt: 2000 })

    const nonString = createHistoryRecord({
      ...input,
      callId: null,
      approvalReason: 123 as unknown as string,
      arguments: { command: 'echo hi' },
    })
    expect(nonString.callId).toBeNull()
    expect(nonString.approvalReason).toBe('')
    expect(nonString.arguments).toBeNull()
  })

  it('requires a non-empty injected id and a finite injected timestamp', () => {
    const base: HistoryCreateInput = {
      id: 'rec-3',
      sessionId: 'session-1',
      toolName: 'read',
      now: 3000,
    }
    expect(() => createHistoryRecord({ ...base, id: '' })).toThrow(TypeError)
    expect(() => createHistoryRecord({ ...base, id: null } as unknown as HistoryCreateInput)).toThrow(
      TypeError,
    )
    for (const now of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '3000']) {
      expect(() =>
        createHistoryRecord({ ...base, now } as unknown as HistoryCreateInput),
      ).toThrow(TypeError)
    }
  })

  it('ignores unknown input fields so prompts and raw replies cannot enter a created record', () => {
    const record = createHistoryRecord({
      id: 'rec-4',
      sessionId: 'session-1',
      toolName: 'pwsh',
      now: 4000,
      prompt: 'SECRET SYSTEM PROMPT',
      rawReply: 'SECRET RAW MODEL REPLY',
      reasoning: 'SECRET REASONING',
      exception: 'SECRET EXCEPTION',
    } as unknown as HistoryCreateInput)

    expect(Object.keys(record)).toEqual(FIELD_ORDER)
    expect(JSON.stringify(record)).not.toContain('SECRET')
  })
})

describe('immutable history record updates', () => {
  it('patches a record immutably and merges the nested timeline', () => {
    const initial = makeRecord('rec-update', 1000)
    const initialSnapshot = structuredClone(initial)

    const delegated = updateHistoryRecord(initial, {
      status: 'delegated',
      outcome: null,
      decidedBy: null,
      delegationReason: 'review-failed',
      failureCode: 'REVIEWER_TIMEOUT',
      failureDetail: 'reviewer_timeout',
      times: { delegatedAt: 1100 },
      updatedAt: 1100,
    })

    expect(initial).toEqual(initialSnapshot)
    expect(delegated).not.toBe(initial)
    expect(delegated.status).toBe('delegated')
    expect(delegated.outcome).toBeNull()
    expect(delegated.decidedBy).toBeNull()
    expect(delegated.delegationReason).toBe('review-failed')
    expect(delegated.failureCode).toBe('REVIEWER_TIMEOUT')
    expect(delegated.failureDetail).toBe('reviewer_timeout')
    expect(delegated.updatedAt).toBe(1100)
    expect(delegated.times).toEqual({ requestedAt: 1000, delegatedAt: 1100 })
    expect(Object.keys(delegated.times)).toEqual(['requestedAt', 'delegatedAt'])
    expect(Object.keys(delegated)).toEqual(FIELD_ORDER)

    const settled = updateHistoryRecord(delegated, {
      status: 'settled',
      outcome: 'rejected',
      decidedBy: 'human',
      verdict: { decision: 'deny', reason: 'writes outside the workspace' },
      times: { finishedAt: 1500 },
      updatedAt: 1500,
    })
    expect(delegated.status).toBe('delegated')
    expect(delegated.outcome).toBeNull()
    expect(delegated.times).toEqual({ requestedAt: 1000, delegatedAt: 1100 })
    expect(settled.status).toBe('settled')
    expect(settled.outcome).toBe('rejected')
    expect(settled.decidedBy).toBe('human')
    expect(settled.verdict).toEqual({ decision: 'deny', reason: 'writes outside the workspace' })
    expect(settled.times).toEqual({ requestedAt: 1000, delegatedAt: 1100, finishedAt: 1500 })
    expect(Object.keys(settled)).toEqual(FIELD_ORDER)
  })

  it('treats undefined patch values as absent, clears nullable fields with null, and drops unknown fields', () => {
    const record = updateHistoryRecord(makeRecord('rec-patch', 1000), {
      status: 'settled',
      outcome: 'rejected',
      decidedBy: 'reviewer',
      verdict: { decision: 'deny', reason: 'unsafe' },
      failureCode: 'INVALID_VERDICT',
      failureDetail: 'structured_output_invalid_json',
      delegationReason: 'invalid-verdict',
      times: { verdictAt: 1010, finishedAt: 1020 },
      updatedAt: 1020,
    })

    const carried = updateHistoryRecord(record, {
      status: undefined,
      outcome: undefined,
      decidedBy: undefined,
      verdict: undefined,
      failureCode: undefined,
      failureDetail: undefined,
      delegationReason: undefined,
      updatedAt: undefined,
      times: { verdictAt: undefined, finishedAt: undefined },
    })
    expect(carried).toEqual(record)
    expect(carried).not.toBe(record)

    const cleared = updateHistoryRecord(record, {
      verdict: null,
      failureCode: null,
      failureDetail: null,
      delegationReason: null,
    })
    expect(cleared.verdict).toBeNull()
    expect(cleared.failureCode).toBeNull()
    expect(cleared.failureDetail).toBeNull()
    expect(cleared.delegationReason).toBeNull()
    expect(cleared.times).toEqual({ requestedAt: 1000, verdictAt: 1010, finishedAt: 1020 })
  })

  it('normalizes unknown outcomes in a patch and never stores non-contract nested fields', () => {
    const record = makeRecord('rec-sanitize', 1000)

    const dirty = updateHistoryRecord(record, {
      status: 'settled',
      outcome: 'something-else' as unknown as HistoryOutcome,
      decidedBy: 'reviewer',
      verdict: {
        decision: 'deny',
        reason: 'unsafe',
        rawReply: 'SECRET MODEL BLOCK',
      } as unknown as HistoryVerdict,
      times: { finishedAt: 1300, rawException: 'SECRET EXCEPTION' } as unknown as HistoryTimesPatch,
      prompt: 'SECRET PROMPT',
      rawReply: 'SECRET REPLY',
      exception: 'SECRET EXCEPTION',
    } as unknown as HistoryRecordPatch)

    expect(dirty.outcome).toBe('unavailable')
    expect(dirty.verdict).toEqual({ decision: 'deny', reason: 'unsafe' })
    expect(dirty.times).toEqual({ requestedAt: 1000, finishedAt: 1300 })
    expect(Object.keys(dirty)).toEqual(FIELD_ORDER)
    expect(JSON.stringify(dirty)).not.toContain('SECRET')

    const invalidDecider = updateHistoryRecord(record, {
      decidedBy: 'robot' as unknown as HistoryDecider,
    })
    expect(invalidDecider.decidedBy).toBeNull()
  })

  it('clones nested snapshots passed in a patch so later caller mutation cannot alter history', () => {
    const settings = customSettings()
    const verdict: HistoryVerdict = { decision: 'deny', reason: 'outside scope' }
    const model: HistoryModel = historyModel(settings)
    const config: HistoryConfig = historyConfig(settings)
    const evidence: HistoryEvidence = { userMessages: 2, toolCalls: 3, pendingArgsChars: 12, truncated: false }
    const usage: UsageSummary = {
      requests: 2,
      reported: 3,
      missing: 0,
      inputTokens: 100,
      outputTokens: 20,
      totalTokens: 120,
      rounds: [
        { request: 1, inputTokens: 40, outputTokens: 10 },
        { request: 2, inputTokens: 60, outputTokens: 10 },
      ],
    }

    const retained = updateHistoryRecord(makeRecord('rec-clone', 1000), {
      verdict,
      model,
      config,
      evidence,
      usage,
    })

    verdict.reason = 'mutated'
    model.model = 'mutated'
    model.provider = 'mutated'
    config.failurePolicy = 'ask-human'
    config.reviewerDenyPolicy = 'deny'
    config.recentUserMessages = 99
    evidence.truncated = true
    evidence.userMessages = 99
    usage.inputTokens = 999
    usage.rounds[0]!.inputTokens = 999

    expect(retained.verdict).toEqual({ decision: 'deny', reason: 'outside scope' })
    expect(retained.model).toEqual({ provider: 'acme', model: 'review-1', reasoningEffort: 'high' })
    expect(retained.config).toEqual(historyConfig(settings))
    expect(retained.evidence).toEqual({
      userMessages: 2,
      toolCalls: 3,
      pendingArgsChars: 12,
      truncated: false,
    })
    expect(retained.usage).toEqual({
      requests: 2,
      reported: 3,
      missing: 0,
      inputTokens: 100,
      outputTokens: 20,
      totalTokens: 120,
      rounds: [
        { request: 1, inputTokens: 40, outputTokens: 10 },
        { request: 2, inputTokens: 60, outputTokens: 10 },
      ],
    })
  })
})

describe('history snapshots for model, configuration, evidence, and outcomes', () => {
  it('captures the effective review model route', () => {
    const settings = customSettings()
    expect(historyModel(settings)).toEqual({
      provider: 'acme',
      model: 'review-1',
      reasoningEffort: 'high',
    })
    expect(Object.keys(historyModel(settings))).toEqual(MODEL_FIELDS)
    expect(historyModel(validateSettings({}))).toEqual({
      provider: '',
      model: '',
      reasoningEffort: '',
    })
    expect(historyModel({})).toEqual({ provider: '', model: '', reasoningEffort: '' })
  })

  it('captures non-model review settings while excluding historyLimit', () => {
    const settings = customSettings()
    const config = historyConfig(settings)

    expect(config).toEqual({
      recentUserMessages: 3,
      recentToolCalls: 4,
      maxUserMessageChars: 500,
      maxToolCallSummaryChars: 300,
      reviewerMaxRounds: 4,
      reviewerReasonLanguage: 'zh',
      reviewerTimeoutMs: 30_000,
      failurePolicy: 'deny',
      reviewerDenyPolicy: 'ask-human',
    })
    expect(Object.keys(config)).toEqual(CONFIG_FIELDS)
    expect('historyLimit' in config).toBe(false)
    expect('reviewerProvider' in config).toBe(false)
    expect('reviewerModel' in config).toBe(false)
    expect('reviewerReasoningEffort' in config).toBe(false)
    expect('reviewerRouteMode' in config).toBe(false)

    const lowerLimit = customSettings({ historyLimit: 7 })
    expect(historyConfig(lowerLimit)).toEqual(config)
    expect(historyConfig(settings)).not.toBe(config)
  })

  it('keeps legacy config snapshots without reviewerDenyPolicy and rejects invalid values', () => {
    const settings = customSettings()
    const modern = historyConfig(settings)
    const legacy = Object.fromEntries(
      Object.entries(modern).filter(([key]) => key !== 'reviewerDenyPolicy'),
    )
    const record = updateHistoryRecord(makeRecord('legacy-config', 1000), {
      config: legacy as unknown as HistoryConfig,
    })
    expect(record.config).toEqual(legacy)
    expect(Object.keys(record.config ?? {})).toEqual(
      CONFIG_FIELDS.filter((field) => field !== 'reviewerDenyPolicy'),
    )

    const invalid = updateHistoryRecord(makeRecord('bad-policy', 1000), {
      config: { ...modern, reviewerDenyPolicy: 'allow' } as unknown as HistoryConfig,
    })
    expect(invalid.config).toBeNull()
  })

  it('summarizes evidence counts, pending argument length, and truncation without copying evidence text', () => {
    const events = [
      {
        type: 'user/message',
        seq: 1,
        data: {
          source: { kind: 'user' },
          content: [{ type: 'text', text: 'please run the build in the workspace directory' }],
        },
      },
      {
        type: 'tool/call',
        seq: 2,
        data: {
          callId: 'old-call',
          name: 'read',
          arguments: '{"path":"/workspace/very/long/path/file.ts"}',
        },
      },
      {
        type: 'user/message',
        seq: 3,
        data: { source: { kind: 'assistant' }, content: 'not real user input' },
      },
      {
        type: 'tool/call',
        seq: 4,
        data: { callId: 'call-1', name: 'pwsh', arguments: '{"command":"echo hi"}' },
      },
    ]
    const pendingArgs = '{"command":"echo hi"}'
    const cutEvidence = buildEvidence(events, {
      toolName: 'pwsh',
      callId: 'call-1',
      cwd: '/workspace',
      approvalReason: 'needs approval',
      limits: {
        recentUserMessages: 2,
        recentToolCalls: 2,
        maxUserMessageChars: 12,
        maxToolCallSummaryChars: 10,
      },
    })
    const cut = historyEvidence(cutEvidence)

    expect(cut).toEqual({
      userMessages: 1,
      toolCalls: 1,
      pendingArgsChars: pendingArgs.length,
      truncated: true,
    })
    expect(Object.keys(cut)).toEqual(EVIDENCE_FIELDS)
    const serialized = JSON.stringify(cut)
    expect(serialized).not.toContain('please run')
    expect(serialized).not.toContain('echo hi')
    expect(serialized).not.toContain('/workspace')

    const fullEvidence = buildEvidence(events, {
      toolName: 'pwsh',
      callId: 'call-1',
      cwd: '/workspace',
      approvalReason: 'needs approval',
      limits: {
        recentUserMessages: 2,
        recentToolCalls: 2,
        maxUserMessageChars: 2000,
        maxToolCallSummaryChars: 600,
      },
    })
    expect(historyEvidence(fullEvidence)).toEqual({
      userMessages: 1,
      toolCalls: 1,
      pendingArgsChars: pendingArgs.length,
      truncated: false,
    })
  })

  it('tolerates missing or malformed evidence and reports zero counts', () => {
    const empty = { userMessages: 0, toolCalls: 0, pendingArgsChars: 0, truncated: false }
    expect(historyEvidence(null)).toEqual(empty)
    expect(historyEvidence(undefined)).toEqual(empty)
    expect(historyEvidence({})).toEqual(empty)
    expect(
      historyEvidence({
        recentUserMessages: 'bad',
        recentToolCalls: {},
        pending: { originalChars: -5 },
      } as unknown as HistoryEvidenceInput),
    ).toEqual(empty)
    expect(
      historyEvidence({
        recentUserMessages: [{ truncated: true }, { truncated: false }] as never,
        recentToolCalls: [{}],
        pending: { originalChars: 7 },
      }),
    ).toEqual({ userMessages: 2, toolCalls: 1, pendingArgsChars: 7, truncated: true })
  })

  it('accepts only the four known outcomes and falls back to unavailable', () => {
    for (const outcome of HISTORY_OUTCOMES) {
      expect(historyOutcomeOf(outcome)).toBe(outcome)
    }
    const rejected = [
      undefined,
      null,
      '',
      'ALLOWED-ONCE',
      'allowed',
      'reviewing',
      'unavailable ',
      0,
      1,
      true,
      false,
      {},
      [],
      () => 'allowed-once',
    ]
    for (const value of rejected) {
      expect(historyOutcomeOf(value)).toBe('unavailable')
    }
  })
})

describe('history retention and upsert policy', () => {
  it('bounds newest-first by createdAt and id without mutating the input order', () => {
    const old = makeRecord('rec-old', 100)
    const tieA = makeRecord('tie-a', 200)
    const tieB = makeRecord('tie-b', 200)
    const tieC = makeRecord('tie-c', 200)
    const newest = makeRecord('rec-newest', 300)
    const input = [old, tieA, tieB, newest, tieC]

    const bounded = boundHistoryRecords(input, 10)
    expect(bounded.map((record) => record.id)).toEqual([
      'rec-newest',
      'tie-c',
      'tie-b',
      'tie-a',
      'rec-old',
    ])
    expect(bounded).not.toBe(input)
    expect(input.map((record) => record.id)).toEqual([
      'rec-old',
      'tie-a',
      'tie-b',
      'rec-newest',
      'tie-c',
    ])
    expect(input.every((record) => record.status === 'reviewing')).toBe(true)
    expect(boundHistoryRecords(input, 2).map((record) => record.id)).toEqual(['rec-newest', 'tie-c'])
    expect(boundHistoryRecords(input, 1).map((record) => record.id)).toEqual(['rec-newest'])
  })

  it('filters malformed or incomplete records and returns an empty list for non-arrays', () => {
    const good = makeRecord('good', 100)
    const partial = { id: 'partial', sessionId: 'session-1', createdAt: 50, status: 'reviewing' }
    const malformed: unknown[] = [
      null,
      undefined,
      'record',
      7,
      [],
      {},
      { ...good, id: '' },
      { ...good, id: 7 },
      { ...good, sessionId: null },
      { ...good, createdAt: Number.NaN },
      { ...good, createdAt: Number.POSITIVE_INFINITY },
      { ...good, createdAt: '100' },
      { ...good, status: 'done' },
      { ...good, status: 7 },
      { id: '', createdAt: 1 },
      good,
      partial,
    ]

    expect(boundHistoryRecords(malformed, 10).map((record) => record.id)).toEqual(['good', 'partial'])
    expect(boundHistoryRecords(null, 10)).toEqual([])
    expect(boundHistoryRecords(undefined, 10)).toEqual([])
    expect(boundHistoryRecords({}, 10)).toEqual([])
    expect(boundHistoryRecords('records', 10)).toEqual([])
  })

  it('falls back to a retention limit of one for every invalid limit', () => {
    const oldest = makeRecord('rec-oldest', 100)
    const middle = makeRecord('rec-middle', 200)
    const newest = makeRecord('rec-newest', 300)
    const records = [oldest, middle, newest]
    const invalidLimits: unknown[] = [
      0,
      -0,
      -1,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      '2',
      null,
      undefined,
      true,
      {},
      [],
      Number.MAX_SAFE_INTEGER + 1,
      10n,
    ]

    for (const limit of invalidLimits) {
      expect(boundHistoryRecords(records, limit).map((record) => record.id)).toEqual(['rec-newest'])
    }
    expect(boundHistoryRecords(records, 2).map((record) => record.id)).toEqual([
      'rec-newest',
      'rec-middle',
    ])
    expect(boundHistoryRecords(records, 9).map((record) => record.id)).toEqual([
      'rec-newest',
      'rec-middle',
      'rec-oldest',
    ])
  })

  it('upserts by id, replacing the prior record, sorting, trimming, and leaving inputs untouched', () => {
    const a = makeRecord('rec-a', 100)
    const b = makeRecord('rec-b', 300)
    const c = makeRecord('rec-c', 200)
    const input = [b, a, c]

    const updatedA = updateHistoryRecord(a, {
      status: 'settled',
      outcome: 'rejected',
      decidedBy: 'reviewer',
      updatedAt: 120,
      times: { finishedAt: 120 },
    })
    const replaced = upsertHistoryRecords(input, updatedA, 10)
    expect(replaced.map((record) => record.id)).toEqual(['rec-b', 'rec-c', 'rec-a'])
    expect(replaced[2]).toBe(updatedA)
    expect(replaced[2]?.outcome).toBe('rejected')
    expect(input.map((record) => record.id)).toEqual(['rec-b', 'rec-a', 'rec-c'])
    expect(input[1]?.outcome).toBeNull()

    const newerC = makeRecord('rec-c', 400)
    const trimmed = upsertHistoryRecords(input, newerC, 2)
    expect(trimmed.map((record) => record.id)).toEqual(['rec-c', 'rec-b'])
    expect(trimmed[0]).toBe(newerC)
    expect(trimmed).toHaveLength(2)

    const fromNonArray = upsertHistoryRecords(null, newerC, 3)
    expect(fromNonArray).toEqual([newerC])
    expect(upsertHistoryRecords([Number.NaN as unknown as HistoryRecord], newerC, 1)).toEqual([
      newerC,
    ])
  })
})

describe('history ledger helpers', () => {
  it('projects the current session into a bounded immutable snapshot', () => {
    const s1New = makeRecord('s1-new', 500, 'session-1')
    const s1Mid = makeRecord('s1-mid', 400, 'session-1')
    const s1Old = makeRecord('s1-old', 300, 'session-1')
    const s2 = makeRecord('s2-newer', 900, 'session-2')
    const input = [s1Old, s2, s1New, s1Mid]

    const snapshot: HistorySnapshot = toHistorySnapshot('session-1', input, 2, true)
    expect(snapshot).toEqual({
      available: true,
      limit: 2,
      records: [s1New, s1Mid],
    })
    expect(Object.keys(snapshot)).toEqual(['available', 'limit', 'records'])
    expect(input.map((record) => record.id)).toEqual([
      's1-old',
      's2-newer',
      's1-new',
      's1-mid',
    ])

    expect(toHistorySnapshot('session-1', input, 0, true)).toEqual({
      available: true,
      limit: 1,
      records: [s1New],
    })
    for (const limit of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '2', null]) {
      const invalid = toHistorySnapshot('session-1', input, limit, true)
      expect(invalid.limit).toBe(1)
      expect(invalid.records.map((record) => record.id)).toEqual(['s1-new'])
    }
  })

  it('returns an empty unavailable snapshot and tolerates missing session records', () => {
    const records = [makeRecord('s1', 100, 'session-1')]
    expect(toHistorySnapshot('session-1', records, 5, false)).toEqual({
      available: false,
      limit: 5,
      records: [],
    })
    expect(toHistorySnapshot('missing', records, 5, true)).toEqual({
      available: true,
      limit: 5,
      records: [],
    })
    expect(toHistorySnapshot('session-1', null, 5, true)).toEqual({
      available: true,
      limit: 5,
      records: [],
    })
    expect(toHistorySnapshot('session-1', [null, 'bad', { sessionId: 'session-1' }], 5, true)).toEqual({
      available: true,
      limit: 5,
      records: [],
    })
  })

  it('allows only the forward history status transitions and rejects reopening or same-state transitions', () => {
    const allowed: readonly (readonly [HistoryStatus, HistoryStatus])[] = [
      ['reviewing', 'delegated'],
      ['reviewing', 'settled'],
      ['delegated', 'settled'],
    ]
    for (const [from, to] of allowed) {
      expect(assertHistoryTransition(from, to)).toBeUndefined()
    }

    const rejected: readonly (readonly [HistoryStatus, HistoryStatus])[] = [
      ['reviewing', 'reviewing'],
      ['delegated', 'delegated'],
      ['settled', 'settled'],
      ['delegated', 'reviewing'],
      ['settled', 'reviewing'],
      ['settled', 'delegated'],
    ]
    for (const [from, to] of rejected) {
      expect(() => assertHistoryTransition(from, to)).toThrow(/transition/)
    }

    expect(() => assertHistoryTransition('unknown' as HistoryStatus, 'settled')).toThrow(TypeError)
    expect(() => assertHistoryTransition('reviewing', 'unknown' as HistoryStatus)).toThrow(TypeError)
  })
})

describe('history review diagnostics', () => {
  const diagnostics = {
    schemaVersion: 1,
    attempts: [
      {
        request: 1,
        phase: 'initial',
        finish: 'stop',
        blocks: { text: 1, reasoning: 1, toolCalls: 0 },
        textChars: 78,
        reasoningChars: 24,
        textShape: 'json-fenced',
        toolCalls: [
          {
            name: 'structured_output',
            argsChars: 42,
            argsFingerprint: '0123456789abcdef',
            rawArguments: 'SECRET-RAW-TOOL-ARGUMENTS',
          },
        ],
        toolCallsOmitted: 2,
        normalizations: ['strip-json-fence', 'unknown-step'],
        verdictSource: 'plain-text',
        outcome: 'accepted',
        failureDetail: null,
        rawModelText: 'SECRET-RAW-MODEL-REPLY',
        rawReasoning: 'SECRET-RAW-REASONING',
      },
    ],
  }

  it('copies only bounded contract fields and keeps diagnostics immutable', () => {
    const record = updateHistoryRecord(makeRecord('diag', 1000), {
      diagnostics,
    } as unknown as HistoryRecordPatch)

    expect(record.diagnostics).toEqual({
      schemaVersion: 1,
      attempts: [
        {
          request: 1,
          phase: 'initial',
          finish: 'stop',
          blocks: { text: 1, reasoning: 1, toolCalls: 0 },
          textChars: 78,
          reasoningChars: 24,
          textShape: 'json-fenced',
          toolCalls: [
            {
              name: 'structured_output',
              argsChars: 42,
              argsFingerprint: '0123456789abcdef',
            },
          ],
          toolCallsOmitted: 2,
          normalizations: ['strip-json-fence'],
          verdictSource: 'plain-text',
          outcome: 'accepted',
          failureDetail: null,
        },
      ],
    })
    expect(JSON.stringify(record.diagnostics)).not.toContain('SECRET')
    expect(record.diagnostics).not.toBe(diagnostics)
    expect(record.diagnostics?.attempts).not.toBe(diagnostics.attempts)
    expect(record.diagnostics?.attempts[0]?.toolCalls).not.toBe(
      diagnostics.attempts[0]?.toolCalls,
    )
  })

  it('preserves diagnostics across later patches, clears on null, and omits malformed data', () => {
    const record = updateHistoryRecord(makeRecord('diag-retain', 1000), {
      diagnostics,
    } as unknown as HistoryRecordPatch)
    const later = updateHistoryRecord(record, {
      status: 'settled',
      outcome: 'allowed-once',
      decidedBy: 'reviewer',
    })
    expect(later.diagnostics).toEqual(record.diagnostics)
    expect(later.diagnostics).not.toBe(record.diagnostics)

    const cleared = updateHistoryRecord(record, { diagnostics: null })
    expect(cleared.diagnostics).toBeNull()

    const malformed = updateHistoryRecord(makeRecord('diag-bad', 1000), {
      diagnostics: { schemaVersion: 99, attempts: [{ raw: 'SECRET' }] },
    } as unknown as HistoryRecordPatch)
    expect(malformed.diagnostics).toBeUndefined()
    expect(JSON.stringify(malformed)).not.toContain('SECRET')
  })
})
