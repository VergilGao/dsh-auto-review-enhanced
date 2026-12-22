import { describe, expect, it } from 'vitest'
import {
  CONFIG_KEY,
  HISTORY_DOMAIN_NAME,
  HISTORY_PROJECTION_KEY,
  HISTORY_VIEW_ID,
  LOCALE_NAMESPACE,
  PACKAGE_NAME,
  PLUGIN_ROW_ID,
  PRESET_KEY,
} from '../../src/shared/identity'
import {
  DEFAULTS,
  SETTINGS_FIELDS,
  SETTINGS_LIMITS,
  effectiveReviewerRoute,
  settingsKey,
  validateHistoryLimit,
  validateSettings,
  type FailurePolicy,
  type ReviewerDenyPolicy,
  type ReviewerReasonLanguage,
  type ReviewerRoute,
  type ReviewerRouteMode,
  type Settings,
} from '../../src/shared/settings'

const FIELD_ORDER = [
  'recentUserMessages',
  'recentToolCalls',
  'maxUserMessageChars',
  'maxToolCallSummaryChars',
  'reviewerProvider',
  'reviewerModel',
  'reviewerReasoningEffort',
  'reviewerRouteMode',
  'reviewerReasonLanguage',
  'reviewerMaxRounds',
  'reviewerTimeoutMs',
  'historyLimit',
  'failurePolicy',
  'reviewerDenyPolicy',
] as const satisfies readonly (keyof Settings)[]

const NUMERIC_FIELDS = [
  'recentUserMessages',
  'recentToolCalls',
  'maxUserMessageChars',
  'maxToolCallSummaryChars',
  'reviewerMaxRounds',
  'reviewerTimeoutMs',
  'historyLimit',
] as const

function lowBoundarySettings(): Settings {
  return {
    recentUserMessages: 0,
    recentToolCalls: 0,
    maxUserMessageChars: 200,
    maxToolCallSummaryChars: 100,
    reviewerProvider: 'provider',
    reviewerModel: 'model',
    reviewerReasoningEffort: 'high',
    reviewerRouteMode: 'follow',
    reviewerReasonLanguage: 'zh',
    reviewerMaxRounds: 1,
    reviewerTimeoutMs: 1000,
    historyLimit: 1,
    failurePolicy: 'deny',
    reviewerDenyPolicy: 'ask-human',
  }
}

describe('identity', () => {
  it('exposes the package identity and its own DSH key space', () => {
    expect(PACKAGE_NAME).toBe('@vergilgao/dsh-auto-review-enhanced')
    expect(PLUGIN_ROW_ID).toBe('workspace-auto-review')
    expect(PRESET_KEY).toBe('auto-review-enhanced-workspace')
    expect(CONFIG_KEY).toBe(`${PACKAGE_NAME}#${PLUGIN_ROW_ID}`)
    expect(CONFIG_KEY).toBe('@vergilgao/dsh-auto-review-enhanced#workspace-auto-review')
    expect(HISTORY_DOMAIN_NAME).toBe('dsh_auto_review_enhanced_history')
    expect(HISTORY_PROJECTION_KEY).toBe('workspaceAutoReviewHistory')
    expect(HISTORY_VIEW_ID).toBe('workspace-auto-review-approvals')
    expect(LOCALE_NAMESPACE).toBe('workspaceAutoReview')
  })
})

