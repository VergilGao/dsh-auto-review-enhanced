import { describe, expect, it, vi } from 'vitest'
import { createConversationPort } from '../../src/client/adapters/dsh/conversation'
import { createHistoryProjectionPort } from '../../src/client/adapters/dsh/history-projection'
import { HISTORY_PROJECTION_KEY, HISTORY_VIEW_ID } from '../../src/shared/identity'
import type { HistorySnapshot } from '../../src/shared/history'

class FakeProjectionFace {
  value: unknown
  readonly listeners = new Set<() => void>()
  subscribeCalls = 0
  unsubscribeCalls = 0
  subscribeError: unknown

  constructor(value: unknown = undefined) {
    this.value = value
  }

  getSnapshot(): unknown {
    return this.value
  }

  subscribe(listener: () => void): () => void {
    this.subscribeCalls += 1
    if (this.subscribeError !== undefined) throw this.subscribeError
    this.listeners.add(listener)
    return () => {
      if (this.listeners.delete(listener)) this.unsubscribeCalls += 1
    }
  }

  set(value: unknown): void {
    this.value = value
    for (const listener of [...this.listeners]) listener()
  }
}

function snapshot(overrides: Partial<HistorySnapshot> = {}): HistorySnapshot {
  return {
    available: true,
    limit: 256,
    records: [],
    ...overrides,
  }
}

function bindingFor(sessionId: string, face: FakeProjectionFace, seenKeys: string[] = []) {
  return {
    sessionId,
    session: {
      projections: {
        faceOf(key: string): FakeProjectionFace {
          seenKeys.push(key)
          return face
        },
      },
    },
  }
}

