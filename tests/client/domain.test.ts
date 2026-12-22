import { describe, expect, it } from 'vitest'
import { PRESET_KEY } from '../../src/shared/identity'
import {
  DEFAULTS,
  SETTINGS_FIELDS,
  SETTINGS_LIMITS,
  type Settings,
  type SettingsField,
} from '../../src/shared/settings'
import { createHistoryRecord, type HistoryRecord } from '../../src/shared/history'
import {
  permissionPresentation,
  selectionAction,
  type PermissionOptionLike,
} from '../../src/client/domain/permissions'
import {
  buildFormOperations,
  isDraftDirty,
  normalizeInitialValues,
  validateDraft,
  type SettingsDraft,
} from '../../src/client/domain/settings-form'
import { groupModelOptions, modelCatalogView } from '../../src/client/domain/model-catalog'
import {
  filterHistoryRecords,
  historyDeciderKey,
  historyDelegationKey,
  historyDuration,
  historyFailureDetailKey,
  historyFailureKey,
  historyFilterGroup,
  historyStatusKey,
  historyStatusTone,
  historySummary,
} from '../../src/client/domain/history'
import {
  formatCacheHitPercent,
  formatCompactTokens,
  formatExactTokens,
  historySessionUsage,
  historyUsageFields,
  historyUsageRounds,
} from '../../src/client/domain/usage'

type DraftInput = Partial<Record<SettingsField, unknown>> | null | undefined

const INTEGER_ERROR = 'settings.error.integer'
const RANGE_ERROR = 'settings.error.range'
const PAIR_ERROR = 'settings.error.reviewerPair'
const INVALID_ERROR = 'settings.error.invalid'

const NUMERIC_FIELDS = Object.keys(SETTINGS_LIMITS) as (keyof typeof SETTINGS_LIMITS)[]

function permission(
  value: string,
  name = value,
  description: string | null = null,
): PermissionOptionLike {
  return { value, name, description }
}

function draftOf(server: unknown = DEFAULTS): SettingsDraft {
  return normalizeInitialValues(server)
}

describe('permissions domain model', () => {
  it('presents the native read-only, workspace-write, and full-access presets', () => {
    expect(permissionPresentation(permission('read-only', 'Read only', 'Host copy'))).toEqual({
      labelKey: 'permission.readOnly',
      descriptionKey: null,
      icon: 'read-only',
      requiresConfirmation: false,
    })
    expect(
      permissionPresentation(permission('workspace-write', 'Workspace write', 'Host copy')),
    ).toEqual({
      labelKey: 'permission.workspaceWrite',
      descriptionKey: null,
      icon: 'workspace-write',
      requiresConfirmation: false,
    })
    expect(
      permissionPresentation(permission('danger-full-access', 'Full access', 'Host copy')),
    ).toEqual({
      labelKey: 'permission.fullAccess',
      descriptionKey: null,
      icon: 'full-access',
      requiresConfirmation: true,
    })
  })

  it('treats the official auto preset as a native shield option without our custom confirmation', () => {
    expect(permissionPresentation(permission('auto', 'Auto review', 'Native copy'))).toEqual({
      labelKey: 'auto.label',
      descriptionKey: 'auto.description',
      icon: 'shield',
      requiresConfirmation: false,
    })
  })

  it('owns the workspace preset presentation regardless of host-provided copy', () => {
    expect(
      permissionPresentation(
        permission(PRESET_KEY, 'Auto review (workspace)', 'Host fallback description'),
      ),
    ).toEqual({
      labelKey: 'workspaceAutoReview.label',
      descriptionKey: 'workspaceAutoReview.description',
      icon: 'shield',
      requiresConfirmation: true,
    })
    // 自建预设保留原生工作区修改沙箱语义：不是完全权限图标，也不复用原生预设的展示键。
    const own = permissionPresentation(permission(PRESET_KEY, 'whatever'))
    const nativeWorkspace = permissionPresentation(permission('workspace-write', 'whatever'))
    expect(own.icon).toBe('shield')
    expect(own.icon).not.toBe('full-access')
    expect(own.labelKey).not.toBe(nativeWorkspace.labelKey)
    expect(own.descriptionKey).not.toBe(nativeWorkspace.descriptionKey)
  })

  it('falls back stably for unknown presets without leaking host labels into keys', () => {
    for (const option of [
      permission('team-custom', 'Team mode', 'Team description'),
      permission('future-preset', '', null),
      permission('', 'Blank', null),
      null,
      undefined,
    ]) {
      expect(permissionPresentation(option)).toEqual({
        labelKey: null,
        descriptionKey: null,
        icon: null,
        requiresConfirmation: false,
      })
    }
  })

  it('asks for no action when reselecting the current or an empty target', () => {
    expect(selectionAction('read-only', 'read-only')).toBe('none')
    expect(selectionAction('workspace-write', 'workspace-write')).toBe('none')
    expect(selectionAction('danger-full-access', 'danger-full-access')).toBe('none')
    expect(selectionAction('auto', 'auto')).toBe('none')
    expect(selectionAction(PRESET_KEY, PRESET_KEY)).toBe('none')
    expect(selectionAction('team-custom', 'team-custom')).toBe('none')
    expect(selectionAction('workspace-write', '')).toBe('none')
    expect(selectionAction('workspace-write', null)).toBe('none')
    expect(selectionAction('workspace-write', undefined)).toBe('none')
    expect(selectionAction(null, '')).toBe('none')
  })

  it('requires the full-access confirmation whenever full access is not already current', () => {
    for (const current of [
      'read-only',
      'workspace-write',
      'auto',
      PRESET_KEY,
      'team-custom',
      null,
      undefined,
    ]) {
      expect(selectionAction(current, 'danger-full-access')).toBe('confirm-full')
    }
  })

  it('requires the workspace confirmation before enabling our preset from any other value', () => {
    for (const current of [
      'read-only',
      'workspace-write',
      'danger-full-access',
      'auto',
      'team-custom',
      null,
      undefined,
    ]) {
      expect(selectionAction(current, PRESET_KEY)).toBe('confirm-workspace')
    }
  })

  it('switches directly for every non-current native, official, or unknown target', () => {
    const targets = ['read-only', 'workspace-write', 'auto', 'team-custom']
    for (const target of targets) {
      for (const current of [
        'read-only',
        'workspace-write',
        'auto',
        'team-custom',
        PRESET_KEY,
        'danger-full-access',
      ]) {
        if (current === target) continue
        expect(selectionAction(current, target)).toBe('switch')
      }
    }
    // 切回原生预设或切到官方 auto/未知预设都不再弹本插件的风险确认。
    expect(selectionAction(PRESET_KEY, 'workspace-write')).toBe('switch')
    expect(selectionAction(PRESET_KEY, 'read-only')).toBe('switch')
    expect(selectionAction(PRESET_KEY, 'auto')).toBe('switch')
    expect(selectionAction('workspace-write', 'auto')).toBe('switch')
    expect(selectionAction('auto', 'workspace-write')).toBe('switch')
  })
})

