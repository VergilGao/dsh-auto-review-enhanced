import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import type * as ZodModule from 'zod'
import { createHistoryStore } from '../../src/host/adapters/dsh/history-store'
import { openHistory, type OpenHistoryOptions } from '../../src/host/adapters/dsh/history'
import { HISTORY_DOMAIN_NAME, HISTORY_PROJECTION_KEY } from '../../src/shared/identity'
import {
  HISTORY_SCHEMA_VERSION,
  createHistoryRecord,
  updateHistoryRecord,
  type HistoryRecord,
} from '../../src/shared/history'
import { DEFAULTS } from '../../src/shared/settings'

const zodMock = vi.hoisted(() => ({ failBoolean: false }))

vi.mock('zod', async (importOriginal) => {
  const actual = await importOriginal<typeof ZodModule>()
  const mocked = new Proxy(actual.z, {
    get(target, property, receiver) {
      if (property === 'boolean' && zodMock.failBoolean) {
        return () => {
          throw new Error('SECRET-ZOD-mock')
        }
      }
      return Reflect.get(target, property, receiver)
    },
  })
  return { ...actual, z: mocked }
})

const SECRET = 'SECRET-MARKER-9f3a'

function sessionKey(sessionId: string): string {
  return createHash('sha256').update(sessionId).digest('hex')
}

function record(id: string, now: number, sessionId = 'session-1'): HistoryRecord {
  const created = createHistoryRecord({
    id,
    sessionId,
    toolName: 'pwsh',
    callId: `call-${id}`,
    approvalReason: 'needs approval',
    arguments: '{"command":"echo ok"}',
    now,
  })
  return updateHistoryRecord(created, {
    status: 'settled',
    outcome: 'allowed-once',
    decidedBy: 'reviewer',
    updatedAt: now + 1,
  })
}

function deferred(): {
  promise: Promise<void>
  resolve: () => void
  reject: (reason?: unknown) => void
} {
  let resolve!: () => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<void>((res, rej) => {
    resolve = () => res()
    reject = (reason) => rej(reason)
  })
  return { promise, resolve, reject }
}

interface StoredSession {
  schemaVersion: number
  sessionId: string
  records: HistoryRecord[]
}

class FakeTable {
  readonly values = new Map<string, unknown>()
  readonly gets: string[] = []
  readonly puts: string[] = []
  getHook: ((key: string) => unknown) | undefined
  putHook: ((key: string, value: unknown) => void | Promise<void>) | undefined

  get(key: string): unknown {
    this.gets.push(key)
    if (this.getHook !== undefined) return this.getHook(key)
    return this.values.get(key)
  }

  async put(key: string, value: unknown): Promise<void> {
    this.puts.push(key)
    if (this.putHook !== undefined) await this.putHook(key, value)
    this.values.set(key, value)
  }
}

function stored(table: FakeTable, sessionId: string): StoredSession {
  const value = table.values.get(sessionKey(sessionId))
  expect(value).toBeDefined()
  return value as StoredSession
}

function ids(table: FakeTable, sessionId: string): string[] {
  return stored(table, sessionId).records.map((item) => item.id)
}

interface SchemaLike {
  safeParse(input: unknown): { success: boolean }
  shape?: Record<string, SchemaLike>
}

function accepts(schema: unknown, value: unknown): boolean {
  const candidate = schema as Partial<SchemaLike> | undefined
  if (candidate === undefined || typeof candidate.safeParse !== 'function') {
    throw new Error('expected a zod schema')
  }
  return candidate.safeParse(value).success
}

function shapeOf(schema: unknown): Record<string, SchemaLike> {
  const shape = (schema as Partial<SchemaLike> | undefined)?.shape
  if (shape === undefined) throw new Error('expected an object schema')
  return shape
}

class FakeDomain {
  readonly tables = new Map<string, FakeTable>()
  readonly tableNames: string[] = []
  readonly tableThisValues: unknown[] = []
  closeCalls = 0
  closeHook: (() => void | Promise<void>) | undefined

  table(name: string): FakeTable {
    this.tableNames.push(name)
    this.tableThisValues.push(this)
    let table = this.tables.get(name)
    if (table === undefined) {
      table = new FakeTable()
      this.tables.set(name, table)
    }
    return table
  }

  async close(): Promise<void> {
    this.closeCalls += 1
    if (this.closeHook !== undefined) await this.closeHook()
  }
}

class FakeStorageDomain {
  readonly openSpecs: unknown[] = []
  openCalls = 0
  openHook: ((spec: unknown) => unknown | Promise<unknown>) | undefined

  async open(spec: unknown): Promise<unknown> {
    this.openCalls += 1
    this.openSpecs.push(spec)
    if (this.openHook !== undefined) return await this.openHook(spec)
    return new FakeDomain()
  }
}

