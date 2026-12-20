import { describe, expect, it } from 'vitest'
import {
  USAGE_FIELDS,
  createUsageTracker,
  normalizeUsage,
  type UsageCounters,
  type UsageRound,
  type UsageSummary,
} from '../../src/shared/usage'

const FIELD_ORDER = [
  'inputTokens',
  'outputTokens',
  'totalTokens',
  'cacheReadTokens',
  'cacheWriteTokens',
  'reasoningTokens',
] as const

const FULL_USAGE: UsageCounters = {
  inputTokens: 100,
  outputTokens: 20,
  totalTokens: 120,
  cacheReadTokens: 30,
  cacheWriteTokens: 0,
  reasoningTokens: 8,
}

const EMPTY_SUMMARY_KEYS = ['requests', 'reported', 'missing', 'rounds']

describe('normalizeUsage', () => {
  it('keeps the canonical usage field order', () => {
    expect(USAGE_FIELDS).toEqual(FIELD_ORDER)
    expect(Object.isFrozen(USAGE_FIELDS)).toBe(true)
  })

  it('returns null when nothing usable was reported', () => {
    const invalidInputs: unknown[] = [
      undefined,
      null,
      0,
      12,
      'usage',
      true,
      10n,
      [],
      {},
      () => ({ inputTokens: 1 }),
      {
        inputTokens: -1,
        outputTokens: 1.5,
        totalTokens: '120',
        cacheReadTokens: NaN,
        cacheWriteTokens: Infinity,
        reasoningTokens: null,
      },
      {
        inputTokens: -1,
        outputTokens: 1.5,
        totalTokens: '120',
        cacheReadTokens: NaN,
        cacheWriteTokens: -Infinity,
        reasoningTokens: Number.MAX_SAFE_INTEGER + 1,
      },
    ]
    for (const value of invalidInputs) expect(normalizeUsage(value)).toBeNull()
  })

  it('retains every non-negative safe integer and drops everything else', () => {
    const normalized = normalizeUsage({
      reasoningTokens: 8,
      cacheWriteTokens: 0,
      cacheReadTokens: 30,
      totalTokens: 120,
      outputTokens: 20,
      inputTokens: 100,
      privateExtra: 999,
      negative: -3,
      missing: undefined,
    })
    expect(normalized).toEqual(FULL_USAGE)
    expect(Object.keys(normalized ?? {})).toEqual(FIELD_ORDER)

    expect(normalizeUsage({ inputTokens: 5 })).toEqual({ inputTokens: 5 })
    expect(Object.keys(normalizeUsage({ inputTokens: 5 }) ?? {})).toEqual(['inputTokens'])
    expect(
      normalizeUsage({
        inputTokens: -1,
        outputTokens: 5,
        totalTokens: 5.5,
        cacheReadTokens: Number.MAX_SAFE_INTEGER + 1,
        cacheWriteTokens: '0',
        reasoningTokens: Infinity,
      }),
    ).toEqual({ outputTokens: 5 })
    expect(normalizeUsage({ inputTokens: Number.MAX_SAFE_INTEGER })).toEqual({
      inputTokens: Number.MAX_SAFE_INTEGER,
    })
  })

  it('never derives a missing counter from other counters', () => {
    const normalized = normalizeUsage({ inputTokens: 100, outputTokens: 20 })
    expect(normalized).toEqual({ inputTokens: 100, outputTokens: 20 })
    expect(normalized !== null && 'totalTokens' in normalized).toBe(false)
    expect(normalized !== null && 'cacheReadTokens' in normalized).toBe(false)
    expect(normalizeUsage({ outputTokens: 0 })).toEqual({ outputTokens: 0 })
  })
})