function deferred<T>(): {
  promise: Promise<T>
  resolve(value: T): void
  reject(error: unknown): void
} {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function flushMicrotasks(times = 6): Promise<void> {
  for (let index = 0; index < times; index += 1) await Promise.resolve()
}

describe('DSH history projection adapter', () => {
  it('binds an existing session projection face and publishes until disposed', () => {
    const face = new FakeProjectionFace(snapshot({ limit: 10 }))
    const keys: string[] = []
    const binding = bindingFor('s1', face, keys)
    const ctx = {
      get(name: string): unknown {
        return name === 'sessions'
          ? {
              binding(id: string): unknown {
                return id === 's1' ? binding : undefined
              },
            }
          : undefined
      },
    }
    const port = createHistoryProjectionPort(ctx)
    const handle = port.open('s1')
    expect(handle).toBeDefined()
    expect(keys).toEqual([HISTORY_PROJECTION_KEY])
    expect(handle?.getSnapshot()).toBe(face.value)

    const first = vi.fn()
    const second = vi.fn()
    const offFirst = handle?.subscribe(first)
    const offSecond = handle?.subscribe(second)
    expect(face.listeners.size).toBe(1)

    const next = snapshot({
      records: [
        {
          schemaVersion: 1,
          id: 'r1',
          sessionId: 's1',
          toolName: 'write',
          callId: null,
          approvalReason: '',
          arguments: null,
          createdAt: 1,
          updatedAt: 1,
          status: 'settled',
          outcome: 'allowed-once',
          decidedBy: 'reviewer',
          verdict: null,
          failureCode: null,
          failureDetail: null,
          delegationReason: null,
          model: null,
          config: null,
          evidence: null,
          usage: null,
          times: { requestedAt: 1 },
        },
      ],
    })
    face.set(next)
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(1)
    expect(handle?.getSnapshot()).toBe(next)

    offFirst?.()
    offFirst?.()
    face.set(snapshot({ limit: 11 }))
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(2)
    offSecond?.()
    expect(face.listeners.size).toBe(0)

    const late = vi.fn()
    handle?.subscribe(late)
    handle?.dispose()
    handle?.dispose()
    expect(face.listeners.size).toBe(0)
    expect(face.unsubscribeCalls).toBe(2)
    expect(handle?.getSnapshot()).toBeUndefined()
    expect(late).not.toHaveBeenCalled()
    const offLate = handle?.subscribe(late)
    expect(() => offLate?.()).not.toThrow()
    face.set(snapshot())
    expect(late).not.toHaveBeenCalled()
  })

  it('retains unbound sessions synchronously, exposes async ready arrival and releases once', async () => {
    const face = new FakeProjectionFace(undefined)
    const ready = deferred<unknown>()
    const binding = bindingFor('archived-1', face)
    const retainCalls: Array<{ target: string; options: unknown; receiver: unknown }> = []
    let releaseCalls = 0
    const sessions = {
      binding(): undefined {
        return undefined
      },
      retain(target: string, options: unknown): unknown {
        retainCalls.push({ target, options, receiver: sessions })
        return {
          sessionId: target,
          binding,
          ready: ready.promise,
          release(): void {
            releaseCalls += 1
          },
        }
      },
    }
    const ctx = { sessions }
    const port = createHistoryProjectionPort(ctx)
    const handle = port.open('archived-1')
    expect(handle).toBeDefined()
    expect(retainCalls).toHaveLength(1)
    expect(retainCalls[0]?.target).toBe('archived-1')
    expect(retainCalls[0]?.receiver).toBe(sessions)
    const options = retainCalls[0]?.options as Record<string, unknown>
    expect(typeof options.source).toBe('string')
    expect((options.source as string).length).toBeGreaterThan(0)
    expect(options.connection).not.toBe(false)
    expect(handle?.getSnapshot()).toBeUndefined()

    const listener = vi.fn()
    handle?.subscribe(listener)
    const baseline = snapshot({ limit: 42 })
    face.value = baseline
    ready.resolve(binding)
    await flushMicrotasks()
    expect(handle?.getSnapshot()).toBe(baseline)
    expect(listener).toHaveBeenCalled()

    face.set(snapshot({ limit: 43 }))
    expect(listener).toHaveBeenCalledTimes(2)
    handle?.dispose()
    handle?.dispose()
    expect(releaseCalls).toBe(1)
    expect(face.listeners.size).toBe(0)
  })

  it('still reads archived/persisted sessions through retain and tolerates ready rejection', async () => {
    const face = new FakeProjectionFace(snapshot({ limit: 5 }))
    const releases: number[] = []
    const ctx = {
      sessions: {
        binding: () => undefined,
        retain(): unknown {
          return {
            binding: bindingFor('archived-2', face),
            ready: Promise.reject(new Error('history unavailable')),
            release(): void {
              releases.push(1)
            },
          }
        },
      },
    }
    const port = createHistoryProjectionPort(ctx)
    const handle = port.open('archived-2')
    await flushMicrotasks()
    expect(handle?.getSnapshot()).toBe(face.value)
    expect(handle?.getSnapshot()?.available).toBe(true)
    handle?.dispose()
    expect(releases).toHaveLength(1)
  })

  it('returns undefined when sessions, bindings or projection services are missing, and never throws', async () => {
    expect(createHistoryProjectionPort({}).open('s')).toBeUndefined()
    expect(
      createHistoryProjectionPort({
        sessions: {
          binding: (): undefined => undefined,
          retain(): never {
            throw new Error('unknown session')
          },
        },
      }).open('missing'),
    ).toBeUndefined()
    expect(
      createHistoryProjectionPort({
        sessions: {
          binding: (): unknown => ({ sessionId: 's', session: { projections: {} } }),
        },
      }).open('s'),
    ).toBeUndefined()
    expect(
      createHistoryProjectionPort({
        sessions: {
          binding: (): unknown => ({
            sessionId: 's',
            session: {
              projections: {
                faceOf(): never {
                  throw new Error('projection unavailable')
                },
              },
            },
          }),
        },
      }).open('s'),
    ).toBeUndefined()

    const face = new FakeProjectionFace(snapshot({ limit: 1 }))
    const fallback = createHistoryProjectionPort({
      sessions: {
        binding(id: string): unknown {
          return id === 'fallback' ? bindingFor(id, face) : undefined
        },
        retain(): never {
          throw new Error('retain unsupported')
        },
      },
    }).open('fallback')
    expect(fallback?.getSnapshot()).toBe(face.value)
    fallback?.dispose()

    const rejected = createHistoryProjectionPort({
      sessions: {
        binding(): undefined {
          return undefined
        },
        retain(): Promise<never> {
          return Promise.reject(new Error('retention unavailable'))
        },
      },
    }).open('s')
    expect(rejected).toBeDefined()
    await flushMicrotasks()
    expect(rejected?.getSnapshot()).toBeUndefined()
    rejected?.dispose()
  })

  it('switching sessions disposes the old projection listener and keeps the new session isolated', () => {
    const faceA = new FakeProjectionFace(snapshot({ limit: 1 }))
    const faceB = new FakeProjectionFace(snapshot({ limit: 2 }))
    const releases: string[] = []
    const ctx = {
      sessions: {
        binding(id: string): unknown {
          if (id === 'a') return bindingFor(id, faceA)
          if (id === 'b') return bindingFor(id, faceB)
          return undefined
        },
        retain(id: string): unknown {
          return {
            binding: bindingFor(id, id === 'a' ? faceA : faceB),
            ready: Promise.resolve(),
            release(): void {
              releases.push(id)
            },
          }
        },
      },
    }
    const port = createHistoryProjectionPort(ctx)
    const handleA = port.open('a')
    const handleB = port.open('b')
    const listenerA = vi.fn()
    const listenerB = vi.fn()
    handleA?.subscribe(listenerA)
    handleB?.subscribe(listenerB)
    expect(faceA.listeners.size).toBe(1)
    expect(faceB.listeners.size).toBe(1)

    handleA?.dispose()
    expect(faceA.listeners.size).toBe(0)
    expect(faceB.listeners.size).toBe(1)
    expect(releases).toEqual(['a'])
    faceA.set(snapshot({ limit: 9 }))
    expect(listenerA).not.toHaveBeenCalled()
    expect(listenerB).not.toHaveBeenCalled()
    faceB.set(snapshot({ limit: 3 }))
    expect(listenerB).toHaveBeenCalledTimes(1)
    expect(handleB?.getSnapshot()?.limit).toBe(3)
    handleB?.dispose()
    expect(releases).toEqual(['a', 'b'])
  })

  it('rejects malformed projection values while preserving available=false snapshots', () => {
    const face = new FakeProjectionFace('not-a-snapshot')
    const ctx = {
      sessions: {
        binding: () => bindingFor('s', face),
      },
    }
    const handle = createHistoryProjectionPort(ctx).open('s')
    expect(handle?.getSnapshot()).toBeUndefined()
    const listener = vi.fn()
    handle?.subscribe(listener)

    const unavailable = snapshot({ available: false, records: [] })
    face.set(unavailable)
    expect(handle?.getSnapshot()).toBe(unavailable)
    expect(listener).toHaveBeenCalledTimes(1)
    face.set({ available: true, limit: 'bad', records: [] })
    expect(handle?.getSnapshot()).toBeUndefined()
    expect(listener).toHaveBeenCalledTimes(2)
    handle?.dispose()
  })
})

class FakeCurrentSource {
  snapshot: { key?: string | undefined }
  readonly listeners = new Set<() => void>()
  subscribeCalls = 0
  unsubscribeCalls = 0

  constructor(key: string | undefined) {
    this.snapshot = key === undefined ? {} : { key }
  }

  getSnapshot(): { key?: string | undefined } {
    return this.snapshot
  }

  subscribe(listener: () => void): () => void {
    this.subscribeCalls += 1
    this.listeners.add(listener)
    return () => {
      if (this.listeners.delete(listener)) this.unsubscribeCalls += 1
    }
  }

  setKey(key: string | undefined): void {
    this.snapshot = key === undefined ? {} : { key }
    for (const listener of [...this.listeners]) listener()
  }
}

function conversationContext<
  T extends Record<string, unknown> = Record<string, never>,
>(
  source: FakeCurrentSource,
  extra?: T,
): { uiSession: { adapter: { current: FakeCurrentSource } } } & T {
  return {
    uiSession: { adapter: { current: source } },
    ...(extra ?? ({} as T)),
  }
}

describe('DSH conversation navigation adapter', () => {
  it('reads and subscribes to the current session from uiSession or the slots session scope', () => {
    const source = new FakeCurrentSource('s1')
    const port = createConversationPort(conversationContext(source))
    expect(port.getCurrentSessionId()).toBe('s1')
    const first = vi.fn()
    const second = vi.fn()
    const offFirst = port.subscribe(first)
    const offSecond = port.subscribe(second)
    expect(source.listeners.size).toBe(1)

    source.setKey('s2')
    expect(port.getCurrentSessionId()).toBe('s2')
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(1)
    source.setKey('s2')
    expect(first).toHaveBeenCalledTimes(1)

    offFirst()
    offFirst()
    source.setKey('s3')
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(2)
    offSecond()
    expect(source.listeners.size).toBe(0)
    expect(port.getCurrentSessionId()).toBe('s3')
    source.setKey(undefined)
    expect(port.getCurrentSessionId()).toBeNull()

    const slotSource = new FakeCurrentSource('slot-session')
    const slotPort = createConversationPort({
      slots: {
        hostFace(): unknown {
          return {
            scope(name: string): unknown {
              expect(name).toBe('session')
              return { current: slotSource }
            },
          }
        },
      },
    })
    expect(slotPort.getCurrentSessionId()).toBe('slot-session')
    const slotListener = vi.fn()
    const off = slotPort.subscribe(slotListener)
    slotSource.setKey('next')
    expect(slotListener).toHaveBeenCalledTimes(1)
    off()
    expect(slotSource.listeners.size).toBe(0)
  })

  it('switches the native conversation view through the per-session store action and activates the target', () => {
    const setViewCalls: Array<{ receiver: unknown; view: string }> = []
    const instance = {
      actions: {
        setView(this: unknown, view: string): void {
          setViewCalls.push({ receiver: this, view })
        },
      },
    }
    const otherStore = { spec: { persist: 'other' } }
    const conversationStore = { spec: { persist: 'dsh.conversation' } }
    const entries = [
      { options: {}, store: otherStore },
      { options: {}, store: conversationStore },
      { options: {} },
    ]
    const scope = { sessionScope: 's1' }
    const storeOfCalls: Array<{ entry: unknown; binding: unknown; receiver: unknown }> = []
    const hostFace = {
      storeOf(entry: unknown, binding: unknown): unknown {
        storeOfCalls.push({ entry, binding, receiver: hostFace })
        return instance
      },
    }
    const entriesCalls: string[] = []
    const activateCalls: Array<{ sessionId: string; view: string }> = []
    const ctx = {
      slots: {
        entries(name: string): unknown {
          entriesCalls.push(name)
          return entries
        },
        hostFace(): unknown {
          return hostFace
        },
      },
      sessions: {
        scope(id: string): unknown {
          return id === 's1' ? scope : undefined
        },
      },
      uiConversation: {
        binding(id: string): unknown {
          return {
            activate(view: string): void {
              activateCalls.push({ sessionId: id, view })
            },
          }
        },
      },
    }
    const port = createConversationPort(ctx)

    expect(port.openApprovalView('s1', 'record-1')).toBe(true)
    expect(entriesCalls).toEqual(['conversation.session'])
    expect(storeOfCalls).toHaveLength(1)
    expect(storeOfCalls[0]?.entry).toBe(entries[1])
    expect(storeOfCalls[0]?.binding).toEqual({ key: 's1', ctx: scope })
    expect(storeOfCalls[0]?.receiver).toBe(hostFace)
    expect(setViewCalls).toEqual([{ receiver: instance.actions, view: HISTORY_VIEW_ID }])
    expect(activateCalls).toEqual([{ sessionId: 's1', view: HISTORY_VIEW_ID }])
    expect(port.getPendingRecordId('s1')).toBe('record-1')
    port.dispose()
  })

  it('falls back to slots.storeOf and binding ctx, and returns false without throwing on any missing capability', () => {
    const calls: string[] = []
    const ctx = {
      slots: {
        entries(): unknown {
          return [
            {
              store: { spec: { persist: 'dsh.conversation' } },
            },
          ]
        },
        storeOf(): unknown {
          calls.push('storeOf')
          return {
            actions: {
              setView(view: string): void {
                calls.push(`setView:${view}`)
              },
            },
          }
        },
      },
      sessions: {
        scope(): undefined {
          return undefined
        },
        binding(): unknown {
          return { ctx: { fromBinding: true } }
        },
      },
    }
    const port = createConversationPort(ctx)
    expect(port.openApprovalView('s', 'r')).toBe(true)
    expect(calls).toEqual(['storeOf', `setView:${HISTORY_VIEW_ID}`])
    expect(port.getPendingRecordId('s')).toBe('r')
    port.dispose()

    const failureContexts: unknown[] = [
      {},
      { slots: {} },
      { slots: { entries: () => [] } },
      { slots: { entries: () => [{ store: { spec: {} } }] } },
      {
        slots: {
          entries: () => [{ store: { spec: {} } }],
          storeOf: () => undefined,
        },
      },
      {
        slots: {
          entries: () => [{ store: { spec: {} } }],
          storeOf: () => ({ actions: {} }),
        },
      },
      {
        slots: {
          entries: () => [{ store: { spec: {} } }],
          storeOf: () => ({
            actions: {
              setView(): never {
                throw new Error('setView failed')
              },
            },
          }),
        },
      },
      {
        slots: {
          entries(): never {
            throw new Error('entries failed')
          },
        },
      },
      {
        slots: {
          entries: () => [{ store: { spec: {} } }],
        },
        sessions: {
          scope(): never {
            throw new Error('scope failed')
          },
        },
      },
    ]
    for (const failure of failureContexts) {
      const failing = createConversationPort(failure)
      expect(() => failing.openApprovalView('s', 'r')).not.toThrow()
      expect(failing.openApprovalView('s', 'r')).toBe(false)
      expect(failing.getPendingRecordId('s')).toBeNull()
      failing.dispose()
    }
  })

  it('retains the pending record across view changes, remounts, overwrites and matching consumption', () => {
    const source = new FakeCurrentSource('s1')
    const setViewCalls: string[] = []
    const ctx = conversationContext(source, {
      slots: {
        entries: () => [{ store: { spec: { persist: 'dsh.conversation' } } }],
        hostFace: () => ({
          storeOf: () => ({
            actions: {
              setView(view: string): void {
                setViewCalls.push(view)
              },
            },
          }),
        }),
      },
      sessions: {
        scope: () => ({ ctx: true }),
      },
    })
    const port = createConversationPort(ctx)
    const listener = vi.fn()
    const off = port.subscribe(listener)

    expect(port.openApprovalView('s1', 'record-1')).toBe(true)
    expect(port.getPendingRecordId('s1')).toBe('record-1')
    expect(port.getPendingRecordId('other')).toBeNull()
    expect(listener).toHaveBeenCalledTimes(1)

    // 不带目标切换视图不覆盖已有目标。
    expect(port.openApprovalView('s1')).toBe(true)
    expect(port.getPendingRecordId('s1')).toBe('record-1')
    expect(listener).toHaveBeenCalledTimes(1)

    // 模拟弹窗卸载与重新挂载：待定位目标仍可读。
    off()
    expect(source.listeners.size).toBe(0)
    const remounted = vi.fn()
    const offRemounted = port.subscribe(remounted)
    expect(source.listeners.size).toBe(1)
    expect(port.getPendingRecordId('s1')).toBe('record-1')
    expect(remounted).not.toHaveBeenCalled()

    // 不匹配的消费不应清除目标。
    port.consumePendingRecordId('s1', 'record-other')
    port.consumePendingRecordId('other', 'record-1')
    expect(port.getPendingRecordId('s1')).toBe('record-1')
    expect(remounted).not.toHaveBeenCalled()

    // 新目标覆盖先前目标；先前目标之后的消费不会清除新目标。
    expect(port.openApprovalView('s1', 'record-2')).toBe(true)
    expect(port.getPendingRecordId('s1')).toBe('record-2')
    port.consumePendingRecordId('s1', 'record-1')
    expect(port.getPendingRecordId('s1')).toBe('record-2')

    // 其它会话的目标互不影响。
    expect(port.openApprovalView('s2', 'record-b')).toBe(true)
    expect(port.getPendingRecordId('s1')).toBe('record-2')
    expect(port.getPendingRecordId('s2')).toBe('record-b')
    port.consumePendingRecordId('s2', 'record-b')
    expect(port.getPendingRecordId('s2')).toBeNull()
    expect(port.getPendingRecordId('s1')).toBe('record-2')

    // 匹配消费后清除并通知，重复消费不再通知。
    const beforeConsume = remounted.mock.calls.length
    port.consumePendingRecordId('s1', 'record-2')
    expect(port.getPendingRecordId('s1')).toBeNull()
    expect(remounted.mock.calls.length).toBe(beforeConsume + 1)
    port.consumePendingRecordId('s1', 'record-2')
    expect(remounted.mock.calls.length).toBe(beforeConsume + 1)

    // 切换视图失败不写入或覆盖目标，也不丢失先前目标。
    expect(port.openApprovalView('s1', 'record-3')).toBe(true)
    ctx.slots.hostFace = () => ({
      storeOf: () => ({
        actions: {
          setView(): never {
            throw new Error('view switch failed')
          },
        },
      }),
    })
    expect(port.openApprovalView('s1', 'record-4')).toBe(false)
    expect(port.getPendingRecordId('s1')).toBe('record-3')
    expect(setViewCalls.length).toBeGreaterThan(0)
    offRemounted()
  })

  it('notifies on current-session changes, isolates listener errors and releases everything on dispose', () => {
    const source = new FakeCurrentSource('a')
    const setViewCalls: string[] = []
    const port = createConversationPort(
      conversationContext(source, {
        slots: {
          entries: () => [{ store: { spec: { persist: 'dsh.conversation' } } }],
          hostFace: () => ({
            storeOf: () => ({
              actions: {
                setView(view: string): void {
                  setViewCalls.push(view)
                },
              },
            }),
          }),
        },
      }),
    )
    const throwing = vi.fn(() => {
      throw new Error('subscriber failed')
    })
    const second = vi.fn()
    port.subscribe(throwing)
    port.subscribe(second)
    source.setKey('b')
    expect(throwing).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(1)
    expect(port.getCurrentSessionId()).toBe('b')

    expect(port.openApprovalView('b', 'record-b')).toBe(true)
    expect(second).toHaveBeenCalledTimes(2)
    port.dispose()
    port.dispose()
    expect(source.listeners.size).toBe(0)
    expect(port.getCurrentSessionId()).toBeNull()
    expect(port.getPendingRecordId('b')).toBeNull()
    const afterDispose = vi.fn()
    const off = port.subscribe(afterDispose)
    off()
    expect(source.listeners.size).toBe(0)
    expect(port.openApprovalView('b', 'late')).toBe(false)
    expect(setViewCalls.length).toBe(1)
    source.setKey('c')
    expect(afterDispose).not.toHaveBeenCalled()
  })
})