describe('settings form domain model', () => {
  it('normalizes the server snapshot to canonical string draft values', () => {
    const draft = draftOf()
    for (const field of SETTINGS_FIELDS) {
      expect(typeof draft[field]).toBe('string')
    }
    expect(draft).toEqual({
      recentUserMessages: '6',
      recentToolCalls: '8',
      maxUserMessageChars: '2000',
      maxToolCallSummaryChars: '600',
      reviewerProvider: '',
      reviewerModel: '',
      reviewerReasoningEffort: '',
      reviewerRouteMode: 'specific',
      reviewerReasonLanguage: 'auto',
      reviewerMaxRounds: '8',
      reviewerTimeoutMs: '60000',
      historyLimit: '256',
      failurePolicy: 'ask-human',
      reviewerDenyPolicy: 'deny',
    })
    expect(Object.keys(draft)).toEqual([...SETTINGS_FIELDS])
  })

  it('accepts integer strings and numbers, trims text, and falls back for unusable fields', () => {
    expect(
      draftOf({
        ...DEFAULTS,
        recentUserMessages: ' 4 ',
        recentToolCalls: 2,
        maxUserMessageChars: '0200',
        maxToolCallSummaryChars: 800,
        reviewerProvider: ' p ',
        reviewerModel: ' m ',
        reviewerReasoningEffort: ' high ',
        reviewerRouteMode: 'follow',
        reviewerReasonLanguage: 'zh',
        reviewerMaxRounds: '12',
        reviewerTimeoutMs: 1500,
        historyLimit: '0300',
        failurePolicy: 'deny',
        reviewerDenyPolicy: 'ask-human',
      }),
    ).toEqual({
      recentUserMessages: '4',
      recentToolCalls: '2',
      maxUserMessageChars: '200',
      maxToolCallSummaryChars: '800',
      reviewerProvider: 'p',
      reviewerModel: 'm',
      reviewerReasoningEffort: 'high',
      reviewerRouteMode: 'follow',
      reviewerReasonLanguage: 'zh',
      reviewerMaxRounds: '12',
      reviewerTimeoutMs: '1500',
      historyLimit: '300',
      failurePolicy: 'deny',
      reviewerDenyPolicy: 'ask-human',
    })

    const fallback = draftOf({
      recentUserMessages: 1.5,
      recentToolCalls: 'abc',
      maxUserMessageChars: '',
      maxToolCallSummaryChars: Number.NaN,
      reviewerProvider: 7,
      reviewerModel: null,
      reviewerReasoningEffort: undefined,
      reviewerRouteMode: 'automatic',
      reviewerReasonLanguage: 'fr',
      reviewerMaxRounds: 0.5,
      reviewerTimeoutMs: '1e3',
      historyLimit: '9007199254740993',
      failurePolicy: 'allow',
      reviewerDenyPolicy: 'allow',
    })
    expect(fallback).toEqual(draftOf(DEFAULTS))
  })

  it('returns defaults for non-object snapshots and ignores extra fields', () => {
    expect(normalizeInitialValues(null)).toEqual(draftOf())
    expect(normalizeInitialValues(undefined)).toEqual(draftOf())
    expect(normalizeInitialValues('not settings')).toEqual(draftOf())
    expect(normalizeInitialValues([1, 2, 3])).toEqual(draftOf())
    expect(normalizeInitialValues({ ...DEFAULTS, unknownOption: true })).toEqual(draftOf())
  })

  it('uses plain snapshot values only and never unwraps host configuration references', () => {
    const withRefs = {
      reviewerProvider: { value: 'p' },
      reviewerModel: { get: () => 'm' },
      reviewerReasoningEffort: [' high '],
      recentUserMessages: { value: 4 },
    }
    const draft = normalizeInitialValues(withRefs)
    expect(draft.reviewerProvider).toBe('')
    expect(draft.reviewerModel).toBe('')
    expect(draft.reviewerReasoningEffort).toBe('')
    expect(draft.recentUserMessages).toBe('6')
  })

  it('keeps parsable out-of-range integers in the draft so validation can report the range', () => {
    expect(normalizeInitialValues({ recentUserMessages: 99 }).recentUserMessages).toBe('99')
    expect(validateDraft({ recentUserMessages: '99' }).recentUserMessages).toBe(RANGE_ERROR)
  })

  it('accepts a clean or partial draft and returns every settings field in order', () => {
    const errors = validateDraft(draftOf())
    expect(Object.keys(errors)).toEqual([...SETTINGS_FIELDS])
    for (const field of SETTINGS_FIELDS) expect(errors[field]).toBeNull()
    expect(validateDraft({})).toEqual(errors)
    expect(validateDraft(null)).toEqual(errors)
    expect(validateDraft(undefined)).toEqual(errors)
  })

  it('reports integer errors for non-integers in every numeric field', () => {
    for (const field of NUMERIC_FIELDS) {
      for (const value of [1.5, 'abc', '', '1.0', '1e3', '9007199254740993', Number.NaN, Infinity, null]) {
        const errors = validateDraft({ [field]: value } as DraftInput)
        expect(errors[field], `${field}=${String(value)}`).toBe(INTEGER_ERROR)
        for (const other of SETTINGS_FIELDS) {
          if (other !== field) expect(errors[other]).toBeNull()
        }
      }
    }
  })

  it('reports inclusive range errors using the shared limits', () => {
    for (const field of NUMERIC_FIELDS) {
      const { min, max } = SETTINGS_LIMITS[field]
      expect(validateDraft({ [field]: min } as DraftInput)[field]).toBeNull()
      expect(validateDraft({ [field]: max } as DraftInput)[field]).toBeNull()
      expect(validateDraft({ [field]: String(min) } as DraftInput)[field]).toBeNull()
      expect(validateDraft({ [field]: ` ${max} ` } as DraftInput)[field]).toBeNull()
      expect(validateDraft({ [field]: min - 1 } as DraftInput)[field]).toBe(RANGE_ERROR)
      expect(validateDraft({ [field]: max + 1 } as DraftInput)[field]).toBe(RANGE_ERROR)
      expect(validateDraft({ [field]: String(min - 1) } as DraftInput)[field]).toBe(RANGE_ERROR)
      expect(validateDraft({ [field]: String(max + 1) } as DraftInput)[field]).toBe(RANGE_ERROR)
    }
  })

  it('reports every field error at once instead of stopping at the first one', () => {
    const errors = validateDraft({
      recentUserMessages: 'x',
      reviewerTimeoutMs: 999,
      failurePolicy: 'allow',
      reviewerRouteMode: 'automatic',
      reviewerReasonLanguage: 'fr',
    })
    expect(errors.recentUserMessages).toBe(INTEGER_ERROR)
    expect(errors.reviewerTimeoutMs).toBe(RANGE_ERROR)
    expect(errors.failurePolicy).toBe(INVALID_ERROR)
    expect(errors.reviewerRouteMode).toBe(INVALID_ERROR)
    expect(errors.reviewerReasonLanguage).toBe(INVALID_ERROR)
    expect(errors.recentToolCalls).toBeNull()
    expect(errors.reviewerProvider).toBeNull()
  })

  it('validates provider and model as a trimmed pair', () => {
    const providerOnly = validateDraft({ reviewerProvider: 'p', reviewerModel: '' })
    expect(providerOnly.reviewerProvider).toBe(PAIR_ERROR)
    expect(providerOnly.reviewerModel).toBe(PAIR_ERROR)
    for (const field of SETTINGS_FIELDS) {
      if (field !== 'reviewerProvider' && field !== 'reviewerModel') {
        expect(providerOnly[field]).toBeNull()
      }
    }

    const whitespaceModel = validateDraft({ reviewerProvider: 'p', reviewerModel: '   ' })
    expect(whitespaceModel.reviewerProvider).toBe(PAIR_ERROR)
    expect(whitespaceModel.reviewerModel).toBe(PAIR_ERROR)

    const whitespaceProvider = validateDraft({ reviewerProvider: '  ', reviewerModel: 'm' })
    expect(whitespaceProvider.reviewerProvider).toBe(PAIR_ERROR)
    expect(whitespaceProvider.reviewerModel).toBe(PAIR_ERROR)

    const bothEmpty = validateDraft({ reviewerProvider: '   ', reviewerModel: '' })
    expect(bothEmpty.reviewerProvider).toBeNull()
    expect(bothEmpty.reviewerModel).toBeNull()

    const paired = validateDraft({ reviewerProvider: ' p ', reviewerModel: ' m ' })
    expect(paired.reviewerProvider).toBeNull()
    expect(paired.reviewerModel).toBeNull()
  })

  it('rejects invalid enum values and non-string text values per field', () => {
    for (const [field, invalid] of [
      ['reviewerRouteMode', 'automatic'],
      ['reviewerReasonLanguage', 'fr'],
      ['failurePolicy', 'allow'],
      ['reviewerDenyPolicy', 'allow'],
      ['reviewerRouteMode', 1],
      ['reviewerProvider', 123],
      ['reviewerModel', null],
      ['reviewerReasoningEffort', { value: 'high' }],
    ] as const) {
      const errors = validateDraft({ [field]: invalid } as DraftInput)
      expect(errors[field], `${field}`).toBe(INVALID_ERROR)
      expect(errors.recentUserMessages).toBeNull()
    }
    for (const value of ['specific', 'follow']) {
      expect(validateDraft({ reviewerRouteMode: value }).reviewerRouteMode).toBeNull()
    }
    for (const value of ['auto', 'zh', 'en']) {
      expect(validateDraft({ reviewerReasonLanguage: value }).reviewerReasonLanguage).toBeNull()
    }
    for (const value of ['ask-human', 'deny']) {
      expect(validateDraft({ failurePolicy: value }).failurePolicy).toBeNull()
    }
    for (const value of ['deny', 'ask-human']) {
      expect(validateDraft({ reviewerDenyPolicy: value }).reviewerDenyPolicy).toBeNull()
    }
  })

  it('builds no operations when nothing changed, including equivalent numeric strings and trimmed text', () => {
    expect(buildFormOperations(DEFAULTS, draftOf())).toEqual([])
    expect(buildFormOperations(DEFAULTS, {})).toEqual([])
    expect(buildFormOperations(DEFAULTS, null)).toEqual([])
    expect(buildFormOperations(DEFAULTS, undefined)).toEqual([])
    expect(
      buildFormOperations(DEFAULTS, {
        recentUserMessages: ' 6 ',
        reviewerProvider: '   ',
        reviewerModel: '',
        reviewerReasoningEffort: ' ',
      }),
    ).toEqual([])
    expect(buildFormOperations({ ...DEFAULTS, recentUserMessages: 4 }, { recentUserMessages: '04' })).toEqual([])
  })

  it('emits only changed fields in canonical field order with set operations', () => {
    const operations = buildFormOperations(DEFAULTS, {
      ...draftOf(),
      historyLimit: '300',
      recentUserMessages: '4',
      reviewerProvider: 'p',
      reviewerModel: 'm',
      reviewerReasoningEffort: ' high ',
      reviewerRouteMode: 'follow',
      reviewerReasonLanguage: 'zh',
      failurePolicy: 'deny',
      reviewerDenyPolicy: 'ask-human',
    })
    expect(operations).toEqual([
      { op: 'set', path: ['recentUserMessages'], value: 4 },
      { op: 'set', path: ['reviewerProvider'], value: 'p' },
      { op: 'set', path: ['reviewerModel'], value: 'm' },
      { op: 'set', path: ['reviewerReasoningEffort'], value: 'high' },
      { op: 'set', path: ['reviewerRouteMode'], value: 'follow' },
      { op: 'set', path: ['reviewerReasonLanguage'], value: 'zh' },
      { op: 'set', path: ['historyLimit'], value: 300 },
      { op: 'set', path: ['failurePolicy'], value: 'deny' },
      { op: 'set', path: ['reviewerDenyPolicy'], value: 'ask-human' },
    ])
    for (const operation of operations) {
      expect(operation.op).toBe('set')
      expect(operation.path).toHaveLength(1)
      expect(SETTINGS_FIELDS).toContain(operation.path[0])
    }
  })

  it('fills missing draft fields from the server baseline rather than shared defaults', () => {
    const server: Settings = {
      ...DEFAULTS,
      recentUserMessages: 3,
      reviewerProvider: 'p',
      reviewerModel: 'm',
      failurePolicy: 'deny',
    }
    expect(buildFormOperations(server, { historyLimit: '300' })).toEqual([
      { op: 'set', path: ['historyLimit'], value: 300 },
    ])
    expect(isDraftDirty(server, { historyLimit: '300' })).toBe(true)
    expect(isDraftDirty(server, {})).toBe(false)
  })

  it('emits pair changes together and supports changing one side or clearing both', () => {
    const server: Settings = { ...DEFAULTS, reviewerProvider: 'p', reviewerModel: 'm' }
    expect(buildFormOperations(DEFAULTS, { reviewerProvider: ' p ', reviewerModel: ' m ' })).toEqual([
      { op: 'set', path: ['reviewerProvider'], value: 'p' },
      { op: 'set', path: ['reviewerModel'], value: 'm' },
    ])
    expect(buildFormOperations(server, { reviewerModel: 'm2' })).toEqual([
      { op: 'set', path: ['reviewerModel'], value: 'm2' },
    ])
    expect(buildFormOperations(server, { reviewerProvider: 'p2' })).toEqual([
      { op: 'set', path: ['reviewerProvider'], value: 'p2' },
    ])
    expect(buildFormOperations(server, { reviewerProvider: '', reviewerModel: '' })).toEqual([
      { op: 'set', path: ['reviewerProvider'], value: '' },
      { op: 'set', path: ['reviewerModel'], value: '' },
    ])
  })

  it('produces no operations for invalid integers, ranges, enums, or a half-configured pair', () => {
    const cases: DraftInput[] = [
      { recentUserMessages: 'abc' },
      { recentUserMessages: 1.5 },
      { recentToolCalls: 21 },
      { reviewerTimeoutMs: 999 },
      { reviewerTimeoutMs: 300001 },
      { reviewerMaxRounds: 0 },
      { reviewerMaxRounds: 33 },
      { historyLimit: '0' },
      { historyLimit: '5001' },
      { failurePolicy: 'allow' },
      { reviewerRouteMode: 'automatic' },
      { reviewerReasonLanguage: 'automatic' },
      { reviewerProvider: 'p' },
      { reviewerModel: 'm' },
      { reviewerProvider: 'p', reviewerModel: '' },
      { recentUserMessages: '4', reviewerProvider: '' },
    ]
    for (const draft of cases) {
      expect(buildFormOperations({ ...DEFAULTS, reviewerProvider: 'p', reviewerModel: 'm' }, draft)).toEqual([])
    }
  })

  it('accepts boundary integers and sends numeric values in operations', () => {
    for (const field of NUMERIC_FIELDS) {
      const { min, max } = SETTINGS_LIMITS[field]
      expect(buildFormOperations(DEFAULTS, { [field]: String(min) } as DraftInput)).toEqual(
        min === DEFAULTS[field] ? [] : [{ op: 'set', path: [field], value: min }],
      )
      expect(buildFormOperations(DEFAULTS, { [field]: max } as DraftInput)).toEqual(
        max === DEFAULTS[field] ? [] : [{ op: 'set', path: [field], value: max }],
      )
    }
  })

  it('detects dirty drafts, including invalid or half-typed edits, without mutating inputs', () => {
    const server: Settings = Object.freeze({
      ...DEFAULTS,
      recentUserMessages: 4,
      reviewerProvider: 'p',
      reviewerModel: 'm',
    })
    const clean = Object.freeze(draftOf(server))
    expect(isDraftDirty(server, clean)).toBe(false)
    expect(isDraftDirty(server, { recentUserMessages: ' 04 ' })).toBe(false)
    expect(isDraftDirty(server, { reviewerProvider: ' p ' })).toBe(false)

    expect(isDraftDirty(server, { ...clean, recentUserMessages: '5' })).toBe(true)
    expect(isDraftDirty(server, { ...clean, reviewerReasoningEffort: 'high' })).toBe(true)
    expect(isDraftDirty(server, { ...clean, reviewerRouteMode: 'follow' })).toBe(true)
    expect(isDraftDirty(server, { ...clean, historyLimit: '300' })).toBe(true)

    // 未保存的非法输入仍算脏草稿，调用方不能因“无有效操作”而覆盖它。
    expect(isDraftDirty(server, { recentUserMessages: 'abc' })).toBe(true)
    expect(isDraftDirty(server, { recentUserMessages: '99' })).toBe(true)
    expect(isDraftDirty(server, { failurePolicy: 'allow' })).toBe(true)
    expect(isDraftDirty(server, { reviewerModel: '' })).toBe(true)
    expect(isDraftDirty(server, { reviewerProvider: 'p' })).toBe(false)
    expect(isDraftDirty(server, { reviewerProvider: 'q', reviewerModel: 'm' })).toBe(true)

    const draft = draftOf(server)
    buildFormOperations(server, draft)
    validateDraft(draft)
    expect(draft).toEqual(clean)
  })

  it('keeps dirtiness and emitted operations consistent for valid drafts', () => {
    const server: Settings = { ...DEFAULTS, recentUserMessages: 4, reviewerProvider: 'p', reviewerModel: 'm' }
    const candidates: SettingsDraft[] = [
      draftOf(server),
      { ...draftOf(server), recentUserMessages: '4' },
      { ...draftOf(server), recentToolCalls: '3' },
      { ...draftOf(server), reviewerReasoningEffort: 'high' },
      { ...draftOf(server), reviewerProvider: '', reviewerModel: '' },
      { ...draftOf(server), reviewerProvider: 'p2', reviewerModel: 'm2' },
      { ...draftOf(server), failurePolicy: 'deny' },
    ]
    for (const draft of candidates) {
      const dirty = isDraftDirty(server, draft)
      const operations = buildFormOperations(server, draft)
      expect(dirty).toBe(operations.length > 0)
    }
  })

  it('produces operations with the exact set-op shape consumed by SettingsFormPort.mutate', () => {
    // revision 不属于操作本身：调用方把快照 revision 作为 mutate 的第二参数提交，
    // Task 12 适配器会原样转发给宿主 ConfigForm.mutate(operations, revision)。
    const operations = buildFormOperations(DEFAULTS, { reviewerMaxRounds: '12' })
    expect(operations).toEqual([{ op: 'set', path: ['reviewerMaxRounds'], value: 12 }])
    expect(JSON.parse(JSON.stringify(operations))).toEqual(operations)
  })
})