describe('settings defaults, ranges, and field order', () => {
  it('defines the fourteen fields in their fixed order', () => {
    expect(SETTINGS_FIELDS).toEqual(FIELD_ORDER)
    expect(Object.keys(DEFAULTS)).toEqual(FIELD_ORDER)
    expect(Object.isFrozen(SETTINGS_FIELDS)).toBe(true)
    expect(Object.isFrozen(DEFAULTS)).toBe(true)
  })

  it('uses the approved default settings', () => {
    expect(DEFAULTS).toEqual({
      recentUserMessages: 6,
      recentToolCalls: 8,
      maxUserMessageChars: 2000,
      maxToolCallSummaryChars: 600,
      reviewerProvider: '',
      reviewerModel: '',
      reviewerReasoningEffort: '',
      reviewerRouteMode: 'specific',
      reviewerReasonLanguage: 'auto',
      reviewerMaxRounds: 8,
      reviewerTimeoutMs: 60000,
      historyLimit: 256,
      failurePolicy: 'ask-human',
      reviewerDenyPolicy: 'deny',
    })
    expect(validateSettings({})).toEqual(DEFAULTS)
    expect(validateSettings(undefined)).toEqual(DEFAULTS)
    expect(validateSettings(null)).toEqual(DEFAULTS)
    expect(Object.keys(validateSettings({}))).toEqual(FIELD_ORDER)
    // 独立审查是默认路由；类型值 specific 表示不跟随当前代理。
    expect(validateSettings({}).reviewerRouteMode).toBe('specific')
  })

  it('declares every numeric range in one frozen table', () => {
    expect(SETTINGS_LIMITS).toEqual({
      recentUserMessages: { min: 0, max: 20 },
      recentToolCalls: { min: 0, max: 20 },
      maxUserMessageChars: { min: 200, max: 8000 },
      maxToolCallSummaryChars: { min: 100, max: 4000 },
      reviewerMaxRounds: { min: 1, max: 32 },
      reviewerTimeoutMs: { min: 1000, max: 300000 },
      historyLimit: { min: 1, max: 5000 },
    })
    expect(Object.keys(SETTINGS_LIMITS)).toEqual(NUMERIC_FIELDS)
    expect(Object.isFrozen(SETTINGS_LIMITS)).toBe(true)
    for (const limit of Object.values(SETTINGS_LIMITS)) expect(Object.isFrozen(limit)).toBe(true)
  })

  it('accepts both ends of every range', () => {
    expect(validateSettings(lowBoundarySettings())).toEqual(lowBoundarySettings())

    const high = validateSettings({
      recentUserMessages: 20,
      recentToolCalls: 20,
      maxUserMessageChars: 8000,
      maxToolCallSummaryChars: 4000,
      reviewerProvider: 'provider',
      reviewerModel: 'model',
      reviewerReasoningEffort: 'medium',
      reviewerRouteMode: 'specific',
      reviewerReasonLanguage: 'en',
      reviewerMaxRounds: 32,
      reviewerTimeoutMs: 300000,
      historyLimit: 5000,
      failurePolicy: 'deny',
      reviewerDenyPolicy: 'ask-human',
    })
    expect(high).toEqual({
      ...lowBoundarySettings(),
      recentUserMessages: 20,
      recentToolCalls: 20,
      maxUserMessageChars: 8000,
      maxToolCallSummaryChars: 4000,
      reviewerReasoningEffort: 'medium',
      reviewerRouteMode: 'specific',
      reviewerReasonLanguage: 'en',
      reviewerMaxRounds: 32,
      reviewerTimeoutMs: 300000,
      historyLimit: 5000,
    })

    for (const field of NUMERIC_FIELDS) {
      const { min, max } = SETTINGS_LIMITS[field]
      expect(validateSettings({ ...lowBoundarySettings(), [field]: min })[field]).toBe(min)
      expect(validateSettings({ ...lowBoundarySettings(), [field]: max })[field]).toBe(max)
    }
  })

  it('rejects values just outside every range with a field-locatable RangeError', () => {
    for (const field of NUMERIC_FIELDS) {
      const { min, max } = SETTINGS_LIMITS[field]
      for (const value of [min - 1, max + 1]) {
        expect(() => validateSettings({ ...lowBoundarySettings(), [field]: value })).toThrowError(RangeError)
        expect(() => validateSettings({ ...lowBoundarySettings(), [field]: value })).toThrow(field)
        expect(() => validateSettings({ ...lowBoundarySettings(), [field]: value })).toThrow(
          `${field} must be between ${min} and ${max}`,
        )
      }
    }
  })

  it('rejects non-integers, unsafe numbers, and non-numbers for every numeric field', () => {
    const invalidValues = [
      1.5,
      NaN,
      Infinity,
      -Infinity,
      '6',
      null,
      true,
      [6],
      { value: 6 },
      Number.MAX_SAFE_INTEGER + 1,
      6n,
    ]
    for (const field of NUMERIC_FIELDS) {
      for (const value of invalidValues) {
        expect(() => validateSettings({ [field]: value })).toThrowError(TypeError)
        expect(() => validateSettings({ [field]: value })).toThrow(field)
      }
    }
    expect(() => validateSettings({ reviewerMaxRounds: 2.5 })).toThrow(/finite integer/)
    expect(() => validateSettings({ recentUserMessages: '6' })).toThrow(/finite integer/)
    expect(() => validateSettings({ recentToolCalls: Number.MAX_SAFE_INTEGER })).toThrowError(RangeError)
  })
})