function harness(
  overrides: {
    ctx?: Record<string, unknown>
    domain?: FakeDomain
    storage?: FakeStorageDomain
    getLimit?: () => number
    logger?: unknown
    now?: () => number
    newId?: () => string
  } = {},
): {
  history: ReturnType<typeof openHistory>
  domain: FakeDomain
  storage: FakeStorageDomain
} {
  const domain = overrides.domain ?? new FakeDomain()
  const storage = overrides.storage ?? new FakeStorageDomain()
  if (overrides.storage === undefined) storage.openHook = () => domain
  const ctx = overrides.ctx ?? { storageDomain: storage }
  const options: OpenHistoryOptions = {
    ...(overrides.getLimit === undefined ? {} : { getLimit: overrides.getLimit }),
    ...(overrides.logger === undefined ? {} : { logger: overrides.logger }),
    ...(overrides.now === undefined ? {} : { now: overrides.now }),
    ...(overrides.newId === undefined ? {} : { newId: overrides.newId }),
  }
  const history = openHistory(ctx, options)
  return { history, domain, storage }
}

interface ProjectionState {
  sessionId: string
  revision: number
}

interface ProjectionSpec {
  key: string
  stateVersion: number
  stateSchema: SchemaLike
  init(header: unknown): ProjectionState
  apply(state: ProjectionState, event: unknown): ProjectionState
  wire: {
    summary: boolean
    viewSchema: SchemaLike
    view(state: ProjectionState): unknown
  }
}