describe('model catalog domain model', () => {
  const normalizedCatalog = {
    providers: [
      {
        id: 'p1',
        name: 'Provider One',
        models: [
          {
            id: 'm1',
            name: 'Model One',
            description: 'First model',
            reasoning: {
              efforts: [
                { id: 'low', name: 'Low', description: null },
                { id: 'high', name: 'High', description: 'More thinking' },
              ],
              defaultEffort: 'low',
            },
          },
          { id: 'm2', name: 'Model Two', description: null, reasoning: null },
        ],
      },
      {
        id: 'p2',
        name: 'Provider Two',
        models: [
          { id: 'm1', name: 'Other Provider Model', description: null, reasoning: null },
          {
            id: 'm3',
            name: 'Model Three',
            description: 'Third model',
            reasoning: { efforts: [{ id: 'medium', name: 'Medium', description: null }], defaultEffort: null },
          },
        ],
      },
    ],
  }

  it('groups normalized catalog entries by provider and keeps every real model', () => {
    const groups = groupModelOptions(normalizedCatalog)
    expect(groups.map((group) => [group.id, group.name])).toEqual([
      ['p1', 'Provider One'],
      ['p2', 'Provider Two'],
    ])
    expect(groups[0]?.models.map((model) => model.id)).toEqual(['m1', 'm2'])
    expect(groups[1]?.models.map((model) => model.id)).toEqual(['m1', 'm3'])
    expect(groups[0]?.models[0]).toEqual({
      id: 'm1',
      name: 'Model One',
      description: 'First model',
      efforts: [
        { id: 'low', name: 'Low', description: null },
        { id: 'high', name: 'High', description: 'More thinking' },
      ],
      defaultEffort: 'low',
    })
    expect(groups[0]?.models[1]).toEqual({
      id: 'm2',
      name: 'Model Two',
      description: null,
      efforts: [],
      defaultEffort: null,
    })
    expect(groups[1]?.models[0]?.id).toBe('m1')
    expect(groups[1]?.models[1]?.efforts).toEqual([{ id: 'medium', name: 'Medium', description: null }])
    expect(groups[1]?.models[1]?.defaultEffort).toBeNull()
  })

  it('merges raw host groups, trims ids, removes duplicate pairs, and drops empty providers', () => {
    const raw = {
      groups: [
        {
          id: ' p1 ',
          name: ' Provider One ',
          models: [
            { id: 'm1', name: 'Model One', reasoning: { efforts: ['low', { id: 'high', name: 'High' }] } },
            { id: ' m1 ', name: 'Duplicate Model One' },
            { id: 'm2' },
            { id: '' },
            null,
          ],
        },
        {
          id: 'p1',
          name: 'Duplicate Provider One',
          models: [{ id: 'm2', name: 'Model Two' }, { id: 'm3', name: 'Model Three' }, { id: 'm3' }],
        },
        { id: 'p2', name: 'Provider Two', models: [{ id: 'm1', name: 'Same id other provider' }] },
        { id: '', name: 'Broken', models: [{ id: 'm9' }] },
        { id: 'p3', name: 'Empty', models: [] },
        { id: 'p4', models: [{ id: 'm5', name: '   ' }] },
        null,
      ],
    }
    const groups = groupModelOptions(raw)
    expect(groups.map((group) => group.id)).toEqual(['p1', 'p2', 'p4'])
    expect(groups[0]?.name).toBe('Provider One')
    expect(groups[0]?.models.map((model) => model.id)).toEqual(['m1', 'm2', 'm3'])
    expect(groups[0]?.models[0]?.efforts.map((effort) => effort.id)).toEqual(['low', 'high'])
    expect(groups[0]?.models[0]?.efforts[1]).toEqual({ id: 'high', name: 'High', description: null })
    expect(groups[0]?.models[1]?.name).toBe('m2')
    expect(groups[1]?.models[0]?.name).toBe('Same id other provider')
    expect(groups[2]?.name).toBe('p4')
    expect(groups[2]?.models[0]?.name).toBe('m5')
  })

  it('returns an empty grouping for unusable catalogs', () => {
    for (const bad of [
      null,
      undefined,
      {},
      { groups: [] },
      { providers: [] },
      { providers: 'nope' },
      { groups: [{ id: 'p', models: 'nope' }] },
      { ok: false, error: { message: 'offline' } },
      'not a catalog',
      42,
      [],
    ]) {
      expect(groupModelOptions(bad)).toEqual([])
    }
  })

  it('presents real providers and models as selectable grouped options with reasoning efforts', () => {
    const view = modelCatalogView(normalizedCatalog, { provider: 'p1', model: 'm1', effort: 'high' })
    expect(view.hasProviders).toBe(true)
    expect(view.providers).toEqual([
      { value: 'p1', name: 'Provider One', unavailable: false, disabled: false },
      { value: 'p2', name: 'Provider Two', unavailable: false, disabled: false },
    ])
    expect(view.models.map((model) => [model.value, model.name, model.unavailable, model.disabled])).toEqual([
      ['m1', 'Model One', false, false],
      ['m2', 'Model Two', false, false],
    ])
    expect(view.models[0]?.description).toBe('First model')
    expect(view.models[0]?.defaultEffort).toBe('low')
    expect(view.models[0]?.efforts.map((effort) => effort.id)).toEqual(['low', 'high'])
    expect(view.models[1]?.efforts).toEqual([])
    expect(view.efforts).toEqual([
      { value: 'low', name: 'Low', unavailable: false, disabled: false },
      { value: 'high', name: 'High', unavailable: false, disabled: false },
    ])
    expect(view.providerMissing).toBe(false)
    expect(view.modelMissing).toBe(false)
    expect(view.effortMissing).toBe(false)
  })

  it('shows no model or effort choices while the provider is empty', () => {
    const view = modelCatalogView(normalizedCatalog, { provider: '', model: '', effort: '' })
    expect(view.hasProviders).toBe(true)
    expect(view.models).toEqual([])
    expect(view.efforts).toEqual([])
    expect(view.providerMissing).toBe(false)
    expect(view.modelMissing).toBe(false)
    expect(view.effortMissing).toBe(false)
    expect(modelCatalogView(normalizedCatalog).providers).toHaveLength(2)
    expect(modelCatalogView(normalizedCatalog).models).toEqual([])
  })

  it('keeps a saved provider that is absent from the catalog as a disabled unavailable placeholder', () => {
    const view = modelCatalogView(normalizedCatalog, { provider: 'ghost', model: 'gm', effort: 'high' })
    expect(view.hasProviders).toBe(true)
    expect(view.providers).toEqual([
      { value: 'p1', name: 'Provider One', unavailable: false, disabled: false },
      { value: 'p2', name: 'Provider Two', unavailable: false, disabled: false },
      { value: 'ghost', name: 'ghost', unavailable: true, disabled: true },
    ])
    expect(view.models).toEqual([
      {
        value: 'gm',
        name: 'gm',
        description: null,
        efforts: [],
        defaultEffort: null,
        unavailable: true,
        disabled: true,
      },
    ])
    expect(view.efforts).toEqual([{ value: 'high', name: 'high', unavailable: true, disabled: true }])
    expect(view.providerMissing).toBe(true)
    expect(view.modelMissing).toBe(true)
    expect(view.effortMissing).toBe(true)
  })

  it('keeps a saved model missing from a listed provider as a disabled placeholder after real models', () => {
    const view = modelCatalogView(normalizedCatalog, { provider: 'p1', model: 'saved-model', effort: '' })
    expect(view.providerMissing).toBe(false)
    expect(view.models.map((model) => model.value)).toEqual(['m1', 'm2', 'saved-model'])
    expect(view.models.map((model) => model.unavailable)).toEqual([false, false, true])
    expect(view.models[2]).toEqual({
      value: 'saved-model',
      name: 'saved-model',
      description: null,
      efforts: [],
      defaultEffort: null,
      unavailable: true,
      disabled: true,
    })
    expect(view.modelMissing).toBe(true)
    expect(view.efforts).toEqual([])
    expect(view.effortMissing).toBe(false)
  })

  it('keeps a saved reasoning effort missing from the listed model as a disabled placeholder', () => {
    const view = modelCatalogView(normalizedCatalog, { provider: 'p1', model: 'm1', effort: 'extreme' })
    expect(view.efforts).toEqual([
      { value: 'low', name: 'Low', unavailable: false, disabled: false },
      { value: 'high', name: 'High', unavailable: false, disabled: false },
      { value: 'extreme', name: 'extreme', unavailable: true, disabled: true },
    ])
    expect(view.effortMissing).toBe(true)
    expect(view.providerMissing).toBe(false)
    expect(view.modelMissing).toBe(false)
  })

  it('reports empty catalog states and still keeps saved values as unavailable placeholders', () => {
    const empty = { providers: [] }
    const noSaved = modelCatalogView(empty, { provider: '', model: '', effort: '' })
    expect(noSaved).toEqual({
      providers: [],
      models: [],
      efforts: [],
      providerMissing: false,
      modelMissing: false,
      effortMissing: false,
      hasProviders: false,
    })
    const saved = modelCatalogView(empty, { provider: 'p', model: 'm', effort: 'high' })
    expect(saved.hasProviders).toBe(false)
    expect(saved.providers).toEqual([{ value: 'p', name: 'p', unavailable: true, disabled: true }])
    expect(saved.models.map((model) => model.value)).toEqual(['m'])
    expect(saved.models[0]?.unavailable).toBe(true)
    expect(saved.models[0]?.disabled).toBe(true)
    expect(saved.efforts).toEqual([{ value: 'high', name: 'high', unavailable: true, disabled: true }])
    expect(saved.providerMissing).toBe(true)
    expect(saved.modelMissing).toBe(true)
    expect(saved.effortMissing).toBe(true)
  })
})