describe('validateSettings strings, pairs, and enums', () => {
  it('trims reviewer text fields and requires provider and model as a pair', () => {
    const settings = validateSettings({
      reviewerProvider: '  provider-a  ',
      reviewerModel: '\tmodel-b\n',
      reviewerReasoningEffort: '  high  ',
    })
    expect(settings.reviewerProvider).toBe('provider-a')
    expect(settings.reviewerModel).toBe('model-b')
    expect(settings.reviewerReasoningEffort).toBe('high')

    const blank = validateSettings({
      reviewerProvider: '   ',
      reviewerModel: '',
      reviewerReasoningEffort: '   ',
    })
    expect(blank.reviewerProvider).toBe('')
    expect(blank.reviewerModel).toBe('')
    expect(blank.reviewerReasoningEffort).toBe('')

    for (const partial of [
      { reviewerProvider: 'provider-a' },
      { reviewerModel: 'model-b' },
      { reviewerProvider: '   ', reviewerModel: 'model-b' },
      { reviewerProvider: 'provider-a', reviewerModel: '   ' },
      { reviewerRouteMode: 'follow', reviewerProvider: 'provider-a' },
    ]) {
      expect(() => validateSettings(partial)).toThrowError(TypeError)
      expect(() => validateSettings(partial)).toThrow(/reviewerProvider/)
      expect(() => validateSettings(partial)).toThrow(/reviewerModel/)
      expect(() => validateSettings(partial)).toThrow(/configured together/)
    }
  })

  it('rejects non-string reviewer text fields and non-string enums', () => {
    for (const field of ['reviewerProvider', 'reviewerModel', 'reviewerReasoningEffort'] as const) {
      for (const value of [1, null, true, {}, []]) {
        expect(() => validateSettings({ [field]: value })).toThrowError(TypeError)
        expect(() => validateSettings({ [field]: value })).toThrow(field)
      }
    }
    for (const field of ['reviewerRouteMode', 'reviewerReasonLanguage', 'failurePolicy', 'reviewerDenyPolicy'] as const) {
      for (const value of [1, null, true, {}, []]) {
        expect(() => validateSettings({ [field]: value })).toThrowError(TypeError)
        expect(() => validateSettings({ [field]: value })).toThrow(field)
      }
    }
  })

  it('accepts only the declared enum values', () => {
    for (const reviewerRouteMode of ['specific', 'follow'] as const satisfies readonly ReviewerRouteMode[]) {
      expect(validateSettings({ reviewerRouteMode }).reviewerRouteMode).toBe(reviewerRouteMode)
    }
    for (const reviewerReasonLanguage of ['auto', 'zh', 'en'] as const satisfies readonly ReviewerReasonLanguage[]) {
      expect(validateSettings({ reviewerReasonLanguage }).reviewerReasonLanguage).toBe(reviewerReasonLanguage)
    }
    for (const failurePolicy of ['ask-human', 'deny'] as const satisfies readonly FailurePolicy[]) {
      expect(validateSettings({ failurePolicy }).failurePolicy).toBe(failurePolicy)
    }
    for (const reviewerDenyPolicy of ['deny', 'ask-human'] as const satisfies readonly ReviewerDenyPolicy[]) {
      expect(validateSettings({ reviewerDenyPolicy }).reviewerDenyPolicy).toBe(reviewerDenyPolicy)
    }

    for (const value of ['auto', 'independent', 'SPECIFIC', ' follow ', '', 'unknown']) {
      expect(() => validateSettings({ reviewerRouteMode: value })).toThrow(/reviewerRouteMode/)
    }
    for (const value of ['fr', 'ZH', ' en ', 'zh-CN', '', 'unknown']) {
      expect(() => validateSettings({ reviewerReasonLanguage: value })).toThrow(/reviewerReasonLanguage/)
    }
    for (const value of ['allow', 'DENY', ' deny ', '', 'unknown']) {
      expect(() => validateSettings({ failurePolicy: value })).toThrow(/failurePolicy/)
    }
    for (const value of ['allow', 'reject', ' deny ', '', 'unknown']) {
      expect(() => validateSettings({ reviewerDenyPolicy: value })).toThrow(/reviewerDenyPolicy/)
    }
  })

  it('ignores unknown fields and leaves the raw object unchanged', () => {
    const raw = {
      recentUserMessages: 3,
      reviewerProvider: ' p ',
      reviewerModel: ' m ',
      extra: 'ignored',
    }
    const settings = validateSettings(raw)
    expect(settings).toEqual({ ...DEFAULTS, recentUserMessages: 3, reviewerProvider: 'p', reviewerModel: 'm' })
    expect(raw).toEqual({
      recentUserMessages: 3,
      reviewerProvider: ' p ',
      reviewerModel: ' m ',
      extra: 'ignored',
    })
    expect(Object.keys(settings)).toEqual(FIELD_ORDER)
    expect('extra' in settings).toBe(false)
  })

  it('rejects non-object raw settings', () => {
    for (const raw of [[], 'settings', 7, true, () => ({})]) {
      expect(() => validateSettings(raw)).toThrowError(TypeError)
      expect(() => validateSettings(raw)).toThrow(/must be an object/)
    }
  })
})

