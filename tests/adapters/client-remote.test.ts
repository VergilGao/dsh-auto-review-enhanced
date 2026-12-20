import { describe, expect, it, vi } from 'vitest'
import {
  RemoteAdapterError,
  createModelCatalog,
  createPermissionClient,
} from '../../src/client/adapters/dsh/remote'
import { createSettingsFormPort } from '../../src/client/adapters/dsh/settings-form'
import type {
  FormOperation,
  PermissionCatalog,
  SettingsFormSnapshot,
} from '../../src/client/ports'
import { DEFAULTS } from '../../src/shared/settings'
import { PLUGIN_ROW_ID } from '../../src/shared/identity'

const rawPermissionCatalog = {
  options: [
    { value: 'read-only', name: 'Read only', description: 'Inspect files only', icon: 'eye' },
    { value: 'workspace-write', name: 'Workspace write' },
    { value: 'auto-review-enhanced-workspace', name: 'Auto review', description: 'Reviewed writes' },
  ],
  defaultOptions: [
    { value: 'read-only', name: 'Read only' },
    { value: 'workspace-write', name: 'Workspace write' },
  ],
  defaultPreset: 'read-only',
}

const rawModelCatalog = {
  default: { provider: 'p1', model: 'm1' },
  routableProviders: ['p1'],
  failures: [{ id: 'bad', name: 'Bad', message: 'offline' }],
  groups: [
    {
      id: 'p1',
      name: 'Provider One',
      models: [
        {
          id: 'm1',
          name: 'Model One',
          description: 'First model',
          badge: { label: 'NEW' },
          reasoning: {
            defaultEffort: 'high',
            efforts: [
              { id: 'low', name: 'Low', description: 'Cheap' },
              { id: 'high', name: 'High' },
              'balanced',
            ],
          },
        },
        { id: 'm2' },
        { id: 'm1', name: 'Duplicate' },
        { id: '   ' },
      ],
    },
    {
      id: 'p1',
      name: 'Provider One Duplicate',
      models: [{ id: 'm3', name: 'Model Three' }, { id: 'm2', name: 'Duplicate Two' }],
    },
    {
      id: 'p2',
      name: 'Provider Two',
      models: [{ id: 'm1', name: 'Same id another provider', reasoning: { efforts: [] } }],
    },
    { id: 'p3', name: 'Empty', models: [] },
    { id: '', name: 'Broken', models: [{ id: 'm9' }] },
  ],
}

function ok<T>(value: T): { ok: true; value: T } {
  return { ok: true, value }
}

function failure(code: string, message: string): { ok: false; error: { code: string; message: string } } {
  return { ok: false, error: { code, message } }
}