let recordCounter = 0

function makeRecord(overrides: Partial<HistoryRecord> = {}): HistoryRecord {
  recordCounter += 1
  const base = createHistoryRecord({
    id: `rec-${recordCounter}`,
    sessionId: 'session-1',
    toolName: 'bash',
    callId: `call-${recordCounter}`,
    approvalReason: 'Run a command',
    now: 1000,
  })
  return { ...base, ...overrides }
}

function settledRecord(
  outcome: NonNullable<HistoryRecord['outcome']>,
  decidedBy: HistoryRecord['decidedBy'],
  overrides: Partial<HistoryRecord> = {},
): HistoryRecord {
  return makeRecord({ status: 'settled', outcome, decidedBy, ...overrides })
}

describe('history filtering and search', () => {
  const allowedAuto = settledRecord('allowed-once', 'reviewer', {
    toolName: 'bash',
    callId: 'CALL-1',
    approvalReason: 'Run shell',
    verdict: { decision: 'allow', reason: 'Read-only listing' },
  })
  const allowedHuman = settledRecord('allowed-once', 'human', {
    toolName: 'read_file',
    callId: 'CALL-2',
    verdict: { decision: 'allow', reason: 'User approved' },
  })
  const deniedAuto = settledRecord('rejected', 'reviewer', {
    toolName: 'write_file',
    callId: 'CALL-3',
    verdict: { decision: 'deny', reason: 'Policy violation' },
  })
  const deniedHuman = settledRecord('rejected', 'human', {
    toolName: 'delete_file',
    callId: 'CALL-4',
    verdict: { decision: 'deny', reason: 'User rejected' },
  })
  const deniedPolicy = settledRecord('rejected', 'failure-policy', {
    toolName: 'edit_file',
    callId: 'CALL-5',
    approvalReason: 'Modify source',
    verdict: { decision: 'deny', reason: 'Writes outside scope' },
    failureCode: 'REVIEWER_TIMEOUT',
  })
  const cancelled = settledRecord('cancelled', 'system', {
    toolName: 'shell',
    callId: 'CALL-6',
    failureCode: 'CANCELLED',
  })
  const unavailable = settledRecord('unavailable', 'system', {
    toolName: 'sandbox_tool',
    callId: 'CALL-7',
  })
  const delegated = makeRecord({
    status: 'delegated',
    outcome: null,
    decidedBy: null,
    toolName: 'delete_dir',
    callId: 'CALL-8',
    approvalReason: 'Ask a human',
    delegationReason: 'consecutive-denials',
    verdict: null,
  })
  const reviewing = makeRecord({
    status: 'reviewing',
    outcome: null,
    decidedBy: null,
    toolName: 'read_pending',
    callId: 'CALL-9',
  })
  const orphan = makeRecord({
    status: 'settled',
    outcome: null,
    decidedBy: null,
    toolName: 'orphan_tool',
    callId: 'CALL-10',
  })
  const allRecords = [
    allowedAuto,
    allowedHuman,
    deniedAuto,
    deniedHuman,
    deniedPolicy,
    cancelled,
    unavailable,
    delegated,
    reviewing,
    orphan,
  ]

  it('maps records to the actual filter groups', () => {
    expect(historyFilterGroup(allowedAuto)).toBe('allowed')
    expect(historyFilterGroup(allowedHuman)).toBe('human')
    expect(historyFilterGroup(deniedAuto)).toBe('denied')
    expect(historyFilterGroup(deniedHuman)).toBe('human')
    expect(historyFilterGroup(deniedPolicy)).toBe('denied')
    expect(historyFilterGroup(cancelled)).toBe('cancelled')
    expect(historyFilterGroup(unavailable)).toBe('denied')
    expect(historyFilterGroup(delegated)).toBe('human')
    expect(historyFilterGroup(reviewing)).toBe('cancelled')
    expect(historyFilterGroup(orphan)).toBe('cancelled')
    expect(historyFilterGroup(null)).toBe('cancelled')
  })

  it('filters by all, allowed, denied, human, and cancelled groups', () => {
    const ids = (records: HistoryRecord[]) => records.map((record) => record.id)
    expect(ids(filterHistoryRecords(allRecords, 'all', ''))).toEqual(ids(allRecords))
    expect(ids(filterHistoryRecords(allRecords, undefined, ''))).toEqual(ids(allRecords))
    expect(ids(filterHistoryRecords(allRecords, null, ''))).toEqual(ids(allRecords))
    expect(ids(filterHistoryRecords(allRecords, 'allowed', ''))).toEqual([allowedAuto.id])
    expect(ids(filterHistoryRecords(allRecords, 'denied', ''))).toEqual([
      deniedAuto.id,
      deniedPolicy.id,
      unavailable.id,
    ])
    expect(ids(filterHistoryRecords(allRecords, 'human', ''))).toEqual([
      allowedHuman.id,
      deniedHuman.id,
      delegated.id,
    ])
    expect(ids(filterHistoryRecords(allRecords, 'cancelled', ''))).toEqual([
      cancelled.id,
      reviewing.id,
      orphan.id,
    ])
    expect(filterHistoryRecords(allRecords, 'bogus', '')).toEqual([])
    expect(filterHistoryRecords(null, 'all', '')).toEqual([])
    expect(filterHistoryRecords('not a list' as unknown as HistoryRecord[], 'all', '')).toEqual([])
  })

  it('searches case-insensitively across tool, call id, reasons, failure code, and outcome', () => {
    const ids = (filter: string, query: string) =>
      filterHistoryRecords(allRecords, filter, query).map((record) => record.id)
    expect(ids('all', 'BASH')).toEqual([allowedAuto.id])
    expect(ids('all', 'call-2')).toEqual([allowedHuman.id])
    expect(ids('all', 'MODIFY SOURCE')).toEqual([deniedPolicy.id])
    expect(ids('all', 'OUTSIDE SCOPE')).toEqual([deniedPolicy.id])
    expect(ids('all', 'CONSECUTIVE-DENIALS')).toEqual([delegated.id])
    expect(ids('all', 'reviewer_timeout')).toEqual([deniedPolicy.id])
    expect(ids('all', 'ALLOWED-ONCE')).toEqual([allowedAuto.id, allowedHuman.id])
    expect(ids('all', '  outside scope  ')).toEqual([deniedPolicy.id])
    expect(ids('all', 'no-such-value')).toEqual([])
    expect(ids('all', '   ')).toEqual(ids('all', ''))
  })

  it('combines group filters with search queries', () => {
    const ids = (filter: string, query: string) =>
      filterHistoryRecords(allRecords, filter, query).map((record) => record.id)
    expect(ids('denied', 'timeout')).toEqual([deniedPolicy.id])
    expect(ids('human', 'consecutive')).toEqual([delegated.id])
    expect(ids('human', 'user approved')).toEqual([allowedHuman.id])
    expect(ids('cancelled', 'CALL-6')).toEqual([cancelled.id])
    expect(ids('allowed', 'timeout')).toEqual([])
    expect(ids('human', 'bash')).toEqual([])
  })

  it('does not search arguments, session ids, or failure details and never mutates the input', () => {
    const secret = settledRecord('rejected', 'reviewer', {
      toolName: 'plain_tool',
      callId: 'CALL-X',
      approvalReason: '',
      arguments: 'ARGUMENT_SECRET',
      failureDetail: 'structured_output_invalid_json',
    })
    const list = Object.freeze([secret])
    expect(filterHistoryRecords(list, 'all', 'ARGUMENT_SECRET')).toEqual([])
    expect(filterHistoryRecords(list, 'all', 'structured_output_invalid_json')).toEqual([])
    expect(filterHistoryRecords(list, 'all', 'session-1')).toEqual([])
    expect(filterHistoryRecords(list, 'all', 'plain_tool')).toEqual([secret])

    const mutable = [...allRecords]
    const filtered = filterHistoryRecords(mutable, 'human', '')
    expect(filtered).not.toBe(mutable)
    expect(mutable).toEqual(allRecords)
  })
})

