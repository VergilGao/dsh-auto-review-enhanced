import { describe, expect, it } from 'vitest'
import {
  buildConfigSchema,
  readHistoryLimitFromConfig,
  readSettingsSource,
} from '../../src/host/adapters/dsh/config'
import {
  WORKSPACE_PRESET_SPEC,
  createWorkspacePresetSpec,
  currentPreset,
  registerWorkspacePreset,
} from '../../src/host/adapters/dsh/permissions'
import { getService, toLoggerPort } from '../../src/host/adapters/dsh/runtime'
import { PRESET_KEY } from '../../src/shared/identity'
import {
  DEFAULTS,
  SETTINGS_FIELDS,
  SETTINGS_LIMITS,
  validateHistoryLimit,
  validateSettings,
  type Settings,
} from '../../src/shared/settings'

interface ValidatedConfig {
  issues?: unknown
  value?: Record<string, { get(): unknown }>
}

interface ConfigSchema {
  type: string
  dict: Record<string, unknown>
  '~standard': {
    vendor: string
    validate(value: unknown): ValidatedConfig
  }
}
describe('getService', () => {
  it('prefers ctx.get(name) and binds the context getter', () => {
    const service = { name: 'approval' }
    const ctx = {
      get(name: string) {
        expect(this).toBe(ctx)
        return name === 'approval' ? service : undefined
      },
    }
    expect(getService(ctx, 'approval')).toBe(service)
    expect(getService(ctx, 'missing')).toBeUndefined()
  })

  it('falls back to property access when ctx.get returns undefined or throws', () => {
    const service = { name: 'llm' }
    const fallback = {
      get() {
        return undefined
      },
      llm: service,
    }
    const throwing = {
      get() {
        throw new Error('service getter exploded')
      },
      llm: service,
    }
    expect(getService(fallback, 'llm')).toBe(service)
    expect(getService(throwing, 'llm')).toBe(service)
  })

  it('returns undefined for missing services, non-callable getters, and hostile objects', () => {
    const throwingProperty = Object.defineProperty({}, 'tools', {
      get() {
        throw new Error('property exploded')
      },
    })
    expect(getService({ tools: {} }, 'tools')).toEqual({})
    expect(getService({ get: 'not-a-function', tools: {} }, 'tools')).toEqual({})
    expect(getService({}, 'missing')).toBeUndefined()
    expect(getService(throwingProperty, 'tools')).toBeUndefined()
    expect(getService(null, 'tools')).toBeUndefined()
    expect(getService(undefined, 'tools')).toBeUndefined()
    expect(getService('not-a-context', 'tools')).toBeUndefined()
  })
})

describe('toLoggerPort', () => {
  it('binds logger methods and forwards messages for all four levels', () => {
    const calls: string[] = []
    const logger = {
      marker: 'host-logger',
      debug(message: string) {
        calls.push(`debug:${this.marker}:${message}`)
      },
      info(message: string) {
        calls.push(`info:${this.marker}:${message}`)
      },
      warn(message: string) {
        calls.push(`warn:${this.marker}:${message}`)
      },
      error(message: string) {
        calls.push(`error:${this.marker}:${message}`)
      },
    }
    const port = toLoggerPort(logger)
    port.debug?.('d')
    port.info?.('i')
    port.warn?.('w')
    port.error?.('e')
    expect(calls).toEqual([
      'debug:host-logger:d',
      'info:host-logger:i',
      'warn:host-logger:w',
      'error:host-logger:e',
    ])
  })

  it('never lets logger failures or missing loggers escape', async () => {
    const throwing = {
      debug() {
        throw new Error('debug failed')
      },
      info() {
        throw new Error('info failed')
      },
      warn() {
        return Promise.reject(new Error('warn failed asynchronously'))
      },
      error() {
        throw new Error('error failed')
      },
    }
    const port = toLoggerPort(throwing)
    expect(() => {
      port.debug?.('d')
      port.info?.('i')
      port.warn?.('w')
      port.error?.('e')
    }).not.toThrow()
    await Promise.resolve()
    await Promise.resolve()

    for (const empty of [undefined, null, 0, 'logger', {}]) {
      const emptyPort = toLoggerPort(empty)
      expect(() => {
        emptyPort.debug?.('d')
        emptyPort.info?.('i')
        emptyPort.warn?.('w')
        emptyPort.error?.('e')
      }).not.toThrow()
    }

    const hostile = Object.defineProperty({}, 'info', {
      get() {
        throw new Error('logger property exploded')
      },
    })
    const hostilePort = toLoggerPort(hostile)
    expect(() => hostilePort.info?.('hello')).not.toThrow()
  })
})