describe('DSH remote permission catalog adapter', () => {
  it('unwraps RemoteResult and normalizes stable option keys, labels and optional descriptions', async () => {
    const ns = {
      catalogCalls: 0,
      catalog(): unknown {
        this.catalogCalls += 1
        return Promise.resolve(ok(rawPermissionCatalog))
      },
    }
    const ctx = { remote: { permissionPresets: ns } }
    const client = createPermissionClient(ctx)

    const catalog = await client.list()

    expect(ns.catalogCalls).toBe(1)
    expect(catalog).toEqual({
      options: [
        { value: 'read-only', name: 'Read only', description: 'Inspect files only' },
        { value: 'workspace-write', name: 'Workspace write', description: null },
        {
          value: 'auto-review-enhanced-workspace',
          name: 'Auto review',
          description: 'Reviewed writes',
        },
      ],
      defaultOptions: [
        { value: 'read-only', name: 'Read only', description: null },
        { value: 'workspace-write', name: 'Workspace write', description: null },
      ],
      defaultPreset: 'read-only',
    } satisfies PermissionCatalog)
    expect(Object.isFrozen(catalog)).toBe(false)
    expect(catalog.options[0]?.value).toBe('read-only')
  })

  it('accepts direct unwrapped payloads and reports remote error results as displayable errors', async () => {
    const direct = createPermissionClient({
      remote: {
        permissionPresets: {
          catalog: () => ({
            options: [{ value: 'only', name: 'Only' }],
          }),
        },
      },
    })
    const directCatalog = await direct.list()
    expect(directCatalog.options).toEqual([{ value: 'only', name: 'Only', description: null }])
    expect(directCatalog.defaultOptions).toEqual([])
    expect(directCatalog.defaultPreset).toBe('')

    const denied = createPermissionClient({
      remote: {
        permissionPresets: {
          catalog: () => Promise.resolve(failure('permission/denied', 'catalog is hidden')),
        },
      },
    })
    const rejected = denied.list()
    await expect(rejected).rejects.toBeInstanceOf(Error)
    await expect(rejected).rejects.toBeInstanceOf(RemoteAdapterError)
    await expect(rejected).rejects.toMatchObject({
      code: 'permission/denied',
      message: expect.stringContaining('catalog is hidden'),
    })
  })

  it('turns missing services, missing methods, transport throws and malformed payloads into rejected errors', async () => {
    const missingService = createPermissionClient({})
    await expect(missingService.list()).rejects.toMatchObject({
      code: 'unavailable',
      message: expect.stringContaining('permissionPresets.catalog'),
    })

    const missingNamespace = createPermissionClient({ remote: {} })
    await expect(missingNamespace.list()).rejects.toBeInstanceOf(RemoteAdapterError)
    await expect(missingNamespace.list()).rejects.toMatchObject({ code: 'unavailable' })

    const missingMethod = createPermissionClient({
      remote: { permissionPresets: {} },
    })
    await expect(missingMethod.list()).rejects.toMatchObject({ code: 'unavailable' })

    const synchronousThrow = createPermissionClient({
      remote: {
        permissionPresets: {
          catalog(): unknown {
            throw new TypeError('socket closed')
          },
        },
      },
    })
    await expect(synchronousThrow.list()).rejects.toMatchObject({
      code: 'transport',
      message: expect.stringContaining('socket closed'),
    })

    const asynchronousThrow = createPermissionClient({
      remote: {
        permissionPresets: {
          catalog: () => Promise.reject(new Error('gateway unavailable')),
        },
      },
    })
    await expect(asynchronousThrow.list()).rejects.toMatchObject({
      code: 'transport',
      message: expect.stringContaining('gateway unavailable'),
    })

    const malformed = createPermissionClient({
      remote: {
        permissionPresets: {
          catalog: () => Promise.resolve(ok({ options: 'not-an-array' })),
        },
      },
    })
    await expect(malformed.list()).rejects.toMatchObject({
      code: 'invalid-response',
      message: expect.stringContaining('permissionPresets.catalog'),
    })
  })

  it('setPreset calls permissionPresets.set with the request object and surfaces remote failures', async () => {
    const calls: Array<{ receiver: unknown; argument: unknown }> = []
    const ns = {
      set(argument: unknown): unknown {
        calls.push({ receiver: ns, argument })
        return Promise.resolve(ok({ currentValue: 'auto-review-enhanced-workspace' }))
      },
    }
    const client = createPermissionClient({ remote: { permissionPresets: ns } })

    await expect(
      client.setPreset('session-1', 'auto-review-enhanced-workspace'),
    ).resolves.toBeUndefined()
    expect(calls).toEqual([
      {
        receiver: ns,
        argument: { sessionId: 'session-1', preset: 'auto-review-enhanced-workspace' },
      },
    ])

    const refused = createPermissionClient({
      remote: {
        permissionPresets: {
          set: () => Promise.resolve(failure('permission/unknown-preset', 'unknown preset')),
        },
      },
    })
    await expect(refused.setPreset('s', 'missing')).rejects.toMatchObject({
      code: 'permission/unknown-preset',
      message: expect.stringContaining('unknown preset'),
    })

    const missing = createPermissionClient({
      remote: { permissionPresets: { catalog: () => ok(rawPermissionCatalog) } },
    })
    await expect(missing.setPreset('s', 'x')).rejects.toMatchObject({ code: 'unavailable' })
  })

  it('subscribes catalog-changed and connection generation, and detaches both after the last unsubscribe', async () => {
    const eventListeners = new Set<() => void>()
    const generationListeners = new Set<() => void>()
    const offs = { catalog: 0, generation: 0 }
    const remote = {
      $on(event: string, listener: () => void): () => void {
        expect(event).toBe('permission-presets/catalog-changed')
        eventListeners.add(listener)
        return () => {
          if (eventListeners.delete(listener)) offs.catalog += 1
        }
      },
    }
    const connection = {
      generation: {
        subscribe(listener: () => void): () => void {
          generationListeners.add(listener)
          return () => {
            if (generationListeners.delete(listener)) offs.generation += 1
          }
        },
      },
    }
    const ctx = {
      remote,
      get(name: string): unknown {
        return name === 'connection' ? connection : undefined
      },
    }
    const client = createPermissionClient(ctx)
    const first = vi.fn()
    const second = vi.fn()
    const offFirst = client.subscribe(first)
    const offSecond = client.subscribe(second)

    for (const listener of [...eventListeners]) listener()
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(1)

    offFirst()
    offFirst()
    expect(offs.catalog).toBe(0)
    for (const listener of [...generationListeners]) listener()
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(2)

    for (const listener of [...eventListeners]) listener()
    expect(second).toHaveBeenCalledTimes(3)
    offSecond()
    expect(offs).toEqual({ catalog: 1, generation: 1 })
    expect(eventListeners.size).toBe(0)
    expect(generationListeners.size).toBe(0)
    expect(() => {
      for (const listener of [...eventListeners]) listener()
    }).not.toThrow()
    expect(second).toHaveBeenCalledTimes(3)

    const third = vi.fn()
    const offThird = client.subscribe(third)
    expect(eventListeners.size).toBe(1)
    expect(generationListeners.size).toBe(1)
    for (const listener of [...eventListeners]) listener()
    expect(third).toHaveBeenCalledTimes(1)
    offThird()
    expect(eventListeners.size).toBe(0)
    expect(generationListeners.size).toBe(0)
  })

  it('uses the connection generation fallback when $on is absent or throws, and isolates subscriber errors', async () => {
    const generationListeners = new Set<() => void>()
    const connection = {
      generation: {
        subscribe(listener: () => void): () => void {
          generationListeners.add(listener)
          return () => generationListeners.delete(listener)
        },
      },
    }
    const throwingRemote = {
      $on(): () => void {
        throw new Error('event channel unavailable')
      },
    }
    const ctx = {
      remote: throwingRemote,
      get(name: string): unknown {
        if (name === 'connection') return connection
        if (name === 'remote') return throwingRemote
        return undefined
      },
    }
    const client = createPermissionClient(ctx)
    const first = vi.fn(() => {
      throw new Error('listener failed')
    })
    const second = vi.fn()
    const offFirst = client.subscribe(first)
    const offSecond = client.subscribe(second)
    expect(generationListeners.size).toBe(1)

    for (const listener of [...generationListeners]) listener()
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(1)

    offFirst()
    offSecond()
    expect(generationListeners.size).toBe(0)

    const empty = createPermissionClient({})
    const listener = vi.fn()
    const off = empty.subscribe(listener)
    expect(typeof off).toBe('function')
    expect(() => off()).not.toThrow()
    expect(() => off()).not.toThrow()

    const throwingConnection = createPermissionClient({
      remote: {},
      get(name: string): unknown {
        if (name === 'connection') throw new Error('no connection service')
        return undefined
      },
    })
    expect(() => throwingConnection.subscribe(listener)).not.toThrow()
  })

  it('dispose detaches host subscriptions and makes later events inert', async () => {
    const listeners = new Set<() => void>()
    let offCalls = 0
    const client = createPermissionClient({
      remote: {
        $on(_event: string, listener: () => void): () => void {
          listeners.add(listener)
          return () => {
            if (listeners.delete(listener)) offCalls += 1
          }
        },
      },
    })
    const listener = vi.fn()
    client.subscribe(listener)
    const captured = [...listeners]
    client.dispose()
    expect(offCalls).toBe(1)
    expect(listeners.size).toBe(0)
    for (const item of captured) item()
    expect(listener).not.toHaveBeenCalled()
    const off = client.subscribe(listener)
    off()
    expect(typeof off).toBe('function')
  })
})