describe('createUsageTracker', () => {
  it('returns null before any request starts', () => {
    const tracker = createUsageTracker()
    expect(tracker.snapshot()).toBeNull()
    tracker.finish(undefined)
    expect(tracker.snapshot()).toBeNull()
    expect(createUsageTracker({}).snapshot()).toBeNull()
    expect(createUsageTracker({ onChange: () => undefined }).snapshot()).toBeNull()
  })

  it('counts started requests and reports only rounds with usable usage', () => {
    const changes: (UsageSummary | null)[] = []
    const tracker = createUsageTracker({ onChange: (usage) => changes.push(usage) })
    expect(changes).toEqual([])

    tracker.begin()
    expect(tracker.snapshot()).toEqual({ requests: 1, reported: 0, missing: 1, rounds: [] })
    expect(changes).toEqual([])

    tracker.finish({
      inputTokens: 100,
      outputTokens: 20,
      totalTokens: 120,
      cacheReadTokens: 30,
      unknownProviderField: 1,
    })
    const firstRound: UsageRound = {
      request: 1,
      inputTokens: 100,
      outputTokens: 20,
      totalTokens: 120,
      cacheReadTokens: 30,
    }
    expect(tracker.snapshot()).toEqual({
      requests: 1,
      reported: 1,
      missing: 0,
      rounds: [firstRound],
      inputTokens: 100,
      outputTokens: 20,
      totalTokens: 120,
      cacheReadTokens: 30,
    })
    expect(changes.at(-1)).toEqual(tracker.snapshot())

    tracker.begin()
    tracker.finish(undefined)
    expect(tracker.snapshot()).toEqual({
      requests: 2,
      reported: 1,
      missing: 1,
      rounds: [firstRound],
      inputTokens: 100,
      outputTokens: 20,
      totalTokens: 120,
      cacheReadTokens: 30,
    })
    expect(changes.at(-1)).toEqual(tracker.snapshot())

    tracker.begin()
    tracker.finish({ inputTokens: 50, outputTokens: 7, cacheReadTokens: 10, reasoningTokens: 3 })
    const finalSummary: UsageSummary = {
      requests: 3,
      reported: 2,
      missing: 1,
      rounds: [
        firstRound,
        { request: 3, inputTokens: 50, outputTokens: 7, cacheReadTokens: 10, reasoningTokens: 3 },
      ],
      inputTokens: 150,
      outputTokens: 27,
      cacheReadTokens: 40,
      reasoningTokens: 3,
    }
    expect(tracker.snapshot()).toEqual(finalSummary)
    expect(changes.at(-1)).toEqual(finalSummary)
    expect(changes).toHaveLength(3)

    const final = tracker.snapshot()
    expect(final !== null && 'totalTokens' in final).toBe(false)
    expect(final !== null && 'cacheWriteTokens' in final).toBe(false)
    expect(final?.rounds.map((round) => round.request)).toEqual([1, 3])
    expect(final?.rounds.map((round) => Object.keys(round))).toEqual([
      ['request', 'inputTokens', 'outputTokens', 'totalTokens', 'cacheReadTokens'],
      ['request', 'inputTokens', 'outputTokens', 'cacheReadTokens', 'reasoningTokens'],
    ])
  })

  it('reports totalTokens only when every reported round supplied it', () => {
    const tracker = createUsageTracker()
    tracker.begin()
    tracker.finish({ totalTokens: 5, inputTokens: 1 })
    tracker.begin()
    tracker.finish({ inputTokens: 2, totalTokens: 7 })
    expect(tracker.snapshot()).toEqual({
      requests: 2,
      reported: 2,
      missing: 0,
      rounds: [
        { request: 1, inputTokens: 1, totalTokens: 5 },
        { request: 2, inputTokens: 2, totalTokens: 7 },
      ],
      inputTokens: 3,
      totalTokens: 12,
    })

    tracker.begin()
    tracker.finish({ inputTokens: 4 })
    const partial = tracker.snapshot()
    expect(partial).not.toBeNull()
    expect(partial?.inputTokens).toBe(7)
    expect(partial?.totalTokens).toBeUndefined()
    expect(partial !== null && 'totalTokens' in partial).toBe(false)
  })

  it('does not publish any token counter when no round reported usage', () => {
    const tracker = createUsageTracker()
    tracker.begin()
    tracker.finish(undefined)
    tracker.begin()
    tracker.finish({ inputTokens: -1, outputTokens: 1.5, totalTokens: '9' })
    const summary = tracker.snapshot()
    expect(summary).toEqual({ requests: 2, reported: 0, missing: 2, rounds: [] })
    expect(Object.keys(summary ?? {})).toEqual(EMPTY_SUMMARY_KEYS)
    expect(summary !== null && 'totalTokens' in summary).toBe(false)
  })

  it('keeps bookkeeping when onChange throws', () => {
    let calls = 0
    const tracker = createUsageTracker({
      onChange: () => {
        calls += 1
        if (calls === 1) throw new Error('observer failed')
      },
    })
    tracker.begin()
    expect(() => tracker.finish({ inputTokens: 1, outputTokens: 2 })).not.toThrow()
    expect(tracker.snapshot()).toEqual({
      requests: 1,
      reported: 1,
      missing: 0,
      rounds: [{ request: 1, inputTokens: 1, outputTokens: 2 }],
      inputTokens: 1,
      outputTokens: 2,
    })

    tracker.begin()
    expect(() => tracker.finish({ inputTokens: 3, outputTokens: 4 })).not.toThrow()
    expect(calls).toBe(2)
    expect(tracker.snapshot()).toEqual({
      requests: 2,
      reported: 2,
      missing: 0,
      rounds: [
        { request: 1, inputTokens: 1, outputTokens: 2 },
        { request: 2, inputTokens: 3, outputTokens: 4 },
      ],
      inputTokens: 4,
      outputTokens: 6,
    })
  })

  it('does not let an observer mutate tracked usage', () => {
    const tracker = createUsageTracker({
      onChange: (usage) => {
        if (usage === null) return
        usage.inputTokens = 999
        usage.rounds.push({ request: 99, inputTokens: 999 })
        const first = usage.rounds[0]
        if (first !== undefined) first.inputTokens = 999
      },
    })
    tracker.begin()
    tracker.finish({ inputTokens: 5, outputTokens: 2 })
    const summary = tracker.snapshot()
    expect(summary?.inputTokens).toBe(5)
    expect(summary?.rounds).toEqual([{ request: 1, inputTokens: 5, outputTokens: 2 }])
  })

  it('copies reported counters and snapshots so callers cannot corrupt later reads', () => {
    const raw = { inputTokens: 5, outputTokens: 2 }
    const tracker = createUsageTracker()
    tracker.begin()
    tracker.finish(raw)
    raw.inputTokens = 999

    const first = tracker.snapshot()
    expect(first?.inputTokens).toBe(5)
    first?.rounds.push({ request: 42, inputTokens: 100 })
    if (first !== null) first.inputTokens = 777

    expect(tracker.snapshot()).toEqual({
      requests: 1,
      reported: 1,
      missing: 0,
      rounds: [{ request: 1, inputTokens: 5, outputTokens: 2 }],
      inputTokens: 5,
      outputTokens: 2,
    })
  })
})