describe('history status, decider, delegation, and failure labels', () => {
  it('maps every status and outcome combination to a stable key with a tone', () => {
    expect(historyStatusKey(null)).toBe('history.status.unavailable')
    expect(historyStatusTone(null)).toBe('error')
    expect(historyStatusKey('not a record')).toBe('history.status.unavailable')

    expect(historyStatusKey({ status: 'delegated' })).toBe('history.status.delegated')
    expect(historyStatusTone({ status: 'delegated' })).toBe('warn')
    expect(historyStatusKey({ status: 'reviewing' })).toBe('history.status.reviewing')
    expect(historyStatusTone({ status: 'reviewing' })).toBe('idle')

    expect(historyStatusKey({ status: 'settled', outcome: 'allowed-once', decidedBy: 'reviewer' })).toBe(
      'history.status.allowedAuto',
    )
    expect(historyStatusTone({ status: 'settled', outcome: 'allowed-once', decidedBy: 'reviewer' })).toBe(
      'success',
    )
    expect(historyStatusKey({ status: 'settled', outcome: 'allowed-once', decidedBy: 'human' })).toBe(
      'history.status.allowedHuman',
    )
    const reviewedAllow = {
      status: 'settled',
      outcome: 'allowed-once',
      decidedBy: 'human',
      delegationReason: 'reviewer-denied',
      verdict: { decision: 'deny', reason: 'reviewer concern' },
    }
    expect(historyStatusKey(reviewedAllow)).toBe('history.status.allowedHumanReview')
    expect(historyStatusTone(reviewedAllow)).toBe('success')
    expect(historyStatusKey({ status: 'settled', outcome: 'allowed-once', decidedBy: null })).toBe(
      'history.status.allowedAuto',
    )

    expect(historyStatusKey({ status: 'settled', outcome: 'rejected', decidedBy: 'reviewer' })).toBe(
      'history.status.deniedAuto',
    )
    expect(historyStatusKey({ status: 'settled', outcome: 'rejected', decidedBy: 'system' })).toBe(
      'history.status.deniedAuto',
    )
    expect(historyStatusKey({ status: 'settled', outcome: 'rejected', decidedBy: null })).toBe(
      'history.status.deniedAuto',
    )
    expect(historyStatusKey({ status: 'settled', outcome: 'rejected', decidedBy: 'human' })).toBe(
      'history.status.deniedHuman',
    )
    expect(historyStatusTone({ status: 'settled', outcome: 'rejected', decidedBy: 'human' })).toBe('error')
    const reviewedReject = {
      status: 'settled',
      outcome: 'rejected',
      decidedBy: 'human',
      delegationReason: 'reviewer-denied',
      verdict: { decision: 'deny', reason: 'reviewer concern' },
    }
    expect(historyStatusKey(reviewedReject)).toBe('history.status.deniedHumanReview')
    expect(historyStatusTone(reviewedReject)).toBe('error')
    expect(
      historyStatusKey({
        ...reviewedReject,
        delegationReason: 'invalidated',
      }),
    ).toBe('history.status.deniedHuman')
    expect(historyStatusKey({ status: 'settled', outcome: 'rejected', decidedBy: 'failure-policy' })).toBe(
      'history.status.deniedPolicy',
    )

    expect(historyStatusKey({ status: 'settled', outcome: 'cancelled', decidedBy: 'system' })).toBe(
      'history.status.cancelled',
    )
    expect(historyStatusTone({ status: 'settled', outcome: 'cancelled', decidedBy: 'human' })).toBe('idle')
    expect(historyStatusKey({ status: 'settled', outcome: 'unavailable', decidedBy: 'system' })).toBe(
      'history.status.unavailable',
    )
    expect(historyStatusKey({ status: 'settled', outcome: null, decidedBy: null })).toBe(
      'history.status.unavailable',
    )
    expect(historyStatusKey({ status: 'settled', outcome: 'bizarre', decidedBy: 'reviewer' })).toBe(
      'history.status.unavailable',
    )
  })

  it('maps every decider and returns null when no decider applies', () => {
    expect(historyDeciderKey({ status: 'settled', decidedBy: 'reviewer' })).toBe('history.decider.reviewer')
    expect(historyDeciderKey({ status: 'settled', decidedBy: 'human' })).toBe('history.decider.human')
    expect(historyDeciderKey({ status: 'settled', decidedBy: 'failure-policy' })).toBe('history.decider.policy')
    expect(historyDeciderKey({ status: 'settled', decidedBy: 'system' })).toBe('history.decider.system')
    expect(historyDeciderKey({ status: 'delegated', decidedBy: 'human' })).toBeNull()
    expect(historyDeciderKey({ status: 'settled', decidedBy: null })).toBeNull()
    expect(historyDeciderKey({ status: 'settled', decidedBy: 'robot' })).toBeNull()
    expect(historyDeciderKey(null)).toBeNull()
  })

  it('maps all delegation reasons and falls back to the parameterized key for unknown ones', () => {
    const known: ReadonlyArray<readonly [string, string]> = [
      ['configuration-invalid', 'history.reason.configurationInvalid'],
      ['reviewer-not-configured', 'history.reason.reviewerNotConfigured'],
      ['reviewer-model-unavailable', 'history.reason.reviewerModelUnavailable'],
      ['missing-call-id', 'history.reason.missingCallId'],
      ['consecutive-denials', 'history.reason.consecutiveDenials'],
      ['evidence-unavailable', 'history.reason.evidenceUnavailable'],
      ['invalidated', 'history.reason.invalidated'],
      ['review-failed', 'history.reason.reviewFailed'],
      ['invalid-verdict', 'history.reason.invalidVerdict'],
      ['reviewer-denied', 'history.reason.reviewerDenied'],
    ]
    for (const [reason, key] of known) expect(historyDelegationKey(reason)).toBe(key)
    expect(new Set(known.map(([, key]) => key)).size).toBe(known.length)
    expect(historyDelegationKey('some-new-reason')).toBe('history.reason.fallback')
    expect(historyDelegationKey('')).toBeNull()
    expect(historyDelegationKey(null)).toBeNull()
    expect(historyDelegationKey(undefined)).toBeNull()
  })

  it('maps every persisted failure code and falls back to the unknown failure key', () => {
    const known: ReadonlyArray<readonly [string, string]> = [
      ['INVALID_VERDICT', 'history.failure.invalidVerdict'],
      ['INVALID_SETTINGS', 'history.failure.configurationInvalid'],
      ['PENDING_CALL_NOT_FOUND', 'history.failure.evidenceUnavailable'],
      ['REVIEWER_ROUND_LIMIT', 'history.failure.roundLimit'],
      ['REVIEWER_TIMEOUT', 'history.failure.timeout'],
      ['REVIEWER_FAILED', 'history.failure.reviewerFailed'],
      ['REVIEWER_MODEL_UNAVAILABLE', 'history.failure.modelUnavailable'],
      ['REVIEWER_NOT_CONFIGURED', 'history.failure.notConfigured'],
      ['EVIDENCE_UNAVAILABLE', 'history.failure.evidenceUnavailable'],
      ['CONFIGURATION_INVALID', 'history.failure.configurationInvalid'],
      ['HISTORY_UNAVAILABLE', 'history.failure.historyUnavailable'],
      ['CANCELLED', 'history.failure.cancelled'],
    ]
    for (const [code, key] of known) expect(historyFailureKey(code)).toBe(key)
    expect(new Set(known.map(([code]) => code)).size).toBe(known.length)
    expect(known.every(([, key]) => key.startsWith('history.failure.'))).toBe(true)
    expect(historyFailureKey('SOMETHING_NEW')).toBe('history.failure.unknown')
    expect(historyFailureKey('')).toBeNull()
    expect(historyFailureKey(null)).toBeNull()
    expect(historyFailureKey(undefined)).toBeNull()
  })

  it('maps every known safe failure detail emitted by core and host to an explicit locale key', () => {
    const known: ReadonlyArray<readonly [string, string]> = [
      // core/review/reviewer.ts 与 core/review/protocol.ts：结构化裁决格式纠正与失败。
      ['structured_output_not_called', 'history.failureDetail.structuredOutputNotCalled'],
      [
        'structured_output_not_called_after_retry',
        'history.failureDetail.structuredOutputNotCalledRetry',
      ],
      ['structured_output_wrong_tool', 'history.failureDetail.structuredOutputWrongTool'],
      [
        'structured_output_wrong_tool_after_retry',
        'history.failureDetail.structuredOutputWrongToolRetry',
      ],
      [
        'structured_output_plain_text_not_json',
        'history.failureDetail.structuredOutputPlainTextNotJson',
      ],
      [
        'structured_output_plain_text_not_json_after_retry',
        'history.failureDetail.structuredOutputPlainTextNotJsonRetry',
      ],
      ['structured_output_mixed_calls', 'history.failureDetail.structuredOutputMixedCalls'],
      [
        'structured_output_mixed_calls_after_retry',
        'history.failureDetail.structuredOutputMixedCallsRetry',
      ],
      ['structured_output_invalid_json', 'history.failureDetail.structuredOutputInvalidJson'],
      [
        'structured_output_invalid_json_after_retry',
        'history.failureDetail.structuredOutputInvalidJsonRetry',
      ],
      ['structured_output_schema_invalid', 'history.failureDetail.structuredOutputSchemaInvalid'],
      [
        'structured_output_schema_invalid_after_retry',
        'history.failureDetail.structuredOutputSchemaInvalidRetry',
      ],
      // core/review/reviewer.ts：提供方结束原因、流与工具执行。
      ['provider_finished_error', 'history.failureDetail.providerFinishedError'],
      ['provider_finished_aborted', 'history.failureDetail.providerFinishedAborted'],
      ['provider_finished_invalid', 'history.failureDetail.providerFinishedInvalid'],
      ['output_token_limit', 'history.failureDetail.outputTokenLimit'],
      ['stream_error', 'history.failureDetail.streamError'],
      ['tool_execution_failed', 'history.failureDetail.toolExecutionFailed'],
      ['tool_round_limit', 'history.failureDetail.toolRoundLimit'],
      // core/review/reviewer.ts：设置、路由与响应校验失败（Gate 会持久化并转人工或按策略拒绝）。
      ['settings_invalid', 'history.failureDetail.settingsInvalid'],
      ['route_resolution_failed', 'history.failureDetail.routeResolutionFailed'],
      ['route_incomplete', 'history.failureDetail.routeIncomplete'],
      ['route_verification_failed', 'history.failureDetail.routeVerificationFailed'],
      ['invalid_response', 'history.failureDetail.invalidResponse'],
      ['reviewer_timeout', 'history.failureDetail.reviewerTimeout'],
      // core/approval/gate.ts：审查返回了无法识别的裁决结果。
      ['invalid_verdict_result', 'history.failureDetail.invalidVerdictResult'],
      // host/adapters/dsh/reviewer.ts：宿主流与只读工具适配器失败。
      ['invalid_stream', 'history.failureDetail.invalidStream'],
      ['llm_stream_unavailable', 'history.failureDetail.llmStreamUnavailable'],
      ['tool_execution_unavailable', 'history.failureDetail.toolExecutionUnavailable'],
    ]
    expect(known).toHaveLength(29)
    for (const [detail, key] of known) expect(historyFailureDetailKey(detail)).toBe(key)
    expect(new Set(known.map(([, key]) => key)).size).toBe(known.length)
    for (const [, key] of known) expect(key.startsWith('history.failureDetail.')).toBe(true)
  })

  it('falls back to a visible unknown-detail key instead of hiding unrecognized safe details', () => {
    for (const unknown of ['other_detail', 'future_failure_detail', 'toString', '__proto__', 'constructor']) {
      expect(historyFailureDetailKey(unknown)).toBe('history.failureDetail.unknown')
    }
    for (const missing of ['', null, undefined, 42, {}, []]) {
      expect(historyFailureDetailKey(missing)).toBeNull()
    }
  })
})