describe('DSH remote model catalog adapter', () => {
  it('unwraps groups into provider/model choices and preserves names, descriptions and reasoning metadata', async () => {
    const models = {
      catalogCalls: 0,
      catalog(): unknown {
        this.catalogCalls += 1
        return Promise.resolve(ok(rawModelCatalog))
      },
    }
    const catalogPort = createModelCatalog({ remote: { models } })
    const catalog = await catalogPort.list()

    expect(models.catalogCalls).toBe(1)
    expect(catalog).toEqual({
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
                  { id: 'low', name: 'Low', description: 'Cheap' },
                  { id: 'high', name: 'High', description: null },
                  { id: 'balanced', name: 'balanced', description: null },
                ],
                defaultEffort: 'high',
              },
            },
            { id: 'm2', name: 'm2', description: null, reasoning: null },
            { id: 'm3', name: 'Model Three', description: null, reasoning: null },
          ],
        },
        {
          id: 'p2',
          name: 'Provider Two',
          models: [
            {
              id: 'm1',
              name: 'Same id another provider',
              description: null,
              reasoning: { efforts: [], defaultEffort: null },
            },
          ],
        },
      ],
    })
  })

  it('accepts direct catalog payloads, providers-shaped payloads and nested result wrappers', async () => {
    const direct = createModelCatalog({
      remote: {
        models: {
          catalog: () => ({
            providers: [
              {
                id: 'direct',
                name: 'Direct',
                models: [
                  {
                    id: 'm',
                    name: 'M',
                    description: 'D',
                    reasoning: { efforts: [{ id: 'x', name: 'X', description: 'XD' }], defaultEffort: 'x' },
                  },
                ],
              },
            ],
          }),
        },
      },
    })
    expect(await direct.list()).toEqual({
      providers: [
        {
          id: 'direct',
          name: 'Direct',
          models: [
            {
              id: 'm',
              name: 'M',
              description: 'D',
              reasoning: {
                efforts: [{ id: 'x', name: 'X', description: 'XD' }],
                defaultEffort: 'x',
              },
            },
          ],
        },
      ],
    })

    const wrapped = createModelCatalog({
      remote: {
        models: {
          catalog: () =>
            Promise.resolve({
              result: ok({
                groups: [{ id: 'g', name: 'G', models: [{ id: 'gm', name: 'GM' }] }],
              }),
            }),
        },
      },
    })
    const wrappedCatalog = await wrapped.list()
    expect(wrappedCatalog.providers.map((provider) => provider.id)).toEqual(['g'])
    expect(wrappedCatalog.providers[0]?.models).toEqual([
      { id: 'gm', name: 'GM', description: null, reasoning: null },
    ])
  })

  it('fails with displayable errors for missing methods, remote failures and malformed catalogs', async () => {
    await expect(createModelCatalog({}).list()).rejects.toMatchObject({
      code: 'unavailable',
      message: expect.stringContaining('models.catalog'),
    })
    await expect(
      createModelCatalog({ remote: { models: {} } }).list(),
    ).rejects.toMatchObject({ code: 'unavailable' })
    await expect(
      createModelCatalog({
        remote: {
          models: {
            catalog: () => Promise.resolve(failure('models/unavailable', 'provider registry offline')),
          },
        },
      }).list(),
    ).rejects.toMatchObject({
      code: 'models/unavailable',
      message: expect.stringContaining('provider registry offline'),
    })
    await expect(
      createModelCatalog({
        remote: {
          models: {
            catalog(): unknown {
              throw new Error('transport broke')
            },
          },
        },
      }).list(),
    ).rejects.toMatchObject({
      code: 'transport',
      message: expect.stringContaining('transport broke'),
    })
    for (const value of [null, 'bad', { groups: 'bad' }, { groups: [null] }]) {
      await expect(
        createModelCatalog({
          remote: { models: { catalog: () => Promise.resolve(ok(value)) } },
        }).list(),
      ).rejects.toMatchObject({ code: 'invalid-response' })
    }
  })

  it('resolves remote through ctx.get when no direct property exists', async () => {
    const getCalls: string[] = []
    const ctx = {
      get(name: string): unknown {
        getCalls.push(name)
        if (name !== 'remote') return undefined
        return {
          permissionPresets: { catalog: () => ok(rawPermissionCatalog) },
          models: { catalog: () => ok(rawModelCatalog) },
        }
      },
    }
    const permissionClient = createPermissionClient(ctx)
    const modelCatalog = createModelCatalog(ctx)
    expect((await permissionClient.list()).options).toHaveLength(3)
    expect((await modelCatalog.list()).providers).toHaveLength(2)
    expect(getCalls).toContain('remote')
  })
})