describe('settingsKey', () => {
  const base = validateSettings({})

  it('ignores historyLimit while remaining sensitive to every other field', () => {
    expect(settingsKey(validateSettings({ historyLimit: 1 }))).toBe(settingsKey(base))
    expect(settingsKey(validateSettings({ historyLimit: 256 }))).toBe(settingsKey(base))
    expect(settingsKey(validateSettings({ historyLimit: 5000 }))).toBe(settingsKey(base))

    const variants: Settings[] = [
      validateSettings({ recentUserMessages: 5 }),
      validateSettings({ recentToolCalls: 7 }),
      validateSettings({ maxUserMessageChars: 1999 }),
      validateSettings({ maxToolCallSummaryChars: 599 }),
      validateSettings({ reviewerProvider: 'p1', reviewerModel: 'm1', reviewerReasoningEffort: 'high' }),
      validateSettings({ reviewerProvider: 'p2', reviewerModel: 'm1', reviewerReasoningEffort: 'high' }),
      validateSettings({ reviewerProvider: 'p1', reviewerModel: 'm2', reviewerReasoningEffort: 'high' }),
      validateSettings({ reviewerProvider: 'p1', reviewerModel: 'm1', reviewerReasoningEffort: 'low' }),
      validateSettings({ reviewerRouteMode: 'follow' }),
      validateSettings({ reviewerReasonLanguage: 'zh' }),
      validateSettings({ reviewerMaxRounds: 9 }),
      validateSettings({ reviewerTimeoutMs: 59999 }),
      validateSettings({ failurePolicy: 'deny' }),
      validateSettings({ reviewerDenyPolicy: 'ask-human' }),
    ]
    const keys = new Set(variants.map((variant) => settingsKey(variant)))
    expect(keys.size).toBe(variants.length)
    for (const variant of variants) expect(settingsKey(variant)).not.toBe(settingsKey(base))
  })

  it('serializes only the thirteen security-relevant fields in canonical order', () => {
    const key = settingsKey(validateSettings({ historyLimit: 17, recentUserMessages: 2 }))
    expect(key).not.toContain('historyLimit')
    const parsed = JSON.parse(key) as Record<string, unknown>
    expect(Object.keys(parsed)).toEqual(FIELD_ORDER.filter((field) => field !== 'historyLimit'))
    expect(parsed.recentUserMessages).toBe(2)
    expect(parsed.reviewerRouteMode).toBe('specific')
    expect(parsed.failurePolicy).toBe('ask-human')
    expect(parsed.reviewerDenyPolicy).toBe('deny')
  })

  it('normalizes equivalent settings before comparing', () => {
    const spaced = { ...base, reviewerProvider: ' p ', reviewerModel: ' m ', reviewerReasoningEffort: ' high ' }
    const tidy = { ...base, reviewerProvider: 'p', reviewerModel: 'm', reviewerReasoningEffort: 'high' }
    expect(settingsKey(spaced)).toBe(settingsKey(tidy))

    const reordered = Object.fromEntries(Object.entries(base).reverse()) as unknown as Settings
    expect(Object.keys(reordered)).not.toEqual(FIELD_ORDER)
    expect(settingsKey(reordered)).toBe(settingsKey(base))
  })

  it('rejects invalid settings instead of fingerprinting them', () => {
    expect(() => settingsKey({ ...base, reviewerMaxRounds: 33 })).toThrow(/reviewerMaxRounds/)
    expect(() => settingsKey({ ...base, historyLimit: 0 })).toThrow(/historyLimit/)
    expect(() => settingsKey({ ...base, reviewerProvider: 'only-provider' })).toThrow(/configured together/)
  })
})