describe('history summary and duration', () => {
  it('prefers delegation text for delegated records and falls back to the delegated status key', () => {
    const known = makeRecord({ status: 'delegated', delegationReason: 'consecutive-denials' })
    expect(historySummary(known)).toEqual({
      kind: 'delegated',
      key: 'history.reason.consecutiveDenials',
      code: null,
    })
    const unknown = makeRecord({ status: 'delegated', delegationReason: 'brand-new-reason' })
    expect(historySummary(unknown)).toEqual({
      kind: 'delegated',
      key: 'history.reason.fallback',
      code: 'brand-new-reason',
    })
    const withoutReason = makeRecord({ status: 'delegated', delegationReason: null })
    expect(historySummary(withoutReason)).toEqual({
      kind: 'delegated',
      key: 'history.status.delegated',
      code: null,
    })
    const withVerdict = makeRecord({
      status: 'delegated',
      delegationReason: 'consecutive-denials',
      verdict: { decision: 'allow', reason: 'Should not be the summary' },
    })
    expect(historySummary(withVerdict)).toEqual({
      kind: 'delegated',
      key: 'history.reason.consecutiveDenials',
      code: null,
    })
  })

  it('uses the verdict reason, then cancellation, unavailability, failure, and delegation fallbacks', () => {
    const verdictRecord = settledRecord('allowed-once', 'reviewer', {
      verdict: { decision: 'allow', reason: 'Looks safe' },
      failureCode: 'INVALID_VERDICT',
    })
    expect(historySummary(verdictRecord)).toEqual({ kind: 'verdict', text: 'Looks safe' })

    expect(historySummary(settledRecord('cancelled', 'system'))).toEqual({
      kind: 'message',
      key: 'history.reason.cancelled',
    })
    expect(historySummary(settledRecord('unavailable', 'system'))).toEqual({
      kind: 'message',
      key: 'history.reason.unavailable',
    })

    const invalid = settledRecord('rejected', 'failure-policy', {
      failureCode: 'INVALID_VERDICT',
      failureDetail: 'structured_output_invalid_json_after_retry',
    })
    expect(historySummary(invalid)).toEqual({
      kind: 'failure',
      key: 'history.failure.invalidVerdict',
      code: 'INVALID_VERDICT',
    })
    expect(historySummary(settledRecord('rejected', 'failure-policy', { failureCode: 'SOMETHING_NEW' }))).toEqual({
      kind: 'failure',
      key: 'history.failure.unknown',
      code: 'SOMETHING_NEW',
    })

    const reasonOnly = makeRecord({
      status: 'settled',
      outcome: 'unavailable',
      decidedBy: 'system',
      delegationReason: 'invalidated',
      verdict: null,
    })
    // unavailable 的结果优先于 delegationReason。
    expect(historySummary(reasonOnly)).toEqual({ kind: 'message', key: 'history.reason.unavailable' })

    const fallback = makeRecord({
      status: 'settled',
      outcome: 'rejected',
      decidedBy: 'reviewer',
      verdict: null,
      failureCode: null,
      delegationReason: 'invalidated',
    })
    expect(historySummary(fallback)).toEqual({
      kind: 'delegated',
      key: 'history.reason.invalidated',
      code: null,
    })

    expect(historySummary(settledRecord('rejected', 'reviewer'))).toBeNull()
    expect(historySummary(null)).toBeNull()
    expect(historySummary(undefined)).toBeNull()
    expect(historySummary('not a record')).toBeNull()
  })

  it('computes non-negative durations from explicit timeline values only', () => {
    expect(historyDuration(null)).toBeNull()
    expect(historyDuration(undefined)).toBeNull()
    expect(historyDuration({})).toBeNull()
    expect(historyDuration({ requestedAt: 1000 })).toBeNull()
    expect(historyDuration({ requestedAt: Number.NaN, finishedAt: 1500 })).toBeNull()
    expect(historyDuration({ requestedAt: Infinity, finishedAt: 1500 })).toBeNull()
    expect(historyDuration({ requestedAt: 1000, finishedAt: 999 })).toBeNull()
    expect(historyDuration({ requestedAt: 1000, finishedAt: 500, delegatedAt: 1500 })).toBeNull()

    expect(historyDuration({ requestedAt: 1000, finishedAt: 1000 })).toEqual({
      key: 'history.durationMs',
      params: { ms: 0 },
      ms: 0,
    })
    expect(historyDuration({ requestedAt: 1000, finishedAt: 1345 })).toEqual({
      key: 'history.durationMs',
      params: { ms: 345 },
      ms: 345,
    })
    expect(historyDuration({ requestedAt: 1000, finishedAt: 1999 })).toEqual({
      key: 'history.durationMs',
      params: { ms: 999 },
      ms: 999,
    })
    expect(historyDuration({ requestedAt: 1000, finishedAt: 2000 })).toEqual({
      key: 'history.durationSec',
      params: { s: '1.0' },
      ms: 1000,
    })
    expect(historyDuration({ requestedAt: 1000, finishedAt: 2500 })).toEqual({
      key: 'history.durationSec',
      params: { s: '1.5' },
      ms: 1500,
    })
    expect(historyDuration({ requestedAt: 1000, finishedAt: 10999 })).toEqual({
      key: 'history.durationSec',
      params: { s: '10.0' },
      ms: 9999,
    })
    expect(historyDuration({ requestedAt: 1000, finishedAt: 11000 })).toEqual({
      key: 'history.durationSec',
      params: { s: '10' },
      ms: 10000,
    })
    expect(historyDuration({ requestedAt: 1000, finishedAt: 13345 })).toEqual({
      key: 'history.durationSec',
      params: { s: '12' },
      ms: 12345,
    })
    expect(historyDuration({ requestedAt: 1000, delegatedAt: 3000 })).toEqual({
      key: 'history.durationSec',
      params: { s: '2.0' },
      ms: 2000,
    })
    expect(
      historyDuration({ requestedAt: 1000, delegatedAt: 5000, finishedAt: 1500 }),
    ).toEqual({
      key: 'history.durationMs',
      params: { ms: 500 },
      ms: 500,
    })
    expect(
      historyDuration({ requestedAt: 1000, delegatedAt: 1500, finishedAt: Number.NaN }),
    ).toEqual({
      key: 'history.durationMs',
      params: { ms: 500 },
      ms: 500,
    })
    expect(
      historyDuration({ requestedAt: 1000, delegatedAt: 1500, finishedAt: Infinity }),
    ).toEqual({
      key: 'history.durationMs',
      params: { ms: 500 },
      ms: 500,
    })
    for (const times of [
      { requestedAt: 1000, finishedAt: 1000 },
      { requestedAt: 1000, finishedAt: 2345 },
      { requestedAt: 1000, delegatedAt: 9876 },
    ]) {
      const duration = historyDuration(times)
      expect(duration?.ms).toBeGreaterThanOrEqual(0)
    }
  })
})