describe('buildConfigSchema', () => {
  const numericFields = Object.keys(SETTINGS_LIMITS) as (keyof typeof SETTINGS_LIMITS)[]
  const unionFields = {
    reviewerRouteMode: ['specific', 'follow'],
    reviewerReasonLanguage: ['auto', 'zh', 'en'],
    failurePolicy: ['ask-human', 'deny'],
    reviewerDenyPolicy: ['deny', 'ask-human'],
  } as const
  it('declares all 14 fields in canonical order with defaults and bounds through real Schemastery', () => {
    const schema = buildConfigSchema() as ConfigSchema
    expect(schema['~standard'].vendor).toBe('schemastery')
    expect(schema.type).toBe('object')
    expect(Object.keys(schema.dict)).toEqual([...SETTINGS_FIELDS])
    expect(Object.keys(schema.dict)).toHaveLength(14)

    const defaults = schema['~standard'].validate({})
    expect(defaults.issues).toBeUndefined()
    for (const field of SETTINGS_FIELDS) {
      expect(defaults.value?.[field]?.get(), field).toEqual(DEFAULTS[field])
    }
    expect(readSettingsSource(defaults.value).read()).toEqual(DEFAULTS)

    for (const field of numericFields) {
      const limit = SETTINGS_LIMITS[field]
      expect(schema['~standard'].validate({ [field]: limit.min }).issues, field).toBeUndefined()
      expect(schema['~standard'].validate({ [field]: limit.max }).issues, field).toBeUndefined()
      expect(schema['~standard'].validate({ [field]: limit.min - 1 }).issues, field).toBeDefined()
      expect(schema['~standard'].validate({ [field]: limit.max + 1 }).issues, field).toBeDefined()
      expect(schema['~standard'].validate({ [field]: limit.min + 0.5 }).issues, field).toBeDefined()
    }

    for (const [field, allowed] of Object.entries(unionFields)) {
      for (const value of allowed) {
        const result = schema['~standard'].validate({ [field]: value })
        expect(result.issues, `${field}=${value}`).toBeUndefined()
        expect(result.value?.[field]?.get(), `${field}=${value}`).toBe(value)
      }
      expect(schema['~standard'].validate({ [field]: 'invalid' }).issues, field).toBeDefined()
    }
  })

  it('publishes shared volatile defaults and accepts explicit runtime overrides', () => {
    const schema = buildConfigSchema() as ConfigSchema
    const validated = schema['~standard'].validate({
      recentUserMessages: 3,
      reviewerMaxRounds: 12,
      historyLimit: 64,
      failurePolicy: 'deny',
      reviewerDenyPolicy: 'ask-human',
    })
    expect(validated.issues).toBeUndefined()
    expect(validated.value?.recentUserMessages?.get()).toBe(3)
    expect(validated.value?.reviewerMaxRounds?.get()).toBe(12)
    expect(validated.value?.historyLimit?.get()).toBe(64)
    expect(validated.value?.failurePolicy?.get()).toBe('deny')
    expect(validated.value?.reviewerDenyPolicy?.get()).toBe('ask-human')
    expect(DEFAULTS.recentUserMessages).toBe(6)
    expect(DEFAULTS.reviewerMaxRounds).toBe(8)
    expect(DEFAULTS.historyLimit).toBe(256)
    expect(DEFAULTS.failurePolicy).toBe('ask-human')
    expect(DEFAULTS.reviewerDenyPolicy).toBe('deny')
  })
})