describe('effectiveReviewerRoute', () => {
  const configured = validateSettings({
    reviewerProvider: ' config-provider ',
    reviewerModel: ' config-model ',
    reviewerReasoningEffort: ' high ',
  })
  const agentRoute: ReviewerRoute = {
    provider: 'agent-provider',
    model: 'agent-model',
    reasoningEffort: 'low',
  }

  it('returns the configured route in specific mode', () => {
    expect(effectiveReviewerRoute(configured, agentRoute)).toEqual({
      provider: 'config-provider',
      model: 'config-model',
      reasoningEffort: 'high',
    })
    expect(effectiveReviewerRoute(configured, undefined)).toEqual({
      provider: 'config-provider',
      model: 'config-model',
      reasoningEffort: 'high',
    })
    expect(effectiveReviewerRoute(validateSettings({}), agentRoute)).toEqual({
      provider: '',
      model: '',
      reasoningEffort: '',
    })
  })

  it('takes all three route fields from the current agent in follow mode without fallback', () => {
    const follow = validateSettings({
      reviewerRouteMode: 'follow',
      reviewerProvider: 'config-provider',
      reviewerModel: 'config-model',
      reviewerReasoningEffort: 'high',
    })
    expect(effectiveReviewerRoute(follow, agentRoute)).toEqual(agentRoute)
    expect(effectiveReviewerRoute(follow, { provider: 'agent-provider' })).toEqual({
      provider: 'agent-provider',
      model: '',
      reasoningEffort: '',
    })
    expect(effectiveReviewerRoute(follow, { model: 'agent-model' })).toEqual({
      provider: '',
      model: 'agent-model',
      reasoningEffort: '',
    })
    expect(effectiveReviewerRoute(follow, { reasoningEffort: 'low' })).toEqual({
      provider: '',
      model: '',
      reasoningEffort: 'low',
    })
    expect(effectiveReviewerRoute(follow, {})).toEqual({ provider: '', model: '', reasoningEffort: '' })
    expect(effectiveReviewerRoute(follow, undefined)).toEqual({
      provider: '',
      model: '',
      reasoningEffort: '',
    })
  })
})

describe('validateHistoryLimit', () => {
  it('returns in-range safe integers unchanged', () => {
    for (const value of [1, 2, 256, 4999, 5000]) expect(validateHistoryLimit(value)).toBe(value)
  })

  it('falls back to the default for missing, malformed, off-grid, and out-of-range values', () => {
    const fallback = DEFAULTS.historyLimit
    expect(fallback).toBe(256)
    for (const value of [
      undefined,
      null,
      0,
      -1,
      5001,
      2.5,
      NaN,
      Infinity,
      -Infinity,
      '256',
      true,
      {},
      [],
      5001n,
      { get: () => 10 },
    ]) {
      expect(validateHistoryLimit(value)).toBe(fallback)
    }
    expect(validateHistoryLimit(SETTINGS_LIMITS.historyLimit.min - 1)).toBe(fallback)
    expect(validateHistoryLimit(SETTINGS_LIMITS.historyLimit.max + 1)).toBe(fallback)
  })
})