describe('usage domain model', () => {
  it('lists only reported counters in canonical field order with stable keys', () => {
    expect(
      historyUsageFields({
        inputTokens: 100,
        outputTokens: 20,
        totalTokens: 120,
        cacheReadTokens: 0,
        bogus: 999,
        reasoningTokens: -1,
      }),
    ).toEqual([
      { key: 'history.usage.input', value: 100 },
      { key: 'history.usage.output', value: 20 },
      { key: 'history.usage.total', value: 120 },
      { key: 'history.usage.cacheRead', value: 0 },
    ])

    expect(
      historyUsageFields({
        reasoningTokens: 8,
        cacheWriteTokens: 0,
        cacheReadTokens: 30,
        totalTokens: 120,
        outputTokens: 20,
        inputTokens: 100,
      }),
    ).toEqual([
      { key: 'history.usage.input', value: 100 },
      { key: 'history.usage.output', value: 20 },
      { key: 'history.usage.total', value: 120 },
      { key: 'history.usage.cacheRead', value: 30 },
      { key: 'history.usage.cacheWrite', value: 0 },
      { key: 'history.usage.reasoning', value: 8 },
    ])
  })

  it('omits missing, invalid, and non-reported usage instead of showing zero', () => {
    expect(historyUsageFields({ outputTokens: 2 })).toEqual([
      { key: 'history.usage.output', value: 2 },
    ])
    expect(historyUsageFields({})).toEqual([])
    expect(historyUsageFields(null)).toEqual([])
    expect(historyUsageFields(undefined)).toEqual([])
    expect(historyUsageFields('usage')).toEqual([])
    expect(historyUsageFields([1, 2])).toEqual([])
    expect(
      historyUsageFields({
        inputTokens: 1.5,
        outputTokens: '20',
        totalTokens: Number.NaN,
        cacheReadTokens: Infinity,
        cacheWriteTokens: -1,
        reasoningTokens: null,
      }),
    ).toEqual([])
    expect(historyUsageFields({ inputTokens: -0 })).toEqual([{ key: 'history.usage.input', value: 0 }])
    expect(historyUsageFields({ inputTokens: 0 })).toEqual([{ key: 'history.usage.input', value: 0 }])
  })

  it('lists only rounds with reported usage and keeps the original request numbering', () => {
    const rounds = historyUsageRounds({
      rounds: [
        { request: 1, inputTokens: 100, outputTokens: 20 },
        { bogus: true },
        { inputTokens: 40, outputTokens: 5 },
        null,
        { request: 0, cacheReadTokens: 7 },
        { request: '2', totalTokens: 10, reasoningTokens: 3 },
      ],
    })
    expect(rounds.map((entry) => ({ request: entry.request, keys: entry.fields.map((field) => field.key) }))).toEqual([
      { request: 1, keys: ['history.usage.input', 'history.usage.output'] },
      { request: 3, keys: ['history.usage.input', 'history.usage.output'] },
      { request: 5, keys: ['history.usage.cacheRead'] },
      { request: 6, keys: ['history.usage.total', 'history.usage.reasoning'] },
    ])
    expect(rounds[0]?.usage).toMatchObject({
      requests: 1,
      reported: 1,
      missing: 0,
      hasData: true,
      uncachedInputTokens: 100,
      outputTokens: 20,
      totalTokens: 120,
    })
    expect(rounds[1]?.usage.totalTokens).toBe(45)
    expect(rounds[2]?.usage).toMatchObject({
      uncachedInputTokens: 0,
      cacheReadTokens: 7,
      cacheWriteTokens: 0,
      outputTokens: 0,
      totalTokens: 7,
      cacheHitPercent: '100',
    })
    expect(rounds[3]?.usage).toMatchObject({
      uncachedInputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      hasData: true,
      cacheHitPercent: null,
    })
  })

  it('derives per-round totals and cache hit from that round only', () => {
    const rounds = historyUsageRounds({
      rounds: [{ request: 1, inputTokens: 100, cacheReadTokens: 30, outputTokens: 20 }],
    })
    expect(rounds).toHaveLength(1)
    expect(rounds[0]?.fields).toEqual([
      { key: 'history.usage.input', value: 100 },
      { key: 'history.usage.output', value: 20 },
      { key: 'history.usage.cacheRead', value: 30 },
    ])
    expect(rounds[0]?.usage).toEqual({
      uncachedInputTokens: 100,
      cacheReadTokens: 30,
      cacheWriteTokens: 0,
      outputTokens: 20,
      totalTokens: 150,
      requests: 1,
      reported: 1,
      missing: 0,
      hasData: true,
      cacheHitPercent: '23',
    })
    const outputOnly = historyUsageRounds({ rounds: [{ request: 2, outputTokens: 5 }] })
    expect(outputOnly[0]?.usage).toMatchObject({
      totalTokens: 5,
      hasData: true,
      cacheHitPercent: null,
    })
  })

  it('returns no rounds for missing or unusable usage', () => {
    expect(historyUsageRounds(null)).toEqual([])
    expect(historyUsageRounds(undefined)).toEqual([])
    expect(historyUsageRounds({})).toEqual([])
    expect(historyUsageRounds({ rounds: 'nope' })).toEqual([])
    expect(historyUsageRounds({ rounds: [null, { bogus: true }, { inputTokens: -1 }] })).toEqual([])
  })

  it('aggregates session usage from records, including unreported requests, without inventing counters', () => {
    const records = [
      {
        usage: {
          requests: 2,
          reported: 2,
          missing: 0,
          inputTokens: 100,
          cacheReadTokens: 30,
          cacheWriteTokens: 10,
          outputTokens: 20,
        },
      },
      { usage: { requests: 1, reported: 1, missing: 0, inputTokens: 200, cacheReadTokens: 170, outputTokens: 30 } },
      { usage: { requests: 1, reported: 1, missing: 0, inputTokens: 0, outputTokens: 0 } },
      { usage: { requests: 1, reported: 0, missing: 1 } },
      { usage: null },
      {},
      null,
    ]
    expect(historySessionUsage(records)).toEqual({
      uncachedInputTokens: 300,
      cacheReadTokens: 200,
      cacheWriteTokens: 10,
      outputTokens: 50,
      totalTokens: 560,
      requests: 5,
      reported: 4,
      missing: 1,
      hasData: true,
      cacheHitPercent: '39',
    })
  })

  it('returns zeroed aggregates with no cache hit for empty or unreported records', () => {
    const empty = {
      uncachedInputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      requests: 0,
      reported: 0,
      missing: 0,
      hasData: false,
      cacheHitPercent: null,
    }
    expect(historySessionUsage([])).toEqual(empty)
    expect(historySessionUsage(null)).toEqual(empty)
    expect(historySessionUsage(undefined)).toEqual(empty)
    expect(historySessionUsage('not a list')).toEqual(empty)
    expect(historySessionUsage([{ usage: null }, {}, { usage: 'bad' }])).toEqual(empty)

    const unreported = historySessionUsage([
      { usage: { requests: 1, reported: 0, missing: 1, inputTokens: 100, outputTokens: 20 } },
    ])
    expect(unreported).toEqual({
      ...empty,
      requests: 1,
      missing: 1,
    })
    const zeroOnly = historySessionUsage([
      { usage: { requests: 1, reported: 1, missing: 0, inputTokens: 0, outputTokens: 0 } },
    ])
    expect(zeroOnly).toMatchObject({ hasData: true, totalTokens: 0, cacheHitPercent: null })
  })

  it('computes total tokens as uncached input + cache read + cache write + output', () => {
    const usage = historySessionUsage([
      {
        usage: {
          requests: 1,
          reported: 1,
          missing: 0,
          inputTokens: 10,
          outputTokens: 5,
          cacheReadTokens: 3,
          cacheWriteTokens: 2,
          reasoningTokens: 4,
          totalTokens: 9999,
        },
      },
    ])
    expect(usage.uncachedInputTokens).toBe(10)
    expect(usage.cacheReadTokens).toBe(3)
    expect(usage.cacheWriteTokens).toBe(2)
    expect(usage.outputTokens).toBe(5)
    expect(usage.totalTokens).toBe(20)
    expect(usage.cacheHitPercent).toBe('20')
  })

  it('fills request/report counts and derives missing when usage reports only input and output', () => {
    const derived = historySessionUsage([{ usage: { inputTokens: 10, outputTokens: 5 } }])
    expect(derived).toMatchObject({ requests: 1, reported: 1, missing: 0, totalTokens: 15, hasData: true })
    const partial = historySessionUsage([
      { usage: { requests: 3, reported: 1, inputTokens: 10, outputTokens: 5 } },
    ])
    expect(partial).toMatchObject({ requests: 3, reported: 1, missing: 2, totalTokens: 15 })
    const invalidCounts = historySessionUsage([
      { usage: { requests: 3.5, reported: 1.5, missing: 2, inputTokens: 10, outputTokens: 5 } },
    ])
    expect(invalidCounts).toMatchObject({ requests: 1, reported: 1, missing: 2 })
  })

  it('uses uncached input + cache read + cache write as the cache-hit denominator', () => {
    const cacheReadOnly = historySessionUsage([
      { usage: { requests: 1, reported: 1, missing: 0, inputTokens: 100, cacheReadTokens: 30 } },
    ])
    expect(cacheReadOnly.cacheHitPercent).toBe('23')
    const noCache = historySessionUsage([
      { usage: { requests: 1, reported: 1, missing: 0, inputTokens: 100, outputTokens: 5 } },
    ])
    expect(noCache.cacheHitPercent).toBe('0')
    const allCached = historySessionUsage([
      { usage: { requests: 1, reported: 1, missing: 0, cacheReadTokens: 100 } },
    ])
    expect(allCached.cacheHitPercent).toBe('100')
    const nearFull = historySessionUsage([
      { usage: { requests: 1, reported: 1, missing: 0, inputTokens: 1, cacheReadTokens: 9999 } },
    ])
    expect(nearFull.cacheHitPercent).toBe('99.99')
    const nearFullWide = historySessionUsage([
      { usage: { requests: 1, reported: 1, missing: 0, inputTokens: 1, cacheReadTokens: 99999 } },
    ])
    expect(nearFullWide.cacheHitPercent).toBe('99.999')
  })
})