class FakeConfigForm {
  snapshot: Record<string, unknown>
  readonly listeners = new Set<() => void>()
  subscribeCalls = 0
  unsubscribeCalls = 0
  readonly mutateCalls: Array<{ operations: unknown; revision: unknown }> = []
  mutateImpl: (operations: unknown, revision: unknown) => unknown

  constructor(snapshot: Record<string, unknown>) {
    this.snapshot = snapshot
    this.mutateImpl = () => true
  }

  getSnapshot(): Record<string, unknown> {
    return this.snapshot
  }

  subscribe(listener: () => void): () => void {
    this.subscribeCalls += 1
    this.listeners.add(listener)
    return () => {
      if (this.listeners.delete(listener)) this.unsubscribeCalls += 1
    }
  }

  async mutate(operations: unknown, revision: unknown): Promise<unknown> {
    this.mutateCalls.push({ operations, revision })
    return await this.mutateImpl(operations, revision)
  }

  publish(snapshot: Record<string, unknown>): void {
    this.snapshot = snapshot
    for (const listener of [...this.listeners]) listener()
  }
}

function settingsSnapshot(
  overrides: Record<string, unknown> = {},
  valueOverrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    status: 'ready',
    value: { ...DEFAULTS, ...valueOverrides },
    base: undefined,
    user: undefined,
    revision: 7,
    writable: true,
    ...overrides,
  }
}