describe('readSettingsSource', () => {
  it('unwraps field refs on every read, trims text, and returns fresh validated snapshots', () => {
    const base: Settings = {
      ...DEFAULTS,
      recentUserMessages: 2,
      recentToolCalls: 3,
      maxUserMessageChars: 500,
      maxToolCallSummaryChars: 150,
      reviewerProvider: '  provider-a  ',
      reviewerModel: '\tmodel-b\n',
      reviewerReasoningEffort: '  high  ',
      reviewerRouteMode: 'follow',
      reviewerReasonLanguage: 'zh',
      reviewerMaxRounds: 4,
      reviewerTimeoutMs: 12000,
      historyLimit: 50,
      failurePolicy: 'deny',
      reviewerDenyPolicy: 'ask-human',
    }
    const refs: Record<string, { value: unknown; get(): unknown }> = {}
    const config: Record<string, unknown> = {}
    const reads: string[] = []
    for (const field of SETTINGS_FIELDS) {
      const ref = {
        value: base[field] as unknown,
        get() {
          reads.push(field)
          return this.value
        },
      }
      refs[field] = ref
      config[field] = ref
    }

    const source = readSettingsSource(config)
    const first = source.read()
    expect(first).toEqual(validateSettings(base))
    expect(first.reviewerProvider).toBe('provider-a')
    expect(first.reviewerModel).toBe('model-b')
    expect(first.reviewerReasoningEffort).toBe('high')
    expect(Object.keys(first)).toEqual([...SETTINGS_FIELDS])
    expect(reads).toHaveLength(14)

    if (refs.recentUserMessages !== undefined) refs.recentUserMessages.value = 7
    if (refs.reviewerProvider !== undefined) refs.reviewerProvider.value = ' provider-c '
    if (refs.reviewerModel !== undefined) refs.reviewerModel.value = ' model-d '
    if (refs.failurePolicy !== undefined) refs.failurePolicy.value = 'ask-human'
    if (refs.reviewerDenyPolicy !== undefined) refs.reviewerDenyPolicy.value = 'deny'

    const second = source.read()
    expect(second).not.toBe(first)
    expect(second.recentUserMessages).toBe(7)
    expect(second.reviewerProvider).toBe('provider-c')
    expect(second.reviewerModel).toBe('model-d')
    expect(second.failurePolicy).toBe('ask-human')
    expect(second.reviewerDenyPolicy).toBe('deny')
    expect(first.recentUserMessages).toBe(2)
    expect(first.failurePolicy).toBe('deny')
    expect(first.reviewerDenyPolicy).toBe('ask-human')
  })

  it('treats absent and null configuration as defaults while accepting raw values', () => {
    expect(readSettingsSource(undefined).read()).toEqual(DEFAULTS)
    expect(readSettingsSource(null).read()).toEqual(DEFAULTS)
    expect(readSettingsSource({}).read()).toEqual(DEFAULTS)
    expect(
      readSettingsSource({
        recentUserMessages: 0,
        reviewerProvider: ' raw-provider ',
        reviewerModel: ' raw-model ',
        historyLimit: 5000,
      }).read(),
    ).toEqual(
      validateSettings({
        recentUserMessages: 0,
        reviewerProvider: ' raw-provider ',
        reviewerModel: ' raw-model ',
        historyLimit: 5000,
      }),
    )
  })

  it('throws from read for malformed configs, bad field values, and failing refs', () => {
    for (const malformed of [[], 'settings', 7, true, () => ({})]) {
      expect(() => readSettingsSource(malformed).read()).toThrow(TypeError)
      expect(() => readSettingsSource(malformed).read()).toThrow(/must be an object/)
    }
    expect(() =>
      readSettingsSource({ recentUserMessages: { get: () => 2.5 } }).read(),
    ).toThrow(/recentUserMessages/)
    expect(() =>
      readSettingsSource({ reviewerProvider: { get: () => 'only-provider' } }).read(),
    ).toThrow(/reviewerProvider and reviewerModel/)
    expect(() =>
      readSettingsSource({
        historyLimit: {
          get() {
            throw new Error('ref failed')
          },
        },
      }).read(),
    ).toThrow('ref failed')
  })
})