describe('createHistoryStore', () => {
  it('hashes session keys, writes versioned table records, and upserts by id', async () => {
    const table = new FakeTable()
    const store = createHistoryStore({ table, getLimit: () => 2 })
    const key = sessionKey('session-1')

    expect(key).toMatch(/^[0-9a-f]{64}$/)
    await store.save(record('r1', 1000))
    await store.save(record('r2', 2000))
    await store.save(record('r3', 3000))

    expect(table.puts).toEqual([key, key, key])
    expect(table.gets).toEqual([key, key, key])
    expect(table.gets.includes('session-1')).toBe(false)
    const value = stored(table, 'session-1')
    expect(value.schemaVersion).toBe(HISTORY_SCHEMA_VERSION)
    expect(value.schemaVersion).toBe(1)
    expect(value.sessionId).toBe('session-1')
    expect(value.records.map((item) => item.id)).toEqual(['r3', 'r2'])

    const updated = updateHistoryRecord(record('r3', 3000), {
      status: 'settled',
      outcome: 'rejected',
      decidedBy: 'human',
    })
    await store.save(updated)
    const upserted = stored(table, 'session-1')
    expect(upserted.records.map((item) => item.id)).toEqual(['r3', 'r2'])
    expect(upserted.records[0]?.outcome).toBe('rejected')
    expect(upserted.records[0]?.decidedBy).toBe('human')

    await store.save(record('other-1', 4000, 'session-2'))
    expect(table.puts.at(-1)).toBe(sessionKey('session-2'))
    expect(ids(table, 'session-2')).toEqual(['other-1'])
    expect(ids(table, 'session-1')).toEqual(['r3', 'r2'])
  })

  it('serializes same-session saves while different sessions proceed independently', async () => {
    const table = new FakeTable()
    const keyA = sessionKey('session-A')
    const keyB = sessionKey('session-B')
    const firstPutStarted = deferred()
    const releaseFirstPut = deferred()
    const events: string[] = []
    let aPutStarts = 0

    table.getHook = (key) => {
      if (key === keyA) events.push('get')
      return table.values.get(key)
    }
    table.putHook = async (key, value) => {
      if (key !== keyA) return
      aPutStarts += 1
      const attempt = aPutStarts
      events.push(`put-start:${attempt}`)
      if (attempt === 1) {
        firstPutStarted.resolve()
        await releaseFirstPut.promise
      }
      // 写盘值必须是本次裁剪后的新数组，供排序断言使用。
      const records = (value as StoredSession).records
      expect(records.length).toBeGreaterThan(0)
      events.push(`put-end:${attempt}`)
    }

    const store = createHistoryStore({ table, getLimit: () => 50 })
    const firstA = store.save(record('a1', 1000, 'session-A'))
    await firstPutStarted.promise

    const secondA = store.save(record('a2', 2000, 'session-A'))
    await Promise.resolve()
    await Promise.resolve()
    expect(table.gets.filter((key) => key === keyA)).toHaveLength(1)
    expect(table.puts.filter((key) => key === keyA)).toHaveLength(1)

    // 会话 A 的写盘被挂起时，会话 B 必须能独立完成。
    await store.save(record('b1', 3000, 'session-B'))
    expect(ids(table, 'session-B')).toEqual(['b1'])
    expect(table.gets.filter((key) => key === keyB)).toHaveLength(1)
    expect(table.puts.filter((key) => key === keyB)).toHaveLength(1)
    expect(table.gets.filter((key) => key === keyA)).toHaveLength(1)

    releaseFirstPut.resolve()
    await Promise.all([firstA, secondA])

    expect(events).toEqual([
      'get',
      'put-start:1',
      'put-end:1',
      'get',
      'put-start:2',
      'put-end:2',
    ])
    expect(ids(table, 'session-A').sort()).toEqual(['a1', 'a2'])
    expect(table.gets.filter((key) => key === keyA)).toHaveLength(2)
    expect(table.puts.filter((key) => key === keyA)).toHaveLength(2)
  })

  it('continues the same-session queue after a failed write and logs safely', async () => {
    const table = new FakeTable()
    const logs: string[] = []
    let attempts = 0
    table.putHook = async () => {
      attempts += 1
      if (attempts === 1) {
        await Promise.resolve()
        throw new Error(`SECRET-WRITE-${SECRET}`)
      }
    }
    const logger = {
      warn(message: string): void {
        logs.push(message)
        throw new Error(`SECRET-LOGGER-${SECRET}`)
      },
    }
    const store = createHistoryStore({ table, getLimit: () => 10, logger })
    const first = store.save(record('first', 1000))
    const second = store.save(record('second', 2000))
    const results = await Promise.allSettled([first, second])

    expect(results[0]?.status).toBe('rejected')
    expect(results[1]?.status).toBe('fulfilled')
    expect(attempts).toBe(2)
    expect(ids(table, 'session-1')).toEqual(['second'])
    expect(logs).toEqual(['workspace-auto-review: history write failed'])
    expect(logs.join('\n')).not.toContain('SECRET')
    expect(logs.join('\n')).not.toContain('session-1')

    // 前一次失败后队列仍可恢复，后续写入必须成功。
    await store.save(record('third', 3000))
    expect(ids(table, 'session-1').sort()).toEqual(['second', 'third'])
  })

  it('tolerates async-rejecting loggers without replacing the write failure', async () => {
    const table = new FakeTable()
    table.putHook = async () => {
      throw new Error(`SECRET-PUT-${SECRET}`)
    }
    const logs: string[] = []
    const logger = {
      warn(message: string): Promise<void> {
        logs.push(message)
        return Promise.reject(new Error('SECRET-ASYNC-LOGGER'))
      },
    }
    const store = createHistoryStore({ table, getLimit: () => 10, logger })
    await expect(store.save(record('x', 1000))).rejects.toThrow(`SECRET-PUT-${SECRET}`)
    await Promise.resolve()
    await Promise.resolve()
    expect(logs).toEqual(['workspace-auto-review: history write failed'])
  })

  it('prunes records on every write using the limit read at execution time', async () => {
    const table = new FakeTable()
    let limit = 8
    const store = createHistoryStore({ table, getLimit: () => limit })
    for (let index = 0; index < 8; index += 1) {
      await store.save(record(`r${index}`, 1000 + index))
    }
    expect(stored(table, 'session-1').records).toHaveLength(8)

    limit = 3
    await store.save(record('r8', 2000))
    expect(ids(table, 'session-1')).toEqual(['r8', 'r7', 'r6'])
    expect(store.snapshot('session-1').limit).toBe(3)

    // 提高上限不会复活已物理裁剪的记录。
    limit = 10
    await store.save(record('r9', 3000))
    expect(ids(table, 'session-1')).toEqual(['r9', 'r8', 'r7', 'r6'])

    // 上限在排队写入开始执行前变化时，以后执行时的值为准。
    const key = sessionKey('session-1')
    const started = deferred()
    const release = deferred()
    table.putHook = async () => {
      started.resolve()
      await release.promise
    }
    limit = 10
    const queuedFirst = store.save(record('q1', 4000))
    await started.promise
    limit = 2
    const queuedSecond = store.save(record('q2', 5000))
    const queuedThird = store.save(record('q3', 6000))
    release.resolve()
    await Promise.all([queuedFirst, queuedSecond, queuedThird])
    expect(table.puts.filter((putKey) => putKey === key).length).toBeGreaterThan(0)
    expect(ids(table, 'session-1')).toEqual(['q3', 'q2'])
  })

  it('defaults to 256 retained records when getLimit is omitted', async () => {
    const table = new FakeTable()
    const store = createHistoryStore({ table })
    for (let index = 0; index < 260; index += 1) {
      await store.save(record(`r${index}`, 1000 + index))
    }
    const value = stored(table, 'session-1')
    expect(DEFAULTS.historyLimit).toBe(256)
    expect(value.records).toHaveLength(256)
    expect(value.records[0]?.id).toBe('r259')
    expect(value.records.at(-1)?.id).toBe('r4')
    expect(store.snapshot('session-1').limit).toBe(256)
  })

  it('returns bounded snapshots from the current table and reads limits dynamically', async () => {
    const table = new FakeTable()
    let limit = 3
    const logs: string[] = []
    const store = createHistoryStore({
      table,
      getLimit: () => limit,
      logger: { warn: (message: string) => logs.push(message) },
    })
    expect(store.snapshot('missing')).toEqual({ available: true, limit: 3, records: [] })

    const key = sessionKey('session-1')
    table.values.set(key, {
      schemaVersion: HISTORY_SCHEMA_VERSION,
      sessionId: 'session-1',
      records: [
        record('old', 100, 'session-1'),
        record('new', 400, 'session-1'),
        record('mid', 200, 'session-1'),
        record('foreign', 500, 'session-2'),
      ],
    })
    let snapshot = store.snapshot('session-1')
    expect(snapshot.available).toBe(true)
    expect(snapshot.limit).toBe(3)
    expect(snapshot.records.map((item) => item.id)).toEqual(['new', 'mid', 'old'])
    expect(snapshot.records.every((item) => item.sessionId === 'session-1')).toBe(true)

    limit = 2
    snapshot = store.snapshot('session-1')
    expect(snapshot.limit).toBe(2)
    expect(snapshot.records.map((item) => item.id)).toEqual(['new', 'mid'])

    table.values.set(key, {
      schemaVersion: HISTORY_SCHEMA_VERSION,
      sessionId: 'session-1',
      records: [record('latest', 900, 'session-1')],
    })
    snapshot = store.snapshot('session-1')
    expect(snapshot.records.map((item) => item.id)).toEqual(['latest'])

    // 非法上限与共享裁剪策略一致，始终回退为 1。
    limit = 0
    snapshot = store.snapshot('session-1')
    expect(snapshot.limit).toBe(1)
    expect(snapshot.records).toHaveLength(1)

    table.getHook = () => {
      throw new Error(`SECRET-READ-${SECRET}`)
    }
    limit = 12
    snapshot = store.snapshot('session-1')
    expect(snapshot).toEqual({ available: false, limit: 12, records: [] })
    expect(logs).toEqual(['workspace-auto-review: history snapshot unavailable'])
    expect(logs.join(' ')).not.toContain('SECRET')

    const throwingLimitTable = new FakeTable()
    const storeWithBrokenLimit = createHistoryStore({
      table: throwingLimitTable,
      getLimit: () => {
        throw new Error(`SECRET-LIMIT-${SECRET}`)
      },
    })
    expect(storeWithBrokenLimit.snapshot('session-1')).toEqual({
      available: true,
      limit: DEFAULTS.historyLimit,
      records: [],
    })
  })

  it('rejects saves after close and returns unavailable empty snapshots while still reading limits', async () => {
    const table = new FakeTable()
    let limit = 4
    const store = createHistoryStore({ table, getLimit: () => limit })
    await store.save(record('kept', 1000))
    store.close()
    store.close()
    expect(store.snapshot('session-1')).toEqual({ available: false, limit: 4, records: [] })
    limit = 9
    expect(store.snapshot('session-1')).toEqual({ available: false, limit: 9, records: [] })
    await expect(store.save(record('after', 2000))).rejects.toThrow(/closed/)
    expect(table.puts).toHaveLength(1)
    await expect(store.pending()).resolves.toBeUndefined()
  })

  it('pending waits for in-flight saves even when they fail and close is idempotent', async () => {
    const table = new FakeTable()
    const started = deferred()
    const release = deferred()
    table.putHook = async () => {
      started.resolve()
      await release.promise
      throw new Error(`SECRET-PUT-${SECRET}`)
    }
    const store = createHistoryStore({ table, getLimit: () => 10 })
    const first = store.save(record('late', 1000))
    await started.promise
    store.close()
    store.close()
    let pendingSettled = false
    const pending = store.pending().then(() => {
      pendingSettled = true
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(pendingSettled).toBe(false)
    release.resolve()
    await expect(first).rejects.toThrow(`SECRET-PUT-${SECRET}`)
    await expect(pending).resolves.toBeUndefined()
    expect(pendingSettled).toBe(true)
    expect(table.values.size).toBe(0)
  })
})

describe('openHistory initialization and persistence', () => {
  it('rejects ready and save when storageDomain is missing or malformed, keeping snapshots unavailable', async () => {
    for (const service of [undefined, {}, { open: 'not-a-function' }]) {
      const logs: string[] = []
      let limit = 7
      const ctx = service === undefined ? {} : { storageDomain: service }
      const history = openHistory(ctx, {
        getLimit: () => limit,
        logger: { warn: (message: string) => logs.push(message) },
      })
      expect(history.closed).toBe(false)
      expect(history.snapshot('session-1')).toEqual({
        available: false,
        limit: 7,
        records: [],
      })
      await expect(history.ready).rejects.toThrow(/storageDomain/)
      limit = 11
      expect(history.snapshot('session-1')).toEqual({
        available: false,
        limit: 11,
        records: [],
      })
      await expect(history.save(record('x', 1000))).rejects.toThrow(/storageDomain/)
      expect(logs).toEqual(['workspace-auto-review: approval history unavailable'])
      expect(logs.join(' ')).not.toContain('SECRET')
      await expect(history.dispose()).resolves.toBeUndefined()
      expect(history.closed).toBe(true)
      await expect(history.save(record('y', 2000))).rejects.toThrow(/closed/)
      expect(history.snapshot('session-1')).toEqual({
        available: false,
        limit: 11,
        records: [],
      })
    }
  })

  it('rejects ready and save with the open failure without logging raw exception details', async () => {
    const storage = new FakeStorageDomain()
    const openError = new Error(`SECRET-OPEN-${SECRET}`)
    storage.openHook = async () => {
      await Promise.resolve()
      throw openError
    }
    const logs: string[] = []
    let limit = 9
    const history = openHistory(
      { storageDomain: storage },
      {
        getLimit: () => limit,
        logger: { warn: (message: string) => logs.push(message) },
      },
    )
    await expect(history.ready).rejects.toBe(openError)
    await expect(history.save(record('x', 1000))).rejects.toBe(openError)
    expect(history.snapshot('session-1')).toEqual({
      available: false,
      limit: 9,
      records: [],
    })
    limit = 13
    expect(history.snapshot('session-1')).toEqual({
      available: false,
      limit: 13,
      records: [],
    })
    expect(logs).toEqual(['workspace-auto-review: approval history unavailable'])
    expect(logs.join(' ')).not.toContain('SECRET')
    await expect(history.dispose()).resolves.toBeUndefined()
    expect(history.closed).toBe(true)
  })

  it('propagates table write failures safely and allows later saves to recover', async () => {
    const domain = new FakeDomain()
    const table = domain.table('sessions')
    const logs: string[] = []
    let fail = true
    table.putHook = async () => {
      if (fail) throw new Error(`SECRET-WRITE-${SECRET}`)
    }
    const { history } = harness({
      domain,
      getLimit: () => 10,
      logger: { warn: (message: string) => logs.push(message) },
    })
    await history.ready
    await expect(history.save(record('first', 1000))).rejects.toThrow(
      `SECRET-WRITE-${SECRET}`,
    )
    expect(logs).toEqual(['workspace-auto-review: history write failed'])
    expect(logs.join(' ')).not.toContain('SECRET')
    expect(history.snapshot('session-1').records).toEqual([])

    fail = false
    await history.save(record('second', 2000))
    expect(history.snapshot('session-1').records.map((item) => item.id)).toEqual(['second'])
    await history.dispose()
    expect(domain.closeCalls).toBe(1)
  })

  it('opens the per-record sessions domain with the shared schema and reads snapshots from the current table', async () => {
    const domain = new FakeDomain()
    const calls: Array<{ thisValue: unknown; spec: unknown }> = []
    const storage = {
      open(spec: unknown): Promise<unknown> {
        calls.push({ thisValue: this, spec })
        return Promise.resolve(domain)
      },
    }
    let limit = 2
    const history = openHistory(
      { storageDomain: storage },
      { getLimit: () => limit },
    )
    await history.ready

    expect(calls).toHaveLength(1)
    expect(calls[0]?.thisValue).toBe(storage)
    const spec = calls[0]?.spec as {
      name: string
      version: number
      layout: string
      tables: { sessions: { valueSchema: SchemaLike } }
    }
    expect(spec.name).toBe(HISTORY_DOMAIN_NAME)
    expect(spec.name).toBe('dsh_auto_review_enhanced_history')
    expect(spec.version).toBe(HISTORY_SCHEMA_VERSION)
    expect(spec.version).toBe(1)
    expect(spec.layout).toBe('per-record')
    const schema = spec.tables.sessions.valueSchema
    expect(Object.keys(shapeOf(schema))).toEqual(['schemaVersion', 'sessionId', 'records'])
    expect(accepts(schema, { schemaVersion: 1, sessionId: 'session-1', records: [] })).toBe(true)
    expect(accepts(schema, { schemaVersion: 1.5, sessionId: 'session-1', records: [] })).toBe(false)
    expect(accepts(schema, { schemaVersion: 1, sessionId: 7, records: [] })).toBe(false)
    expect(accepts(schema, { schemaVersion: 1, sessionId: 'session-1', records: 'no' })).toBe(false)
    expect(accepts(schema, { schemaVersion: 1, sessionId: 'session-1' })).toBe(false)

    expect(domain.tableNames).toEqual(['sessions'])
    expect(domain.tableThisValues.every((value) => value === domain)).toBe(true)
    expect(history.snapshot('session-1')).toEqual({
      available: true,
      limit: 2,
      records: [],
    })

    await history.save(record('r1', 1000))
    await history.save(record('r2', 2000))
    await history.save(record('r3', 3000))
    const table = domain.tables.get('sessions') as FakeTable
    expect(table.gets.every((key) => key === sessionKey('session-1'))).toBe(true)
    expect(table.puts.every((key) => key === sessionKey('session-1'))).toBe(true)

    let snapshot = history.snapshot('session-1')
    expect(snapshot.available).toBe(true)
    expect(snapshot.limit).toBe(2)
    expect(snapshot.records.map((item) => item.id)).toEqual(['r3', 'r2'])

    limit = 1
    snapshot = history.snapshot('session-1')
    expect(snapshot.limit).toBe(1)
    expect(snapshot.records.map((item) => item.id)).toEqual(['r3'])

    // 快照每次直接读取当前表，而不是缓存先前数组。
    table.values.set(sessionKey('session-1'), {
      schemaVersion: HISTORY_SCHEMA_VERSION,
      sessionId: 'session-1',
      records: [record('r9', 9000)],
    })
    snapshot = history.snapshot('session-1')
    expect(snapshot.records.map((item) => item.id)).toEqual(['r9'])

    await history.dispose()
    expect(history.closed).toBe(true)
    expect(history.snapshot('session-1')).toEqual({
      available: false,
      limit: 1,
      records: [],
    })
    expect(domain.closeCalls).toBe(1)
  })

  it('begin injects deterministic ids and times and delegates input validation to the shared factory', async () => {
    const ids = ['id-first', 'id-second']
    let nextId = 0
    let nowValue = 5000
    const { history } = harness({
      getLimit: () => 10,
      now: () => nowValue++,
      newId: () => ids[nextId++] ?? 'unexpected',
    })

    const expected = createHistoryRecord({
      id: 'id-first',
      sessionId: 'session-1',
      toolName: 'pwsh',
      callId: 'call-1',
      approvalReason: 'why',
      arguments: '{"a":1}',
      now: 5000,
    })
    expect(
      history.begin({
        sessionId: 'session-1',
        toolName: 'pwsh',
        callId: 'call-1',
        approvalReason: 'why',
        arguments: '{"a":1}',
      }),
    ).toEqual(expected)

    const explicit = history.begin({
      id: 'given-id',
      sessionId: 'session-2',
      toolName: 'read',
      now: 1234,
    })
    expect(explicit.id).toBe('given-id')
    expect(explicit.createdAt).toBe(1234)
    expect(explicit.updatedAt).toBe(1234)
    expect(explicit.status).toBe('reviewing')
    expect(explicit.outcome).toBeNull()
    expect(explicit.decidedBy).toBeNull()
    expect(explicit.times).toEqual({ requestedAt: 1234 })

    expect(() =>
      history.begin({ id: '', sessionId: 'session-1', toolName: 'pwsh', now: 1 }),
    ).toThrow()
    expect(() =>
      history.begin({ sessionId: 'session-1', toolName: 'pwsh', now: Number.NaN }),
    ).toThrow()
    await history.dispose()

    const automatic = harness()
    const generated = automatic.history.begin({ sessionId: 's', toolName: 'pwsh' })
    expect(typeof generated.id).toBe('string')
    expect(generated.id.length).toBeGreaterThan(0)
    expect(Number.isFinite(generated.createdAt)).toBe(true)
    await automatic.history.dispose()
  })

  it('dispose is idempotent, closes once, and waits for queued saves before closing the domain', async () => {
    const domain = new FakeDomain()
    const table = domain.table('sessions')
    const started = deferred()
    const release = deferred()
    table.putHook = async () => {
      started.resolve()
      await release.promise
    }
    const { history } = harness({ domain, getLimit: () => 5 })
    await history.ready
    const saving = history.save(record('late', 1000))
    await started.promise

    const firstDispose = history.dispose()
    const secondDispose = history.dispose()
    expect(history.closed).toBe(true)
    expect(secondDispose).toBe(firstDispose)
    let disposeSettled = false
    void firstDispose.then(() => {
      disposeSettled = true
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(disposeSettled).toBe(false)
    expect(domain.closeCalls).toBe(0)
    await expect(history.save(record('after', 2000))).rejects.toThrow(/closed/)
    expect(history.snapshot('session-1')).toEqual({
      available: false,
      limit: 5,
      records: [],
    })

    release.resolve()
    await saving
    await firstDispose
    expect(disposeSettled).toBe(true)
    expect(domain.closeCalls).toBe(1)
    expect(ids(table, 'session-1')).toEqual(['late'])

    await history.dispose()
    expect(domain.closeCalls).toBe(1)
  })

  it('dispose during a pending storage open closes the opened domain without registering projections', async () => {
    const openStarted = deferred()
    const releaseOpen = deferred()
    const domain = new FakeDomain()
    const storage = new FakeStorageDomain()
    storage.openHook = async () => {
      openStarted.resolve()
      await releaseOpen.promise
      return domain
    }
    let registerCalls = 0
    const projections = {
      register(): () => void {
        registerCalls += 1
        return () => {}
      },
    }
    const history = openHistory(
      { storageDomain: storage, sessionProjections: projections },
      { getLimit: () => 10 },
    )
    await openStarted.promise
    const firstDispose = history.dispose()
    const secondDispose = history.dispose()
    expect(history.closed).toBe(true)
    expect(secondDispose).toBe(firstDispose)
    expect(history.snapshot('session-1')).toEqual({
      available: false,
      limit: 10,
      records: [],
    })
    await expect(history.save(record('x', 1000))).rejects.toThrow(/closed/)
    releaseOpen.resolve()
    await firstDispose
    expect(domain.closeCalls).toBe(1)
    expect(registerCalls).toBe(0)
  })
})

describe('openHistory projection and cleanup', () => {
  it('registers a read-only session projection whose view reads bounded snapshots without summary', async () => {
    const registered: unknown[] = []
    let handlerCalls = 0
    const handler = (): Promise<void> => {
      handlerCalls += 1
      return Promise.resolve()
    }
    const projections = {
      register(spec: unknown): Promise<unknown> {
        expect(this).toBe(projections)
        registered.push(spec)
        return Promise.resolve(handler)
      },
    }
    const domain = new FakeDomain()
    const storage = new FakeStorageDomain()
    storage.openHook = () => domain
    let limit = 2
    const history = openHistory(
      { storageDomain: storage, sessionProjections: projections },
      { getLimit: () => limit },
    )
    await history.ready
    expect(registered).toHaveLength(1)
    const spec = registered[0] as ProjectionSpec

    expect(spec.key).toBe(HISTORY_PROJECTION_KEY)
    expect(spec.key).toBe('workspaceAutoReviewHistory')
    expect(spec.stateVersion).toBe(1)
    expect(Object.keys(shapeOf(spec.stateSchema))).toEqual(['sessionId', 'revision'])
    expect(accepts(spec.stateSchema, { sessionId: 'session-1', revision: 0 })).toBe(true)
    expect(accepts(spec.stateSchema, { sessionId: 'session-1', revision: -1 })).toBe(false)
    expect(accepts(spec.stateSchema, { sessionId: 'session-1', revision: 1.5 })).toBe(false)
    expect(accepts(spec.stateSchema, { sessionId: 5, revision: 0 })).toBe(false)

    expect(spec.wire.summary).toBe(false)
    expect('summary' in spec.wire).toBe(true)
    const viewSchema = spec.wire.viewSchema
    expect(Object.keys(shapeOf(viewSchema))).toEqual(['available', 'limit', 'records'])
    expect(accepts(viewSchema, { available: true, limit: 1, records: [] })).toBe(true)
    expect(accepts(viewSchema, { available: 'yes', limit: 1, records: [] })).toBe(false)
    expect(accepts(viewSchema, { available: true, limit: 0, records: [] })).toBe(false)
    expect(accepts(viewSchema, { available: true, limit: 1.5, records: [] })).toBe(false)
    expect(accepts(viewSchema, { available: true, limit: 1, records: 'no' })).toBe(false)

    expect(spec.init({ id: 'session-1' })).toEqual({ sessionId: 'session-1', revision: 0 })
    expect(spec.init(undefined)).toEqual({ sessionId: '', revision: 0 })
    expect(spec.init({ id: 42 })).toEqual({ sessionId: '42', revision: 0 })

    const state = { sessionId: 'session-1', revision: 4 }
    expect(spec.apply(state, { type: 'approval/requested' })).toBe(state)
    expect(spec.apply(state, { type: 'approval/decided-other' })).toBe(state)
    expect(spec.apply(state, { type: 'tool/call' })).toBe(state)
    expect(spec.apply(state, null)).toBe(state)
    expect(spec.apply(state, undefined)).toBe(state)
    const decided = spec.apply(state, { type: 'approval/decided' })
    expect(decided).toEqual({ sessionId: 'session-1', revision: 5 })
    expect(decided).not.toBe(state)
    expect(state.revision).toBe(4)
    expect(spec.apply(decided, { type: 'approval/decided' }).revision).toBe(6)

    expect(spec.wire.view(state)).toEqual({ available: true, limit: 2, records: [] })
    await history.save(record('p1', 1000, 'session-1'))
    await history.save(record('p2', 2000, 'session-1'))
    await history.save(record('other', 3000, 'session-2'))
    let view = spec.wire.view(state) as { available: boolean; limit: number; records: HistoryRecord[] }
    expect(view.available).toBe(true)
    expect(view.limit).toBe(2)
    expect(view.records.map((item) => item.id)).toEqual(['p2', 'p1'])
    expect(spec.wire.summary).toBe(false)
    expect('summary' in view).toBe(false)

    limit = 1
    view = spec.wire.view(state) as { available: boolean; limit: number; records: HistoryRecord[] }
    expect(view.limit).toBe(1)
    expect(view.records.map((item) => item.id)).toEqual(['p2'])
    const otherView = spec.wire.view({ sessionId: 'session-2', revision: 0 }) as {
      records: HistoryRecord[]
    }
    expect(otherView.records.map((item) => item.id)).toEqual(['other'])

    await history.dispose()
    expect(handlerCalls).toBe(1)
    expect(domain.closeCalls).toBe(1)
    expect(spec.wire.view(state)).toEqual({ available: false, limit: 1, records: [] })
  })

  it('skips projection registration when the optional service or register method is absent', async () => {
    for (const projections of [undefined, {}, { register: 'not-a-function' }]) {
      const logs: string[] = []
      const domain = new FakeDomain()
      const storage = new FakeStorageDomain()
      storage.openHook = () => domain
      const ctx: Record<string, unknown> = { storageDomain: storage }
      if (projections !== undefined) ctx.sessionProjections = projections
      const history = openHistory(ctx, {
        getLimit: () => 10,
        logger: { warn: (message: string) => logs.push(message) },
      })
      await expect(history.ready).resolves.toBeUndefined()
      await history.save(record('persisted', 1000))
      expect(history.snapshot('session-1').records.map((item) => item.id)).toEqual([
        'persisted',
      ])
      expect(logs).toEqual([])
      await history.dispose()
      expect(domain.closeCalls).toBe(1)
    }
  })

  it('warns only when projection registration fails and keeps persistence available', async () => {
    const failures: Array<() => unknown> = [
      () => {
        throw new Error(`SECRET-REGISTER-${SECRET}`)
      },
      () => Promise.reject(new Error(`SECRET-REGISTER-${SECRET}`)),
    ]
    for (const register of failures) {
      const logs: string[] = []
      const domain = new FakeDomain()
      const storage = new FakeStorageDomain()
      storage.openHook = () => domain
      const history = openHistory(
        { storageDomain: storage, sessionProjections: { register } },
        {
          getLimit: () => 10,
          logger: {
            warn(message: string): void {
              logs.push(message)
              throw new Error(`SECRET-LOGGER-${SECRET}`)
            },
          },
        },
      )
      await expect(history.ready).resolves.toBeUndefined()
      await history.save(record('persisted', 1000))
      expect(history.snapshot('session-1').records.map((item) => item.id)).toEqual([
        'persisted',
      ])
      expect(logs).toEqual(['workspace-auto-review: history projection unavailable'])
      expect(logs.join(' ')).not.toContain('SECRET')
      await history.dispose()
      expect(domain.closeCalls).toBe(1)
    }
  })

  it('treats projection schema construction failure as a warning and still persists', async () => {
    const logs: string[] = []
    const domain = new FakeDomain()
    const storage = new FakeStorageDomain()
    storage.openHook = () => domain
    let registerCalls = 0
    zodMock.failBoolean = true
    try {
      const history = openHistory(
        {
          storageDomain: storage,
          sessionProjections: {
            register(): () => void {
              registerCalls += 1
              return () => {}
            },
          },
        },
        {
          getLimit: () => 10,
          logger: { warn: (message: string) => logs.push(message) },
        },
      )
      await expect(history.ready).resolves.toBeUndefined()
      expect(registerCalls).toBe(0)
      expect(logs).toEqual(['workspace-auto-review: history projection unavailable'])
      expect(logs.join(' ')).not.toContain('SECRET')
      await history.save(record('persisted', 1000))
      expect(ids(domain.tables.get('sessions') as FakeTable, 'session-1')).toEqual([
        'persisted',
      ])
      await history.dispose()
      expect(domain.closeCalls).toBe(1)
    } finally {
      zodMock.failBoolean = false
    }
  })

  it('releases a .dispose projection handle, closes the domain, and tolerates cleanup failures', async () => {
    const logs: string[] = []
    let disposeCalls = 0
    const disposeThisValues: unknown[] = []
    const handle = {
      dispose(this: unknown): void {
        disposeCalls += 1
        disposeThisValues.push(this)
        throw new Error(`SECRET-PROJECTION-${SECRET}`)
      },
    }
    const domain = new FakeDomain()
    domain.closeHook = () => {
      throw new Error(`SECRET-DOMAIN-${SECRET}`)
    }
    const storage = new FakeStorageDomain()
    storage.openHook = () => domain
    const history = openHistory(
      { storageDomain: storage, sessionProjections: { register: () => handle } },
      {
        getLimit: () => 10,
        logger: { warn: (message: string) => logs.push(message) },
      },
    )
    await history.ready
    await expect(history.dispose()).resolves.toBeUndefined()
    expect(disposeCalls).toBe(1)
    expect(disposeThisValues).toEqual([handle])
    expect(domain.closeCalls).toBe(1)
    await expect(history.dispose()).resolves.toBeUndefined()
    expect(disposeCalls).toBe(1)
    expect(domain.closeCalls).toBe(1)
    expect(logs.filter((message) => message === 'workspace-auto-review: history cleanup failed')).toHaveLength(2)
    expect(logs.join(' ')).not.toContain('SECRET')
  })

  it('waits for a pending projection registration and releases it during dispose', async () => {
    const registerStarted = deferred()
    const releaseRegister = deferred()
    let projectionDisposeCalls = 0
    const projections = {
      async register(): Promise<() => void> {
        registerStarted.resolve()
        await releaseRegister.promise
        return () => {
          projectionDisposeCalls += 1
        }
      },
    }
    const domain = new FakeDomain()
    const storage = new FakeStorageDomain()
    storage.openHook = () => domain
    const history = openHistory(
      { storageDomain: storage, sessionProjections: projections },
      { getLimit: () => 10 },
    )
    await registerStarted.promise
    const dispose = history.dispose()
    expect(history.closed).toBe(true)
    let settled = false
    void dispose.then(() => {
      settled = true
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(settled).toBe(false)
    expect(projectionDisposeCalls).toBe(0)
    expect(domain.closeCalls).toBe(0)
    releaseRegister.resolve()
    await dispose
    expect(settled).toBe(true)
    expect(projectionDisposeCalls).toBe(1)
    expect(domain.closeCalls).toBe(1)
  })
})