describe('usage formatting', () => {
  it('formats compact token counts with fixed examples', () => {
    expect(formatCompactTokens(0)).toBe('0')
    expect(formatCompactTokens(517)).toBe('517')
    expect(formatCompactTokens(999)).toBe('999')
    expect(formatCompactTokens(1000)).toBe('1K')
    expect(formatCompactTokens(1200)).toBe('1.2K')
    expect(formatCompactTokens(1250)).toBe('1.3K')
    expect(formatCompactTokens(12_200)).toBe('12.2K')
    expect(formatCompactTokens(99_950)).toBe('100K')
    expect(formatCompactTokens(100_000)).toBe('100K')
    expect(formatCompactTokens(517_000)).toBe('517K')
    expect(formatCompactTokens(999_000)).toBe('999K')
    expect(formatCompactTokens(1_000_000)).toBe('1M')
    expect(formatCompactTokens(1_234_567)).toBe('1.2M')
    expect(formatCompactTokens(12_345_678)).toBe('12.3M')
    expect(formatCompactTokens(262_400_000)).toBe('262M')
    expect(formatCompactTokens(-1)).toBe('0')
    expect(formatCompactTokens(Number.NaN)).toBe('0')
    expect(formatCompactTokens(Infinity)).toBe('0')
  })

  it('formats exact token counts with thousands separators', () => {
    expect(formatExactTokens(0)).toBe('0')
    expect(formatExactTokens(517)).toBe('517')
    expect(formatExactTokens(999)).toBe('999')
    expect(formatExactTokens(1000)).toBe('1,000')
    expect(formatExactTokens(12_345)).toBe('12,345')
    expect(formatExactTokens(273_525_713)).toBe('273,525,713')
    expect(formatExactTokens(1234.6)).toBe('1,235')
    expect(formatExactTokens(-1)).toBe('0')
    expect(formatExactTokens(Number.NaN)).toBe('0')
    expect(formatExactTokens(Infinity)).toBe('0')
  })

  it('formats cache hit percentages with precise rounding and no misleading 100%', () => {
    expect(formatCacheHitPercent(30, 100)).toBe('30')
    expect(formatCacheHitPercent(10_000, 10_000)).toBe('100')
    expect(formatCacheHitPercent(10_001, 10_000)).toBe('100')
    expect(formatCacheHitPercent(9_999, 10_000)).toBe('99.99')
    expect(formatCacheHitPercent(99_999, 100_000)).toBe('99.999')
    expect(formatCacheHitPercent(9_995, 10_000)).toBe('99.95')
    expect(formatCacheHitPercent(9_994, 10_000)).toBe('99.9')
    expect(formatCacheHitPercent(0, 100)).toBe('0')
    expect(formatCacheHitPercent(1, 200)).toBe('1')
    expect(formatCacheHitPercent(1, 201)).toBe('0')
    expect(formatCacheHitPercent(3, 8)).toBe('38')
    expect(formatCacheHitPercent(5, 8)).toBe('63')
    expect(formatCacheHitPercent(499, 1000)).toBe('50')
    expect(formatCacheHitPercent(0, 0)).toBeNull()
    expect(formatCacheHitPercent(100, 0)).toBeNull()
    expect(formatCacheHitPercent(100, -1)).toBeNull()
    expect(formatCacheHitPercent(-1, 100)).toBeNull()
    expect(formatCacheHitPercent(Number.NaN, 100)).toBeNull()
    expect(formatCacheHitPercent(10, Number.NaN)).toBeNull()
    expect(formatCacheHitPercent(Infinity, 100)).toBeNull()
    expect(formatCacheHitPercent(10, Infinity)).toBeNull()
  })
})