describe('readHistoryLimitFromConfig', () => {
  it('returns valid raw and referenced limits and tracks ref changes', () => {
    expect(readHistoryLimitFromConfig({ historyLimit: 1 })).toBe(1)
    expect(readHistoryLimitFromConfig({ historyLimit: 256 })).toBe(256)
    expect(readHistoryLimitFromConfig({ historyLimit: 5000 })).toBe(5000)

    let current: unknown = 42
    const config = {
      historyLimit: {
        get() {
          return current
        },
      },
    }
    expect(readHistoryLimitFromConfig(config)).toBe(42)
    current = 5000
    expect(readHistoryLimitFromConfig(config)).toBe(5000)
  })

  it('falls back to 256 for absent, malformed, out-of-range, and throwing values', () => {
    const fallback = 256
    expect(validateHistoryLimit(undefined)).toBe(fallback)
    expect(readHistoryLimitFromConfig(undefined)).toBe(fallback)
    expect(readHistoryLimitFromConfig(null)).toBe(fallback)
    expect(readHistoryLimitFromConfig([])).toBe(fallback)
    expect(readHistoryLimitFromConfig('settings')).toBe(fallback)
    expect(readHistoryLimitFromConfig({})).toBe(fallback)
    expect(readHistoryLimitFromConfig({ historyLimit: undefined })).toBe(fallback)
    expect(readHistoryLimitFromConfig({ historyLimit: null })).toBe(fallback)
    expect(readHistoryLimitFromConfig({ historyLimit: 0 })).toBe(fallback)
    expect(readHistoryLimitFromConfig({ historyLimit: 5001 })).toBe(fallback)
    expect(readHistoryLimitFromConfig({ historyLimit: 2.5 })).toBe(fallback)
    expect(readHistoryLimitFromConfig({ historyLimit: '300' })).toBe(fallback)
    expect(readHistoryLimitFromConfig({ historyLimit: { get: () => 'bad' } })).toBe(fallback)
    expect(
      readHistoryLimitFromConfig({
        historyLimit: {
          get() {
            throw new Error('broken ref')
          },
        },
      }),
    ).toBe(fallback)
    expect(
      readHistoryLimitFromConfig(
        Object.defineProperty({}, 'historyLimit', {
          get() {
            throw new Error('broken property')
          },
        }),
      ),
    ).toBe(fallback)
  })
})

describe('permission preset spec', () => {
  it('describes only the plugin-owned workspace preset and freezes every returned spec', () => {
    const expected = {
      sandbox: 'workspace-write',
      approval: 'ask',
      name: 'Auto review (workspace)',
      description:
        'Use the native workspace sandbox and review approval requests with the configured independent read-only reviewer.',
    }
    expect(WORKSPACE_PRESET_SPEC).toEqual(expected)
    expect(Object.isFrozen(WORKSPACE_PRESET_SPEC)).toBe(true)

    const first = createWorkspacePresetSpec()
    const second = createWorkspacePresetSpec()
    expect(first).toEqual(expected)
    expect(first).not.toBe(second)
    expect(first).not.toBe(WORKSPACE_PRESET_SPEC)
    expect(Object.isFrozen(first)).toBe(true)
    expect(Object.isFrozen(second)).toBe(true)
  })
})