function contextWithForm(form: FakeConfigForm): {
  ctx: { configForms: { get(id: string): FakeConfigForm } }
  getCalls: string[]
} {
  const getCalls: string[] = []
  const ctx = {
    configForms: {
      get(id: string): FakeConfigForm {
        getCalls.push(id)
        return form
      },
    },
  }
  return { ctx, getCalls }
}

describe('DSH settings form adapter', () => {
  it('reads the plugin row id, validates values through shared settings and keeps snapshots referentially stable', async () => {
    const form = new FakeConfigForm(
      settingsSnapshot(
        { revision: 7, writable: true },
        {
          recentUserMessages: 4,
          reviewerProvider: ' provider ',
          reviewerModel: ' model ',
          reviewerReasoningEffort: ' high ',
        },
      ),
    )
    const { ctx, getCalls } = contextWithForm(form)
    const port = createSettingsFormPort(ctx)

    const first = port.getSnapshot()
    expect(getCalls).toEqual([PLUGIN_ROW_ID])
    expect(first).toEqual({
      status: 'ready',
      value: {
        ...DEFAULTS,
        recentUserMessages: 4,
        reviewerProvider: 'provider',
        reviewerModel: 'model',
        reviewerReasoningEffort: 'high',
      },
      revision: 7,
      writable: true,
    } satisfies SettingsFormSnapshot)
    expect(port.getSnapshot()).toBe(first)

    const listener = vi.fn()
    const off = port.subscribe(listener)
    expect(form.subscribeCalls).toBe(1)
    form.publish(
      settingsSnapshot(
        { revision: 8, writable: true },
        { recentUserMessages: 5, reviewerProvider: 'p', reviewerModel: 'm' },
      ),
    )
    expect(listener).toHaveBeenCalledTimes(1)
    const updated = port.getSnapshot()
    expect(updated).not.toBe(first)
    expect(updated.value?.recentUserMessages).toBe(5)
    expect(updated.revision).toBe(8)
    expect(port.getSnapshot()).toBe(updated)

    const secondListener = vi.fn()
    const offSecond = port.subscribe(secondListener)
    expect(form.subscribeCalls).toBe(1)
    form.publish(settingsSnapshot({ revision: 9, writable: true }))
    expect(listener).toHaveBeenCalledTimes(2)
    expect(secondListener).toHaveBeenCalledTimes(1)

    off()
    off()
    expect(form.listeners.size).toBe(1)
    offSecond()
    expect(form.listeners.size).toBe(0)
    expect(form.unsubscribeCalls).toBe(1)
  })

  it('maps loading, unavailable, readonly and invalid server values to safe snapshots', async () => {
    const form = new FakeConfigForm(
      settingsSnapshot({ status: 'loading', value: undefined, revision: undefined, writable: true }),
    )
    const { ctx } = contextWithForm(form)
    const port = createSettingsFormPort(ctx)

    expect(port.getSnapshot()).toEqual({
      status: 'loading',
      value: null,
      revision: null,
      writable: false,
    })

    form.publish(settingsSnapshot({ status: 'unavailable', revision: 12, writable: true }))
    expect(port.getSnapshot()).toEqual({
      status: 'unavailable',
      value: null,
      revision: 12,
      writable: false,
    })

    form.publish(settingsSnapshot({ revision: 13, writable: true }, { reviewerMaxRounds: 99 }))
    expect(port.getSnapshot()).toEqual({
      status: 'unavailable',
      value: null,
      revision: 13,
      writable: false,
    })

    form.publish(
      settingsSnapshot(
        { revision: 14, writable: false },
        { reviewerProvider: 'only-provider', reviewerModel: '' },
      ),
    )
    expect(port.getSnapshot().status).toBe('unavailable')
    expect(port.getSnapshot().value).toBeNull()
    expect(port.getSnapshot().writable).toBe(false)

    form.publish(settingsSnapshot({ revision: 15, writable: false }, { recentUserMessages: 3 }))
    const readonly = port.getSnapshot()
    expect(readonly.status).toBe('ready')
    expect(readonly.revision).toBe(15)
    expect(readonly.writable).toBe(false)
    expect(readonly.value?.recentUserMessages).toBe(3)
  })

  it('degrades safely when configForms, get or form methods are missing or throw', async () => {
    const unavailable = {
      status: 'unavailable',
      value: null,
      revision: null,
      writable: false,
    } satisfies SettingsFormSnapshot
    const contexts: unknown[] = [
      undefined,
      {},
      {
        configForms: {
          get(): unknown {
            throw new Error('service failed')
          },
        },
      },
      { configForms: { get: () => undefined } },
      { configForms: { get: () => ({}) } },
      {
        configForms: {
          get: () => ({
            getSnapshot(): never {
              throw new Error('snapshot failed')
            },
          }),
        },
      },
      {
        configForms: {
          get: () => ({
            getSnapshot: () => ({ status: 'ready', value: {}, revision: 1, writable: true }),
            subscribe: undefined,
            mutate: undefined,
          }),
        },
      },
    ]

    for (const ctx of contexts) {
      const port = createSettingsFormPort(ctx)
      expect(port.getSnapshot()).toEqual(unavailable)
      const listener = vi.fn()
      const off = port.subscribe(listener)
      expect(typeof off).toBe('function')
      expect(() => off()).not.toThrow()
      const operations: readonly FormOperation[] = [
        { op: 'set', path: ['recentUserMessages'], value: 2 },
      ]
      const result = await port.mutate(operations, 1)
      expect(result.ok).toBe(false)
      if (!result.ok) {
        expect(result.reason).toBe('unavailable')
        expect(typeof result.message).toBe('string')
      }
      expect(listener).not.toHaveBeenCalled()
    }
  })

  it('forwards operations and revision unchanged and reports host acceptance', async () => {
    const form = new FakeConfigForm(settingsSnapshot())
    const { ctx } = contextWithForm(form)
    const port = createSettingsFormPort(ctx)
    const operations: readonly FormOperation[] = [
      { op: 'set', path: ['recentUserMessages'], value: 2 },
      { op: 'unset', path: ['reviewerProvider'] },
    ]

    await expect(port.mutate(operations, 7)).resolves.toEqual({ ok: true })
    expect(form.mutateCalls).toEqual([{ operations, revision: 7 }])
    expect(form.mutateCalls[0]?.operations).toBe(operations)
  })

  it('distinguishes conflict, rejection and unavailable refusals from refreshed host snapshots', async () => {
    const form = new FakeConfigForm(settingsSnapshot({ revision: 7, writable: true }))
    const { ctx } = contextWithForm(form)
    const port = createSettingsFormPort(ctx)
    const operations: readonly FormOperation[] = [
      { op: 'set', path: ['recentUserMessages'], value: 2 },
    ]

    form.mutateImpl = () => {
      form.snapshot = settingsSnapshot({ revision: 8, writable: true })
      return false
    }
    await expect(port.mutate(operations, 7)).resolves.toEqual({
      ok: false,
      reason: 'conflict',
      message: null,
    })
    expect(port.getSnapshot().revision).toBe(8)

    form.mutateImpl = () => false
    await expect(port.mutate(operations, 8)).resolves.toEqual({
      ok: false,
      reason: 'rejected',
      message: null,
    })

    form.mutateImpl = () => {
      form.snapshot = settingsSnapshot({ revision: 12, writable: true })
      return false
    }
    await expect(port.mutate(operations, undefined)).resolves.toEqual({
      ok: false,
      reason: 'conflict',
      message: null,
    })

    form.mutateImpl = () => false
    await expect(port.mutate(operations, undefined)).resolves.toEqual({
      ok: false,
      reason: 'rejected',
      message: null,
    })

    form.mutateImpl = () => {
      form.snapshot = settingsSnapshot({ status: 'unavailable', revision: 13, writable: true })
      return false
    }
    await expect(port.mutate(operations, 12)).resolves.toMatchObject({
      ok: false,
      reason: 'unavailable',
    })

    form.mutateImpl = () => {
      form.snapshot = settingsSnapshot({ revision: 15, writable: false })
      return false
    }
    await expect(port.mutate(operations, 14)).resolves.toMatchObject({
      ok: false,
      reason: 'unavailable',
    })
  })

  it('preserves transport rejections and maps explicit conflict/rejection/unavailable results or errors', async () => {
    const form = new FakeConfigForm(settingsSnapshot({ revision: 7, writable: true }))
    const { ctx } = contextWithForm(form)
    const port = createSettingsFormPort(ctx)
    const operations: readonly FormOperation[] = [
      { op: 'set', path: ['recentUserMessages'], value: 2 },
    ]

    const transport = new TypeError('socket closed')
    form.mutateImpl = () => Promise.reject(transport)
    const transportResult = port.mutate(operations, 7)
    await expect(transportResult).rejects.toBe(transport)

    form.mutateImpl = () => Promise.reject({ code: 'settings/conflict', message: 'revision stale' })
    await expect(port.mutate(operations, 7)).resolves.toEqual({
      ok: false,
      reason: 'conflict',
      message: 'revision stale',
    })

    form.mutateImpl = () =>
      Promise.reject({ code: 'settings/rejected', message: 'validation refused value' })
    await expect(port.mutate(operations, 7)).resolves.toEqual({
      ok: false,
      reason: 'rejected',
      message: 'validation refused value',
    })

    form.mutateImpl = () => ({ ok: false, reason: 'conflict', message: 'write raced' })
    await expect(port.mutate(operations, 7)).resolves.toEqual({
      ok: false,
      reason: 'conflict',
      message: 'write raced',
    })

    form.mutateImpl = () => ({ ok: false, reason: 'unavailable', message: 'read only document' })
    await expect(port.mutate(operations, 7)).resolves.toEqual({
      ok: false,
      reason: 'unavailable',
      message: 'read only document',
    })

    form.mutateImpl = () => ({ ok: true })
    await expect(port.mutate(operations, 7)).resolves.toEqual({ ok: true })
  })

  it('never caches optimistic values or drafts across rejected and unavailable mutations', async () => {
    const form = new FakeConfigForm(
      settingsSnapshot({ revision: 3, writable: true }, { recentUserMessages: 6 }),
    )
    const { ctx } = contextWithForm(form)
    const port = createSettingsFormPort(ctx)
    const operations: readonly FormOperation[] = [
      { op: 'set', path: ['recentUserMessages'], value: 9 },
    ]

    form.mutateImpl = () => false
    await expect(port.mutate(operations, 3)).resolves.toEqual({
      ok: false,
      reason: 'rejected',
      message: null,
    })
    expect(port.getSnapshot().value?.recentUserMessages).toBe(6)

    form.publish(settingsSnapshot({ revision: 4, writable: true }, { recentUserMessages: 8 }))
    expect(port.getSnapshot().value?.recentUserMessages).toBe(8)

    form.publish(settingsSnapshot({ status: 'unavailable', revision: 5, writable: false }))
    expect(port.getSnapshot().value).toBeNull()
    form.publish(settingsSnapshot({ revision: 6, writable: true }, { recentUserMessages: 7 }))
    expect(port.getSnapshot().value?.recentUserMessages).toBe(7)
    expect(port.getSnapshot().value?.recentUserMessages).not.toBe(9)
  })

  it('disposes host subscriptions and refuses further writes after disposal', async () => {
    const form = new FakeConfigForm(settingsSnapshot())
    const { ctx } = contextWithForm(form)
    const port = createSettingsFormPort(ctx)
    const listener = vi.fn()
    port.subscribe(listener)
    expect(form.listeners.size).toBe(1)

    port.dispose()
    port.dispose()
    expect(form.listeners.size).toBe(0)
    expect(form.unsubscribeCalls).toBe(1)
    form.publish(settingsSnapshot({ revision: 20 }))
    expect(listener).not.toHaveBeenCalled()

    const result = await port.mutate(
      [{ op: 'set', path: ['recentUserMessages'], value: 1 }],
      20,
    )
    expect(result).toMatchObject({ ok: false, reason: 'unavailable' })
    const off = port.subscribe(listener)
    expect(() => off()).not.toThrow()
    expect(form.listeners.size).toBe(0)
  })
})
