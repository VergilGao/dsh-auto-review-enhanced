import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { CONSECUTIVE_DENIAL_LIMIT, DENIAL_WINDOW_MS } from '../../src/core/approval/denial-window'
import { createHostController } from '../../src/host/app/create-host'
import { HISTORY_DOMAIN_NAME, PRESET_KEY } from '../../src/shared/identity'
import type { HistoryRecord } from '../../src/shared/history'
import {
  DEFAULTS,
  SETTINGS_FIELDS,
  SETTINGS_LIMITS,
  type Settings,
} from '../../src/shared/settings'
type NextFn = () => Promise<unknown>
type StreamItem = (request: Record<string, unknown>) => AsyncIterable<unknown>

interface HandlerEntry {
  fn: (...args: unknown[]) => unknown
  options: unknown
}

class FakeTable {
  readonly values = new Map<string, unknown>()
  putError: Error | undefined

  get(key: string): unknown {
    return this.values.get(key)
  }

  async put(key: string, value: unknown): Promise<void> {
    if (this.putError !== undefined) throw this.putError
    this.values.set(key, value)
  }
}

function deferred(): { promise: Promise<void>; resolve(): void } {
  let resolve!: () => void
  const promise = new Promise<void>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

async function* verdictChunks(
  decision: 'allow' | 'deny',
  reason: string,
  usage: unknown = { inputTokens: 120, outputTokens: 12 },
): AsyncGenerator<unknown> {
  const args = JSON.stringify({ decision, reason })
  yield { type: 'block-start', index: 0, blockType: 'tool-call' }
  yield { type: 'tool-call-delta', index: 0, id: 'verdict-call', name: 'structured_output', argumentsDelta: args }
  yield {
    type: 'block-end',
    index: 0,
    block: { type: 'tool-call', id: 'verdict-call', name: 'structured_output', arguments: args },
  }
  if (usage !== undefined) yield { type: 'usage', usage }
  yield { type: 'finish', reason: { kind: 'stop' } }
}

function verdictStream(decision: 'allow' | 'deny', reason: string, usage?: unknown): StreamItem {
  return () => verdictChunks(decision, reason, usage)
}

function plainTextStream(text: string): StreamItem {
  return async function* () {
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

function deferredVerdict(decision: 'allow' | 'deny', reason: string) {
  const gate = deferred()
  const item: StreamItem = async function* () {
    await gate.promise
    yield* verdictChunks(decision, reason)
  }
  return { item, release: () => gate.resolve() }
}

const failingStream = (message = 'provider stream failed'): StreamItem =>
  async function* () {
    yield { type: 'block-start', index: 0, blockType: 'text' }
    throw new Error(message)
  }

interface HarnessOptions {
  settings?: Partial<Settings>
  preset?: string | null
  storageOpenError?: Error
  failOnEvent?: string
  existingPreset?: boolean
  createController?: boolean
}

function createHarness(options: HarnessOptions = {}) {
  const configState: Record<string, unknown> = {
    ...DEFAULTS,
    reviewerProvider: 'provider-a',
    reviewerModel: 'model-a',
    ...(options.settings ?? {}),
  }
  const config: Record<string, { get(): unknown }> = {}
  for (const field of SETTINGS_FIELDS) config[field] = { get: () => configState[field] }

  const handlers = new Map<string, HandlerEntry[]>()
  const cleanupLog: string[] = []
  const logs: string[] = []
  let catalogChanges = 0
  let presetLookupFailure: Error | undefined
  const presets: Record<string, unknown> = {
    'native-read-only': { sandbox: 'read-only', approval: 'never', name: 'Read only', description: 'Native' },
  }
  if (options.existingPreset === true) presets[PRESET_KEY] = { foreign: true }
  const presetBySession = new Map<string, string>()
  if (options.preset !== null) presetBySession.set('session-1', options.preset ?? PRESET_KEY)

  const clock = { now: 1_000_000 }
  let idCounter = 0
  const table = new FakeTable()
  const storageSpecs: unknown[] = []
  let domainClosed = 0
  const storageDomain = {
    async open(spec: unknown) {
      storageSpecs.push(spec)
      if (options.storageOpenError !== undefined) throw options.storageOpenError
      return {
        table(name: string) {
          if (name !== 'sessions') throw new Error(`unexpected history table ${name}`)
          return table
        },
        close() {
          domainClosed += 1
          cleanupLog.push('domain-close')
        },
      }
    },
  }

  const events: unknown[] = [
    { seq: 1, type: 'user/message', data: { source: { kind: 'user' }, content: 'Please run the test suite.' } },
  ]
  for (let index = 1; index <= 8; index += 1) {
    events.push({
      seq: index + 1,
      type: 'tool/call',
      data: { callId: `call-${index}`, name: 'pwsh', arguments: JSON.stringify({ command: 'npm test' }) },
    })
  }
  const session = {
    id: 'session-1',
    snapshotEvents: () => events,
    readEvents: async () => events,
  }
  const agent = {
    session,
    options: { provider: 'provider-a', model: 'model-a', reasoningEffort: '' },
  }

  const ensure = vi.fn(async (..._args: readonly unknown[]): Promise<string> => '/workspace/demo')
  const tools = { get: () => undefined }
  const streams: StreamItem[] = []
  const llmCalls: Record<string, unknown>[] = []
  const streamWaiters: Array<{ count: number; resolve(): void }> = []
  let listProvidersImpl: () => Promise<unknown> = async () => ['provider-a']
  let listModelsImpl: (provider: string) => Promise<unknown> = async (_provider) => ['model-a', 'model-b']
  const llm = {
    listProviders: () => listProvidersImpl(),
    listModels: (provider: string) => listModelsImpl(provider),
    stream(request: Record<string, unknown>) {
      llmCalls.push(request)
      for (let index = streamWaiters.length - 1; index >= 0; index -= 1) {
        const waiter = streamWaiters[index]
        if (waiter !== undefined && llmCalls.length >= waiter.count) {
          streamWaiters.splice(index, 1)
          waiter.resolve()
        }
      }
      const item = streams.shift()
      return item === undefined ? verdictStream('allow', 'The call is read-only and allowed.')(request) : item(request)
    },
  }

  const permissionPresets = {
    presets,
    emitCatalogChanged() {
      catalogChanges += 1
      cleanupLog.push('catalog-changed')
    },
    current(sessionValue: unknown): string | undefined {
      if (presetLookupFailure !== undefined) throw presetLookupFailure
      if (typeof sessionValue !== 'object' || sessionValue === null) return undefined
      const id = (sessionValue as { id?: unknown }).id
      return typeof id === 'string' ? presetBySession.get(id) : undefined
    },
  }

  const on = (name: string, fn: (...args: unknown[]) => unknown, onOptions?: { prepend?: boolean }) => {
    if (options.failOnEvent === name) throw new Error(`${name} listener registration failed`)
    const list = handlers.get(name) ?? []
    const entry: HandlerEntry = { fn, options: onOptions }
    if (onOptions?.prepend === true) list.unshift(entry)
    else list.push(entry)
    handlers.set(name, list)
    return () => {
      const index = list.indexOf(entry)
      if (index >= 0) {
        list.splice(index, 1)
        cleanupLog.push(`unsubscribe:${name}`)
      }
    }
  }
  const effectDisposers: Array<() => unknown> = []
  const effect = (execute: () => unknown, _label?: string) => {
    const result = execute()
    if (typeof result === 'function') effectDisposers.push(result as () => unknown)
    return () => {}
  }

  const ctx: Record<string, unknown> = {
    permissionPresets,
    workingDirectory: { ensure },
    llm,
    tools,
    storageDomain,
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    on,
    effect,
  }
  ctx.get = (name: string): unknown => ctx[name]

  const controller =
    options.createController === false
      ? undefined
      : createHostController({
          ctx,
          config,
          runtime: {
            now: () => clock.now,
            newId: () => `record-${(idCounter += 1)}`,
            logger: {
              debug: (message: string) => logs.push(`debug:${message}`),
              info: (message: string) => logs.push(`info:${message}`),
              warn: (message: string) => logs.push(`warn:${message}`),
              error: (message: string) => logs.push(`error:${message}`),
            },
          },
        })

  return {
    ctx,
    config,
    configState,
    permissionPresets,
    presets,
    presetBySession,
    handlers,
    ensure,
    llm,
    llmCalls,
    streams,
    table,
    storageSpecs,
    effectDisposers,
    cleanupLog,
    logs,
    controller,
    agent,
    session,
    events,
    clock,
    get catalogChanges() {
      return catalogChanges
    },
    get domainClosed() {
      return domainClosed
    },
    setLists(providers: () => Promise<unknown>, models: (provider: string) => Promise<unknown>) {
      listProvidersImpl = providers
      listModelsImpl = models
    },
    setPresetLookupFailure(error: Error | undefined) {
      presetLookupFailure = error
    },
    waitForStreams(count: number): Promise<void> {
      if (llmCalls.length >= count) return Promise.resolve()
      return new Promise<void>((resolve) => {
        streamWaiters.push({ count, resolve })
      })
    },
  }
}

type Harness = ReturnType<typeof createHarness>

function controllerOf(harness: Harness): {
  ready: Promise<void>
  dispose(): Promise<void>
} {
  const controller = harness.controller
  if (controller === undefined) throw new Error('harness has no controller')
  return controller
}

function approvalEntry(harness: Harness): HandlerEntry {
  const list = harness.handlers.get('approval/request') ?? []
  expect(list).toHaveLength(1)
  const entry = list[0]
  if (entry === undefined) throw new Error('approval listener is not registered')
  return entry
}

function postExecuteEntry(harness: Harness): HandlerEntry {
  const list = harness.handlers.get('tools/post-execute') ?? []
  expect(list).toHaveLength(1)
  const entry = list[0]
  if (entry === undefined) throw new Error('post-execute listener is not registered')
  return entry
}

async function requestApproval(
  harness: Harness,
  request: { callId?: string | null; toolName?: string; reason?: string; signal?: AbortSignal } = {},
  next: NextFn = vi.fn(async () => 'rejected'),
) {
  const handler = approvalEntry(harness).fn as unknown as (
    req: unknown,
    next: NextFn,
  ) => Promise<unknown>
  const callId = request.callId === undefined ? 'call-1' : request.callId
  const outcome = await handler(
    {
      agent: harness.agent,
      toolName: request.toolName ?? 'pwsh',
      ...(callId === null ? {} : { callId }),
      reason: request.reason ?? 'Run the test command.',
      ...(request.signal === undefined ? {} : { signal: request.signal }),
    },
    next,
  )
  return { outcome, next }
}

const NATIVE_ERROR = { isError: true, content: [{ type: 'text', text: 'Native tool error: the user rejected this call.' }] }

async function postExecute(
  harness: Harness,
  options: {
    callId?: string | null
    result?: unknown
    decision?: unknown
    agent?: unknown
  } = {},
) {
  const handler = postExecuteEntry(harness).fn as unknown as (
    exec: unknown,
    result: unknown,
    next: NextFn,
  ) => Promise<unknown>
  const callId = options.callId === undefined ? 'call-1' : options.callId
  const decision = options.decision ?? { kind: 'accept', content: [{ type: 'text', text: 'native error content' }] }
  const next = vi.fn(async () => decision)
  const outcome = await handler(
    {
      agent: options.agent === undefined ? harness.agent : options.agent,
      callId: callId === null ? undefined : callId,
      name: 'pwsh',
      arguments: { command: 'npm test' },
    },
    options.result ?? NATIVE_ERROR,
    next,
  )
  return { decision: outcome as Record<string, unknown>, next }
}

function recordsFor(harness: Harness, sessionId = 'session-1'): HistoryRecord[] {
  const key = createHash('sha256').update(sessionId).digest('hex')
  const value = harness.table.values.get(key) as { records?: HistoryRecord[] } | undefined
  return value?.records ?? []
}

function lastRecord(harness: Harness, sessionId = 'session-1'): HistoryRecord {
  const records = recordsFor(harness, sessionId)
  const record = records[0]
  if (record === undefined) throw new Error('no history record was written')
  return record
}

const controllers: Array<{ dispose(): Promise<void> }> = []
function track(harness: Harness): Harness {
  controllers.push(controllerOf(harness))
  return harness
}

afterEach(async () => {
  for (const controller of controllers.splice(0)) await controller.dispose()
})

describe('host controller lifecycle', () => {
  it('registers its preset, prepended listeners and real history, then disposes idempotently in order', async () => {
    const harness = track(createHarness())
    await controllerOf(harness).ready

    expect(harness.presets[PRESET_KEY]).toEqual({
      sandbox: 'workspace-write',
      approval: 'ask',
      name: 'Auto review (workspace)',
      description: expect.any(String),
    })
    expect(harness.presets['native-read-only']).toEqual({
      sandbox: 'read-only',
      approval: 'never',
      name: 'Read only',
      description: 'Native',
    })
    expect(harness.catalogChanges).toBe(1)
    expect(approvalEntry(harness).options).toEqual({ prepend: true })
    expect(postExecuteEntry(harness).options).toEqual({ prepend: true })
    expect(harness.storageSpecs).toHaveLength(1)
    expect(harness.storageSpecs[0]).toMatchObject({
      name: HISTORY_DOMAIN_NAME,
      layout: 'per-record',
      tables: { sessions: { valueSchema: expect.anything() } },
    })

    const first = controllerOf(harness).dispose()
    const second = controllerOf(harness).dispose()
    await Promise.all([first, second])
    await controllerOf(harness).dispose()

    expect(harness.presets).not.toHaveProperty(PRESET_KEY)
    expect(harness.presets['native-read-only']).toBeDefined()
    expect(harness.handlers.get('approval/request') ?? []).toHaveLength(0)
    expect(harness.handlers.get('tools/post-execute') ?? []).toHaveLength(0)
    expect(harness.domainClosed).toBe(1)
    expect(harness.cleanupLog).toEqual([
      'catalog-changed', // registration notification
      'unsubscribe:approval/request',
      'unsubscribe:tools/post-execute',
      'catalog-changed', // removal notification
      'domain-close',
    ])
  })

  it.each(['approval/request', 'tools/post-execute'] as const)(
    'rolls back the preset, listeners and history when %s registration fails',
    async (failOnEvent) => {
      const harness = createHarness({ failOnEvent })
      await expect(controllerOf(harness).ready).rejects.toThrow(`${failOnEvent} listener registration failed`)

      expect(harness.presets).not.toHaveProperty(PRESET_KEY)
      expect(harness.presets['native-read-only']).toBeDefined()
      expect(harness.handlers.get('approval/request') ?? []).toHaveLength(0)
      expect(harness.handlers.get('tools/post-execute') ?? []).toHaveLength(0)
      expect(harness.domainClosed).toBe(1)
      await expect(controllerOf(harness).dispose()).resolves.toBeUndefined()
      expect(harness.domainClosed).toBe(1)
    },
  )

  it('rolls back history and registers no listeners when the preset key is already owned by someone else', async () => {
    const harness = createHarness({ existingPreset: true })
    await expect(controllerOf(harness).ready).rejects.toThrow('already registered')
    expect(harness.presets[PRESET_KEY]).toEqual({ foreign: true })
    expect(harness.handlers.get('approval/request') ?? []).toHaveLength(0)
    expect(harness.handlers.get('tools/post-execute') ?? []).toHaveLength(0)
    expect(harness.domainClosed).toBe(1)
    await controllerOf(harness).dispose()
  })

  it.each(['missing-current', 'missing-service'] as const)(
    'refuses to activate and rolls back when permission preset lookup is unavailable at startup (%s)',
    async (mode) => {
      const harness = createHarness({ createController: false })
      if (mode === 'missing-current') {
        ;(harness.permissionPresets as { current?: unknown }).current = undefined
      } else {
        harness.ctx.permissionPresets = undefined
      }
      const controller = createHostController({
        ctx: harness.ctx,
        config: harness.config,
        runtime: {
          now: () => harness.clock.now,
        },
      })

      await expect(controller.ready).rejects.toThrow('permission preset lookup is unavailable')
      expect(harness.presets[PRESET_KEY]).toBeUndefined()
      expect(harness.presets['native-read-only']).toBeDefined()
      expect(harness.handlers.get('approval/request') ?? []).toHaveLength(0)
      expect(harness.handlers.get('tools/post-execute') ?? []).toHaveLength(0)
      expect(harness.domainClosed).toBe(1)
      await expect(controller.dispose()).resolves.toBeUndefined()
    },
  )

  it('keeps permissions and listeners available when history cannot open and fails closed on every allow', async () => {
    const harness = track(createHarness({ storageOpenError: new Error('storage unavailable') }))
    await expect(controllerOf(harness).ready).resolves.toBeUndefined()
    expect(harness.presets).toHaveProperty(PRESET_KEY)
    expect(approvalEntry(harness).options).toEqual({ prepend: true })

    harness.streams.push(verdictStream('allow', 'Looks safe.'))
    const human = await requestApproval(harness, { callId: 'call-1' })
    expect(human.outcome).toBe('rejected')
    expect(human.next).toHaveBeenCalledTimes(1)

    harness.streams.push(verdictStream('allow', 'Looks safe again.'))
    harness.configState.failurePolicy = 'deny'
    const denied = await requestApproval(harness, { callId: 'call-2' })
    expect(denied.outcome).toBe('rejected')
    expect(denied.next).not.toHaveBeenCalled()

    const feedback = await postExecute(harness, { callId: 'call-2' })
    expect(feedback.decision.kind).toBe('accept')
    const content = feedback.decision.content as Array<{ text?: string }>
    expect(content[0]?.text).toContain(
      'failure policy rejected this call without human review',
    )
    expect(content[0]?.text).toContain('failurePolicy=deny')
    expect(harness.logs.some((line) => line.includes('approval history unavailable'))).toBe(true)
  })
})

describe('host approval boundary and feedback', () => {
  it('bypasses everything with raw next for other presets and re-queries the current preset', async () => {
    const harness = track(createHarness({ preset: 'native-read-only' }))
    await controllerOf(harness).ready

    const rawNext = vi.fn(async () => 'allowed-once' as const)
    const bypassed = await requestApproval(harness, {}, rawNext)
    expect(bypassed.outcome).toBe('allowed-once')
    expect(rawNext).toHaveBeenCalledTimes(1)
    expect(harness.llmCalls).toHaveLength(0)
    expect(harness.ensure).not.toHaveBeenCalled()
    expect(recordsFor(harness)).toHaveLength(0)

    harness.presetBySession.set('session-1', PRESET_KEY)
    harness.streams.push(verdictStream('allow', 'Reviewed and allowed once.'))
    const reviewedNext = vi.fn(async () => 'rejected' as const)
    const reviewed = await requestApproval(harness, {}, reviewedNext)
    expect(reviewed.outcome).toBe('allowed-once')
    expect(reviewedNext).not.toHaveBeenCalled()
    expect(harness.llmCalls).toHaveLength(1)
    expect(harness.ensure).toHaveBeenCalledTimes(1)

    harness.presetBySession.set('session-1', 'native-read-only')
    const rawAfterSwitch = vi.fn(async () => 'cancelled' as const)
    const afterSwitch = await requestApproval(harness, {}, rawAfterSwitch)
    expect(afterSwitch.outcome).toBe('cancelled')
    expect(rawAfterSwitch).toHaveBeenCalledTimes(1)
    expect(harness.llmCalls).toHaveLength(1)
  })

  it('fails closed with unavailable and never calls raw next when preset lookup fails during an approval request', async () => {
    const harness = track(createHarness())
    await controllerOf(harness).ready

    harness.setPresetLookupFailure(new Error('preset service exploded'))
    const throwingNext = vi.fn(async () => 'allowed-once' as const)
    const throwing = await requestApproval(harness, { callId: 'call-1' }, throwingNext)
    expect(throwing.outcome).toBe('unavailable')
    expect(throwingNext).not.toHaveBeenCalled()
    expect(harness.llmCalls).toHaveLength(0)
    expect(recordsFor(harness)).toHaveLength(0)
    expect(harness.logs.some((line) => line.includes('permission preset lookup failed'))).toBe(true)

    harness.setPresetLookupFailure(undefined)
    ;(harness.permissionPresets as { current?: unknown }).current = undefined
    const missingNext = vi.fn(async () => 'allowed-once' as const)
    const missing = await requestApproval(harness, { callId: 'call-2' }, missingNext)
    expect(missing.outcome).toBe('unavailable')
    expect(missingNext).not.toHaveBeenCalled()
    expect(harness.llmCalls).toHaveLength(0)
    expect(recordsFor(harness)).toHaveLength(0)
  })

  it('allows a selected approval only for the reviewed call and records reviewer usage through real history', async () => {
    const harness = track(createHarness())
    await controllerOf(harness).ready

    harness.streams.push(verdictStream('allow', 'The test command is safe.'))
    const firstNext = vi.fn(async () => 'rejected' as const)
    const first = await requestApproval(harness, { callId: 'call-1' }, firstNext)
    expect(first.outcome).toBe('allowed-once')
    expect(firstNext).not.toHaveBeenCalled()
    expect(harness.llmCalls).toHaveLength(1)
    expect(harness.ensure).toHaveBeenCalledTimes(1)

    const request = harness.llmCalls[0]
    expect(request).toMatchObject({
      provider: 'provider-a',
      model: 'model-a',
      sessionId: 'session-1-auto-reviewer',
    })
    const declared = (request?.tools ?? []) as Array<{ name?: string }>
    expect(declared.map((tool) => tool.name)).toContain('structured_output')

    const firstRecord = lastRecord(harness)
    expect(firstRecord).toMatchObject({
      sessionId: 'session-1',
      toolName: 'pwsh',
      callId: 'call-1',
      approvalReason: 'Run the test command.',
      status: 'settled',
      outcome: 'allowed-once',
      decidedBy: 'reviewer',
      verdict: { decision: 'allow', reason: 'The test command is safe.' },
      model: { provider: 'provider-a', model: 'model-a', reasoningEffort: '' },
      usage: { inputTokens: 120, outputTokens: 12 },
    })
    expect(firstRecord.config).toMatchObject({ failurePolicy: 'ask-human', recentUserMessages: 6 })
    expect(firstRecord.config).not.toHaveProperty('historyLimit')
    expect(firstRecord.arguments).toContain('npm test')
    expect(firstRecord.diagnostics).toMatchObject({
      schemaVersion: 1,
      attempts: [
        {
          request: 1,
          phase: 'initial',
          finish: 'stop',
          outcome: 'accepted',
          verdictSource: 'tool-call',
          normalizations: [],
          failureDetail: null,
          blocks: { text: 0, reasoning: 0, toolCalls: 1 },
        },
      ],
    })
    expect(firstRecord.diagnostics?.attempts[0]?.toolCalls[0]).toMatchObject({
      name: 'structured_output',
      argsFingerprint: expect.stringMatching(/^[0-9a-f]{16}$/),
    })
    expect(JSON.stringify(firstRecord.diagnostics)).not.toContain('The test command is safe.')

    harness.streams.push(verdictStream('allow', 'The second call is safe too.'))
    const second = await requestApproval(harness, { callId: 'call-2' }, vi.fn(async () => 'rejected' as const))
    expect(second.outcome).toBe('allowed-once')
    expect(harness.llmCalls).toHaveLength(2)
    expect(recordsFor(harness)).toHaveLength(2)
  })

  it('accepts one complete fenced JSON plain-text verdict on the first request and records diagnostics', async () => {
    const harness = track(createHarness())
    await controllerOf(harness).ready
    const verdict = { decision: 'allow', reason: 'Tests only; no destructive effect.' }
    harness.streams.push(plainTextStream(`\`\`\`json\n${JSON.stringify(verdict)}\n\`\`\``))

    const outcome = await requestApproval(harness, { callId: 'call-1' })

    expect(outcome.outcome).toBe('allowed-once')
    expect(outcome.next).not.toHaveBeenCalled()
    expect(harness.llmCalls).toHaveLength(1)
    const record = lastRecord(harness)
    expect(record.verdict).toEqual(verdict)
    expect(record.outcome).toBe('allowed-once')
    expect(record.decidedBy).toBe('reviewer')
    expect(record.diagnostics).toMatchObject({
      schemaVersion: 1,
      attempts: [
        {
          request: 1,
          phase: 'initial',
          finish: 'stop',
          outcome: 'accepted',
          verdictSource: 'plain-text',
          textShape: 'json-fenced',
          normalizations: ['strip-json-fence'],
          failureDetail: null,
        },
      ],
    })
    expect(JSON.stringify(record.diagnostics)).not.toContain(verdict.reason)
  })

  it('records reviewer denials and prepends the notice once to block and accept results while preserving native content', async () => {
    const harness = track(createHarness())
    await controllerOf(harness).ready

    harness.streams.push(verdictStream('deny', 'Deleting the workspace is destructive.'))
    const blocked = await requestApproval(harness, { callId: 'call-1' })
    expect(blocked.outcome).toBe('rejected')
    expect(blocked.next).not.toHaveBeenCalled()
    expect(lastRecord(harness)).toMatchObject({
      outcome: 'rejected',
      decidedBy: 'reviewer',
      verdict: { decision: 'deny', reason: 'Deleting the workspace is destructive.' },
    })

    const nativeFeedback = [{ type: 'text', text: 'native block feedback' }]
    const block = await postExecute(harness, {
      callId: 'call-1',
      decision: { kind: 'block', feedback: nativeFeedback, info: { code: 'DENIED' } },
    })
    expect(block.decision.kind).toBe('block')
    expect(block.decision.info).toEqual({ code: 'DENIED' })
    const feedback = block.decision.feedback as Array<{ type: string; text?: string }>
    expect(feedback[0]?.type).toBe('text')
    expect(feedback[0]?.text).toContain('reviewer model automatically denied this call')
    expect(feedback[0]?.text).toContain('no human reviewed the denial')
    expect(feedback[0]?.text).toContain('Deleting the workspace is destructive.')
    expect(feedback[1]).toEqual({ type: 'text', text: 'native block feedback' })
    expect(nativeFeedback).toHaveLength(1)

    const repeated = await postExecute(harness, {
      callId: 'call-1',
      decision: { kind: 'block', feedback: nativeFeedback },
    })
    expect(repeated.decision).toEqual({ kind: 'block', feedback: nativeFeedback })

    harness.streams.push(verdictStream('deny', 'Writing outside the workspace is unsafe.'))
    const accepted = await requestApproval(harness, { callId: 'call-2' })
    expect(accepted.outcome).toBe('rejected')
    // 同 callId 的另一会话不得拿到本会话的自动拒绝理由，也不得消费它。
    const foreignSession = await postExecute(harness, {
      callId: 'call-2',
      agent: { session: { id: 'session-2' }, options: {} },
      decision: { kind: 'accept', content: [{ type: 'text', text: 'other session native error' }] },
    })
    expect(foreignSession.decision).toEqual({
      kind: 'accept',
      content: [{ type: 'text', text: 'other session native error' }],
    })
    const nativeResult = [{ type: 'text', text: 'Native tool error from the rejected call.' }]
    const accept = await postExecute(harness, {
      callId: 'call-2',
      result: { isError: true, content: nativeResult },
      decision: { kind: 'accept' },
    })
    expect(accept.decision.kind).toBe('accept')
    const content = accept.decision.content as Array<{ type: string; text?: string }>
    expect(content[0]?.text).toContain('Writing outside the workspace is unsafe.')
    expect(content[1]).toEqual({ type: 'text', text: 'Native tool error from the rejected call.' })
    expect(nativeResult).toHaveLength(1)
  })

  it('distinguishes direct human rejection and adds no notice for cancellation or unavailability', async () => {
    const harness = track(createHarness({ settings: { reviewerProvider: '', reviewerModel: '' } }))
    await controllerOf(harness).ready

    for (const [index, outcome] of (['rejected', 'cancelled', 'unavailable'] as const).entries()) {
      const callId = `call-${index + 1}`
      const human = await requestApproval(harness, { callId }, vi.fn(async () => outcome))
      expect(human.outcome).toBe(outcome)
      expect(human.next).toHaveBeenCalledTimes(1)
      const native = { kind: 'block', feedback: [{ type: 'text', text: 'native human feedback' }] }
      const result = await postExecute(harness, { callId, decision: native })
      if (outcome === 'rejected') {
        expect(result.decision).not.toBe(native)
        const feedback = result.decision.feedback as Array<{ type?: string; text?: string }>
        expect(feedback).toHaveLength(2)
        expect(feedback[0]?.text).toContain(
          'human reviewer directly rejected this call',
        )
        expect(feedback[0]?.text).toContain('no reviewer-model denial')
        expect(feedback[1]).toEqual({
          type: 'text',
          text: 'native human feedback',
        })
      } else {
        expect(result.decision).toBe(native)
        expect(result.decision).toEqual(native)
      }
    }
    expect(harness.llmCalls).toHaveLength(0)

    const humanAllowed = await requestApproval(
      harness,
      { callId: 'call-5' },
      vi.fn(async () => 'allowed-once'),
    )
    expect(humanAllowed.outcome).toBe('allowed-once')
    const humanAllowedFeedback = await postExecute(harness, { callId: 'call-5' })
    expect(humanAllowedFeedback.decision).toEqual({
      kind: 'accept',
      content: [{ type: 'text', text: 'native error content' }],
    })

    // 自动拒绝：先遇到成功结果不消费理由，再遇到畸形错误结果仍安全附加一次。
    harness.configState.reviewerProvider = 'provider-a'
    harness.configState.reviewerModel = 'model-a'
    harness.streams.push(verdictStream('deny', 'Automatic denial reason.'))
    const denied = await requestApproval(harness, { callId: 'call-4' })
    expect(denied.outcome).toBe('rejected')

    const success = { kind: 'block', feedback: [{ type: 'text', text: 'success block' }] }
    const onSuccess = await postExecute(harness, {
      callId: 'call-4',
      result: { isError: false, content: [{ type: 'text', text: 'ok' }] },
      decision: success,
    })
    expect(onSuccess.decision).toBe(success)

    const missingCallId = await postExecute(harness, {
      callId: null,
      result: { isError: true, content: [{ type: 'text', text: 'no call id' }] },
      decision: { kind: 'accept' },
    })
    expect(missingCallId.decision).toEqual({ kind: 'accept' })

    const malformed = await postExecute(harness, {
      callId: 'call-4',
      result: { isError: true, content: 'not-an-array' },
      decision: { kind: 'accept', content: { malformed: true } },
    })
    expect(malformed.decision.kind).toBe('accept')
    const added = malformed.decision.content as Array<{ type: string; text?: string }>
    expect(added).toHaveLength(1)
    expect(added[0]?.text).toContain('Automatic denial reason.')

    const afterConsume = { kind: 'accept', content: [{ type: 'text', text: 'native' }] }
    const second = await postExecute(harness, { callId: 'call-4', decision: afterConsume })
    expect(second.decision).toBe(afterConsume)
  })

  it('delegates reviewer failures to a human under ask-human and auto-denies them under deny with feedback', async () => {
    const harness = track(createHarness({ settings: { failurePolicy: 'ask-human' } }))
    await controllerOf(harness).ready

    harness.streams.push(failingStream('provider exploded'))
    const human = await requestApproval(harness, { callId: 'call-1' }, vi.fn(async () => 'rejected'))
    expect(human.outcome).toBe('rejected')
    expect(human.next).toHaveBeenCalledTimes(1)
    expect(lastRecord(harness)).toMatchObject({
      outcome: 'rejected',
      decidedBy: 'human',
      failureCode: 'REVIEWER_FAILED',
      delegationReason: 'review-failed',
    })
    const humanFeedback = await postExecute(harness, { callId: 'call-1' })
    const humanContent = humanFeedback.decision.content as Array<{ type?: string; text?: string }>
    expect(humanContent).toHaveLength(2)
    expect(humanContent[0]?.text).toContain(
      'human reviewer directly rejected this call',
    )
    expect(humanContent[1]).toEqual({
      type: 'text',
      text: 'native error content',
    })

    harness.configState.failurePolicy = 'deny'
    harness.streams.push(failingStream('provider exploded again'))
    const denied = await requestApproval(harness, { callId: 'call-2' }, vi.fn(async () => 'allowed-once'))
    expect(denied.outcome).toBe('rejected')
    expect(denied.next).not.toHaveBeenCalled()
    expect(lastRecord(harness)).toMatchObject({
      outcome: 'rejected',
      decidedBy: 'failure-policy',
      failureCode: 'REVIEWER_FAILED',
    })
    const auto = await postExecute(harness, { callId: 'call-2' })
    const notice = (auto.decision.content as Array<{ text?: string }>)[0]
    expect(notice?.text).toContain('failure policy rejected this call without human review')
    expect(notice?.text).toContain('failurePolicy=deny')
  })

  it('sends reviewer denials to human review when configured and distinguishes upheld denials', async () => {
    const harness = track(createHarness({ settings: { reviewerDenyPolicy: 'ask-human' } }))
    await controllerOf(harness).ready

    harness.streams.push(verdictStream('deny', 'The reviewer believes this changes protected data.'))
    const upheld = await requestApproval(harness, { callId: 'call-1' }, vi.fn(async () => 'rejected'))
    expect(upheld.outcome).toBe('rejected')
    expect(upheld.next).toHaveBeenCalledTimes(1)
    expect(lastRecord(harness)).toMatchObject({
      outcome: 'rejected',
      decidedBy: 'human',
      delegationReason: 'reviewer-denied',
      verdict: { decision: 'deny', reason: 'The reviewer believes this changes protected data.' },
    })
    const feedback = await postExecute(harness, { callId: 'call-1' })
    const notice = (feedback.decision.content as Array<{ text?: string }>)[0]
    expect(notice?.text).toContain('reviewer model denied this call')
    expect(notice?.text).toContain('a human reviewed that denial and still rejected it')
    expect(notice?.text).toContain('The reviewer believes this changes protected data.')

    harness.streams.push(verdictStream('deny', 'The reviewer was overly cautious.'))
    const overridden = await requestApproval(harness, { callId: 'call-2' }, vi.fn(async () => 'allowed-once'))
    expect(overridden.outcome).toBe('allowed-once')
    expect(overridden.next).toHaveBeenCalledTimes(1)
    expect(lastRecord(harness)).toMatchObject({
      outcome: 'allowed-once',
      decidedBy: 'human',
      delegationReason: 'reviewer-denied',
      verdict: { decision: 'deny', reason: 'The reviewer was overly cautious.' },
    })
    const allowedFeedback = await postExecute(harness, { callId: 'call-2' })
    expect(allowedFeedback.decision).toEqual({
      kind: 'accept',
      content: [{ type: 'text', text: 'native error content' }],
    })
  })

  it('delegates unavailable reviewer routes to a human regardless of failurePolicy', async () => {
    const harness = track(createHarness({ settings: { failurePolicy: 'deny' } }))
    await controllerOf(harness).ready
    harness.setLists(
      async () => [],
      async () => [],
    )

    const result = await requestApproval(harness, { callId: 'call-1' }, vi.fn(async () => 'rejected'))
    expect(result.outcome).toBe('rejected')
    expect(result.next).toHaveBeenCalledTimes(1)
    expect(lastRecord(harness)).toMatchObject({
      decidedBy: 'human',
      failureCode: 'REVIEWER_MODEL_UNAVAILABLE',
      delegationReason: 'reviewer-model-unavailable',
    })
    const feedback = await postExecute(harness, { callId: 'call-1' })
    const content = feedback.decision.content as Array<{ type?: string; text?: string }>
    expect(feedback.decision.kind).toBe('accept')
    expect(content).toHaveLength(2)
    expect(content[0]?.text).toContain('human reviewer directly rejected this call')
    expect(content[1]).toEqual({ type: 'text', text: 'native error content' })
  })

  it('cancels an already aborted approval without calling the reviewer or the human answerer', async () => {
    const harness = track(createHarness())
    await controllerOf(harness).ready
    const abort = new AbortController()
    abort.abort()

    const result = await requestApproval(
      harness,
      { callId: 'call-1', signal: abort.signal },
      vi.fn(async () => 'allowed-once'),
    )
    expect(result.outcome).toBe('cancelled')
    expect(result.next).not.toHaveBeenCalled()
    expect(harness.llmCalls).toHaveLength(0)
    expect(lastRecord(harness)).toMatchObject({
      outcome: 'cancelled',
      decidedBy: 'system',
    })
  })

  it('cancels an in-flight review on abort without auto-allowing or calling the human answerer', async () => {
    const harness = track(createHarness())
    await controllerOf(harness).ready
    const pending = deferredVerdict('allow', 'Would have been allowed without the abort.')
    harness.streams.push(pending.item)
    const abort = new AbortController()
    const rawNext = vi.fn(async () => 'allowed-once')

    const outcome = requestApproval(
      harness,
      { callId: 'call-1', signal: abort.signal },
      rawNext,
    )
    await harness.waitForStreams(1)
    abort.abort()
    pending.release()

    expect((await outcome).outcome).toBe('cancelled')
    expect(rawNext).not.toHaveBeenCalled()
    expect(lastRecord(harness)).toMatchObject({
      status: 'settled',
      outcome: 'cancelled',
      decidedBy: 'system',
    })
    const feedback = await postExecute(harness, { callId: 'call-1' })
    expect(feedback.decision).toEqual({
      kind: 'accept',
      content: [{ type: 'text', text: 'native error content' }],
    })
  })

  it('never grants an automatic allow when history persistence fails', async () => {
    const harness = track(createHarness({ settings: { failurePolicy: 'ask-human' } }))
    await controllerOf(harness).ready
    harness.table.putError = new Error('disk full')

    harness.streams.push(verdictStream('allow', 'Looks safe but cannot be recorded.'))
    const human = await requestApproval(harness, { callId: 'call-1' }, vi.fn(async () => 'rejected'))
    expect(human.outcome).toBe('rejected')
    expect(human.next).toHaveBeenCalledTimes(1)
    expect(recordsFor(harness)).toHaveLength(0)

    harness.configState.failurePolicy = 'deny'
    harness.streams.push(verdictStream('allow', 'Looks safe but still cannot be recorded.'))
    const autoDenied = await requestApproval(
      harness,
      { callId: 'call-2' },
      vi.fn(async () => 'allowed-once'),
    )
    expect(autoDenied.outcome).toBe('rejected')
    expect(autoDenied.next).not.toHaveBeenCalled()
    const feedback = await postExecute(harness, { callId: 'call-2' })
    const notice = (feedback.decision.content as Array<{ text?: string }>)[0]
    expect(notice?.text).toContain('approval record could not be saved')
    expect(notice?.text).toContain('failurePolicy=deny')
  })

  it('turns evidence failures into human delegation without auto-allowing', async () => {
    const harness = track(createHarness({ settings: { failurePolicy: 'deny' } }))
    await controllerOf(harness).ready
    harness.streams.push(verdictStream('allow', 'Should never be used.'))
    harness.ensure.mockRejectedValueOnce(new Error('working directory missing'))

    const result = await requestApproval(harness, { callId: 'call-1' }, vi.fn(async () => 'rejected'))
    expect(result.outcome).toBe('rejected')
    expect(result.next).toHaveBeenCalledTimes(1)
    expect(harness.llmCalls).toHaveLength(0)
    expect(lastRecord(harness)).toMatchObject({
      decidedBy: 'human',
      delegationReason: 'evidence-unavailable',
      failureCode: 'EVIDENCE_UNAVAILABLE',
    })

    // 异步事件读取抛错同样属于证据不可用：即使 failurePolicy=deny 也只能转人工。
    harness.ensure.mockImplementation(async () => '/workspace/demo')
    harness.session.readEvents = async () => {
      throw new Error('event reader unavailable')
    }
    harness.streams.push(verdictStream('allow', 'Must not be used after a snapshot failure.'))
    const snapshotFailure = await requestApproval(
      harness,
      { callId: 'call-2' },
      vi.fn(async () => 'rejected'),
    )
    expect(snapshotFailure.outcome).toBe('rejected')
    expect(snapshotFailure.next).toHaveBeenCalledTimes(1)
    expect(harness.llmCalls).toHaveLength(0)
  })

  it('treats invalid configuration as human delegation even with failurePolicy=deny', async () => {
    const harness = track(createHarness({ settings: { failurePolicy: 'deny' } }))
    await controllerOf(harness).ready
    harness.configState.reviewerProvider = 'provider-a'
    harness.configState.reviewerModel = ''

    const result = await requestApproval(harness, { callId: 'call-1' }, vi.fn(async () => 'rejected'))
    expect(result.outcome).toBe('rejected')
    expect(result.next).toHaveBeenCalledTimes(1)
    expect(harness.llmCalls).toHaveLength(0)
    expect(lastRecord(harness)).toMatchObject({
      decidedBy: 'human',
      delegationReason: 'configuration-invalid',
      failureCode: 'CONFIGURATION_INVALID',
    })
  })
})

describe('host lifecycle invalidation and denial windows', () => {
  it('discards an in-flight reviewer allow when the configuration changes and delegates to a human', async () => {
    const harness = track(createHarness())
    await controllerOf(harness).ready
    const pending = deferredVerdict('allow', 'Would have been allowed.')
    harness.streams.push(pending.item)

    const rawNext = vi.fn(async () => 'rejected' as const)
    const outcome = requestApproval(harness, { callId: 'call-1' }, rawNext)
    await harness.waitForStreams(1)
    harness.configState.recentUserMessages = 1
    pending.release()

    expect((await outcome).outcome).toBe('rejected')
    expect(rawNext).toHaveBeenCalledTimes(1)
    expect(lastRecord(harness)).toMatchObject({
      status: 'settled',
      outcome: 'rejected',
      decidedBy: 'human',
      delegationReason: 'invalidated',
    })
  })

  it('fails closed with unavailable without raw next when preset lookup breaks after a selected review started', async () => {
    const harness = track(createHarness())
    await controllerOf(harness).ready
    const pending = deferredVerdict('allow', 'Would have been allowed if the preset lookup stayed healthy.')
    harness.streams.push(pending.item)

    const rawNext = vi.fn(async () => 'allowed-once' as const)
    const outcome = requestApproval(harness, { callId: 'call-1' }, rawNext)
    await harness.waitForStreams(1)
    harness.setPresetLookupFailure(new Error('preset lookup broke mid-review'))
    pending.release()

    expect((await outcome).outcome).toBe('unavailable')
    expect(rawNext).not.toHaveBeenCalled()
    expect(harness.llmCalls).toHaveLength(1)
    expect(lastRecord(harness)).toMatchObject({
      status: 'settled',
      outcome: 'unavailable',
      decidedBy: 'human',
      delegationReason: 'invalidated',
    })
    const feedback = await postExecute(harness, { callId: 'call-1' })
    expect(feedback.decision).toEqual({
      kind: 'accept',
      content: [{ type: 'text', text: 'native error content' }],
    })
  })

  it('discards an in-flight allow when the session leaves the plugin preset', async () => {
    const harness = track(createHarness())
    await controllerOf(harness).ready
    const pending = deferredVerdict('allow', 'Would have been allowed.')
    harness.streams.push(pending.item)

    const rawNext = vi.fn(async () => 'rejected' as const)
    const outcome = requestApproval(harness, { callId: 'call-1' }, rawNext)
    await harness.waitForStreams(1)
    harness.presetBySession.set('session-1', 'native-read-only')
    pending.release()

    expect((await outcome).outcome).toBe('rejected')
    expect(rawNext).toHaveBeenCalledTimes(1)
    expect(lastRecord(harness)).toMatchObject({
      outcome: 'rejected',
      decidedBy: 'human',
      delegationReason: 'invalidated',
    })
  })

  it('discards an in-flight allow when the followed agent route changes', async () => {
    const harness = track(
      createHarness({ settings: { reviewerRouteMode: 'follow', reviewerProvider: '', reviewerModel: '' } }),
    )
    await controllerOf(harness).ready
    const pending = deferredVerdict('allow', 'Would have been allowed.')
    harness.streams.push(pending.item)

    const rawNext = vi.fn(async () => 'rejected' as const)
    const outcome = requestApproval(harness, { callId: 'call-1' }, rawNext)
    await harness.waitForStreams(1)
    expect(harness.llmCalls[0]).toMatchObject({ provider: 'provider-a', model: 'model-a' })
    harness.agent.options.model = 'model-b'
    pending.release()

    expect((await outcome).outcome).toBe('rejected')
    expect(rawNext).toHaveBeenCalledTimes(1)
    expect(lastRecord(harness)).toMatchObject({
      outcome: 'rejected',
      decidedBy: 'human',
      delegationReason: 'invalidated',
    })
  })

  it('opens the consecutive-denial window after three reviewer denials and resets it after the window expires', async () => {
    const harness = track(createHarness({ settings: { reviewerModel: 'model-a' } }))
    await controllerOf(harness).ready

    for (let index = 1; index <= CONSECUTIVE_DENIAL_LIMIT; index += 1) {
      harness.streams.push(verdictStream('deny', `Denied call ${index}.`))
      const result = await requestApproval(harness, { callId: `call-${index}` })
      expect(result.outcome).toBe('rejected')
      expect(result.next).not.toHaveBeenCalled()
    }
    expect(harness.llmCalls).toHaveLength(CONSECUTIVE_DENIAL_LIMIT)

    // 窗口已打开：下一次直接转人工，不调用 reviewer；排队的 allow 流也不能被消费。
    harness.streams.push(verdictStream('allow', 'Must not be used while window is open.'))
    const humanNext = vi.fn(async () => 'rejected' as const)
    const fourth = await requestApproval(harness, { callId: 'call-4' }, humanNext)
    expect(fourth.outcome).toBe('rejected')
    expect(humanNext).toHaveBeenCalledTimes(1)
    expect(harness.llmCalls).toHaveLength(CONSECUTIVE_DENIAL_LIMIT)
    expect(lastRecord(harness)).toMatchObject({
      decidedBy: 'human',
      delegationReason: 'consecutive-denials',
    })

    // 窗口过期后重新交给 reviewer。
    harness.clock.now += DENIAL_WINDOW_MS
    harness.streams.push(verdictStream('allow', 'Fresh window allows call five.'))
    const fifth = await requestApproval(harness, { callId: 'call-5' }, vi.fn(async () => 'rejected'))
    expect(fifth.outcome).toBe('allowed-once')
    expect(fifth.next).not.toHaveBeenCalled()
    expect(harness.llmCalls).toHaveLength(CONSECUTIVE_DENIAL_LIMIT + 1)
  })
})

describe('host plugin entry', () => {
  it('exports the DSH identity, inject list and a Schemastery Config schema with shared defaults', async () => {
    const hostEntry = await import('../../src/host/index')

    expect(hostEntry.name).toBe('workspace-auto-review')
    expect(hostEntry.inject).toEqual([
      'approval',
      'permissionPresets',
      'llm',
      'tools',
      'workingDirectory',
    ])
    expect(typeof hostEntry.apply).toBe('function')

    const config = hostEntry.Config as {
      dict: Record<string, unknown>
      '~standard': {
        vendor: string
        validate(value: unknown): {
          issues?: unknown
          value?: Record<string, { get(): unknown }>
        }
      }
    }
    expect(config['~standard'].vendor).toBe('schemastery')
    expect(Object.keys(config.dict)).toEqual([...SETTINGS_FIELDS])

    const defaults = config['~standard'].validate({})
    expect(defaults.issues).toBeUndefined()
    for (const field of SETTINGS_FIELDS) {
      expect(defaults.value?.[field]?.get(), field).toEqual(DEFAULTS[field])
    }
    for (const field of Object.keys(SETTINGS_LIMITS) as (keyof typeof SETTINGS_LIMITS)[]) {
      const limits = SETTINGS_LIMITS[field]
      expect(config['~standard'].validate({ [field]: limits.min - 1 }).issues, field).toBeDefined()
      expect(config['~standard'].validate({ [field]: limits.max + 1 }).issues, field).toBeDefined()
    }
    expect(config['~standard'].validate({ reviewerRouteMode: 'invalid' }).issues).toBeDefined()
    expect(config['~standard'].validate({ failurePolicy: 'invalid' }).issues).toBeDefined()

    // 真实入口的默认设置来自共享模型，且所有字段名都是可读的稳定顺序。
    expect(DEFAULTS.reviewerMaxRounds).toBe(8)
    expect(DEFAULTS.failurePolicy).toBe('ask-human')
    expect(DEFAULTS.historyLimit).toBe(256)
  })

  it('apply registers the controller lifecycle through ctx.effect and disposes it through the returned cleanup', async () => {
    const hostEntry = await import('../../src/host/index')
    const harness = createHarness({ createController: false })
    hostEntry.apply(harness.ctx, harness.config)

    expect(harness.effectDisposers).toHaveLength(1)
    expect(harness.presets).toHaveProperty(PRESET_KEY)
    expect(approvalEntry(harness).options).toEqual({ prepend: true })
    expect(postExecuteEntry(harness).options).toEqual({ prepend: true })

    harness.streams.push(verdictStream('allow', 'Allowed through the real entry.'))
    const result = await requestApproval(harness, { callId: 'call-1' })
    expect(result.outcome).toBe('allowed-once')
    expect(lastRecord(harness)).toMatchObject({ outcome: 'allowed-once', decidedBy: 'reviewer' })

    const cleanup = harness.effectDisposers[0]
    if (cleanup === undefined) throw new Error('ctx.effect did not capture a disposer')
    await cleanup()

    expect(harness.presets).not.toHaveProperty(PRESET_KEY)
    expect(harness.handlers.get('approval/request') ?? []).toHaveLength(0)
    expect(harness.handlers.get('tools/post-execute') ?? []).toHaveLength(0)
    expect(harness.domainClosed).toBe(1)
  })
})