describe('registerWorkspacePreset', () => {
  function setup() {
    const native = {
      'read-only': { sandbox: 'read-only', approval: 'ask' },
      'workspace-write': { sandbox: 'workspace-write', approval: 'ask' },
      'danger-full-access': { sandbox: 'danger-full-access', approval: 'never' },
    }
    const presets: Record<string, unknown> = { ...native }
    let notifications = 0
    const service = {
      presets,
      emitCatalogChanged() {
        notifications += 1
      },
    }
    return {
      native,
      presets,
      service,
      notifications: () => notifications,
    }
  }

  it('adds only the plugin key, notifies once, and removes only the same spec on cleanup', () => {
    const harness = setup()
    const originalKeys = Object.keys(harness.presets)
    const spec = createWorkspacePresetSpec()

    const dispose = registerWorkspacePreset(harness.service, PRESET_KEY, spec)

    expect(harness.presets[PRESET_KEY]).toBe(spec)
    expect(Object.keys(harness.presets)).toEqual([...originalKeys, PRESET_KEY])
    for (const [key, value] of Object.entries(harness.native)) {
      expect(harness.presets[key]).toBe(value)
    }
    expect(harness.notifications()).toBe(1)

    dispose()
    expect(Object.hasOwn(harness.presets, PRESET_KEY)).toBe(false)
    expect(Object.keys(harness.presets)).toEqual(originalKeys)
    for (const [key, value] of Object.entries(harness.native)) {
      expect(harness.presets[key]).toBe(value)
    }
    expect(harness.notifications()).toBe(2)

    dispose()
    expect(harness.notifications()).toBe(2)
  })

  it('leaves a replaced or externally removed key untouched and does not notify', () => {
    const replacedHarness = setup()
    const replacedDispose = registerWorkspacePreset(
      replacedHarness.service,
      PRESET_KEY,
      createWorkspacePresetSpec(),
    )
    const replacement = { sandbox: 'read-only', approval: 'ask' }
    replacedHarness.presets[PRESET_KEY] = replacement
    replacedDispose()
    expect(replacedHarness.presets[PRESET_KEY]).toBe(replacement)
    expect(replacedHarness.notifications()).toBe(1)
    replacedDispose()
    expect(replacedHarness.notifications()).toBe(1)

    const removedHarness = setup()
    const removedDispose = registerWorkspacePreset(
      removedHarness.service,
      PRESET_KEY,
      createWorkspacePresetSpec(),
    )
    delete removedHarness.presets[PRESET_KEY]
    removedDispose()
    expect(Object.hasOwn(removedHarness.presets, PRESET_KEY)).toBe(false)
    expect(removedHarness.notifications()).toBe(1)
  })

  it('refuses incompatible services and existing keys without mutating or notifying', () => {
    const spec = createWorkspacePresetSpec()
    const invalid = [
      null,
      undefined,
      'service',
      7,
      {},
      { presets: Object.freeze({}), emitCatalogChanged() {} },
      { presets: [], emitCatalogChanged() {} },
      { presets: {} },
      { presets: {}, emitCatalogChanged: 'not-a-function' },
    ]
    for (const service of invalid) {
      expect(() => registerWorkspacePreset(service, PRESET_KEY, spec)).toThrow(
        /unsupported permission preset service/,
      )
    }

    const harness = setup()
    const existing = { sandbox: 'read-only', approval: 'ask' }
    harness.presets[PRESET_KEY] = existing
    expect(() => registerWorkspacePreset(harness.service, PRESET_KEY, spec)).toThrow(
      /already registered/,
    )
    expect(harness.presets[PRESET_KEY]).toBe(existing)
    expect(harness.notifications()).toBe(0)
  })

  it('rolls back the inserted key if the catalog notification throws', () => {
    const presets: Record<string, unknown> = { 'read-only': { sandbox: 'read-only' } }
    const service = {
      presets,
      emitCatalogChanged() {
        throw new Error('catalog failed')
      },
    }
    expect(() =>
      registerWorkspacePreset(service, PRESET_KEY, createWorkspacePresetSpec()),
    ).toThrow('catalog failed')
    expect(Object.hasOwn(presets, PRESET_KEY)).toBe(false)
    expect(presets['read-only']).toEqual({ sandbox: 'read-only' })
  })
})

describe('currentPreset', () => {
  it('re-queries the service with the given session and preserves method binding', () => {
    const expected = { id: 'session-1' }
    const service = {
      answer: PRESET_KEY,
      calls: [] as unknown[],
      current(session: unknown) {
        this.calls.push(session)
        expect(this).toBe(service)
        return session === expected ? this.answer : undefined
      },
    }
    expect(currentPreset(service, expected)).toBe(PRESET_KEY)
    service.answer = 'workspace-write'
    expect(currentPreset(service, expected)).toBe('workspace-write')
    expect(service.calls).toEqual([expected, expected])
  })

  it('returns undefined for missing, failing, or malformed current implementations', () => {
    for (const service of [
      null,
      undefined,
      {},
      { current: 'not-a-function' },
      {
        current() {
          throw new Error('service failed')
        },
      },
      { current: () => 42 },
      { current: () => null },
    ]) {
      expect(currentPreset(service, { id: 'session' })).toBeUndefined()
    }
  })
})
