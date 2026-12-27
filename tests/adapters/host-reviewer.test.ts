import { describe, expect, it, vi } from 'vitest'
import { ReviewFailure } from '../../src/core/errors'
import type {
  ReviewMessage,
  ReviewerModelRequest,
  ReviewerModelResponse,
  ReviewerToolCall,
} from '../../src/core/ports'
import type { ReviewEvidence } from '../../src/core/review/evidence'
import { renderReviewSystemPrompt } from '../../src/core/review/protocol'
import { review } from '../../src/core/review/reviewer'
import {
  createReviewerSession,
  type DshReviewerContext,
} from '../../src/host/adapters/dsh/reviewer'
import {
  listModelIds,
  listProviderIds,
  readSavedLanguagePreference,
  resolveFollowRoute,
  reviewerSessionIdFor,
} from '../../src/host/adapters/dsh/models'
import {
  DEFAULTS,
  validateSettings,
  type ReviewerRoute,
  type Settings,
} from '../../src/shared/settings'

const PROVIDER = 'review-provider'
const MODEL = 'review-model'

const AGENT = {
  options: { provider: 'agent-provider', model: 'agent-model', reasoningEffort: 'agent-effort' },
  session: { id: 'session-1' },
}

const EVIDENCE: ReviewEvidence = {
  schema: 'auto-review-evidence/v2',
  workspaceRoot: '/workspace/demo',
  launchCwd: '/workspace/demo/subdir',
  baselineSandbox: 'workspace-write',
  requestedSandbox: 'danger-full-access',
  platform: 'win32',
  recentUserMessages: [],
  recentToolCalls: [],
  pending: {
    seq: 1,
    callId: 'pending-call-1',
    tool: 'pwsh',
    arguments: '{"command":"npm test"}',
    originalChars: 23,
    truncated: false,
    omittedChars: 0,
    approvalReason: 'runs outside sandbox',
  },
}

function settings(overrides: Partial<Settings> = {}): Settings {
  return validateSettings({ ...DEFAULTS, reviewerTimeoutMs: 1000, ...overrides })
}

function asRecord(value: unknown): Record<string, unknown> {
  expect(value).not.toBeNull()
  expect(typeof value).toBe('object')
  expect(Array.isArray(value)).toBe(false)
  return value as Record<string, unknown>
}

function asRecords(value: unknown): Record<string, unknown>[] {
  expect(Array.isArray(value)).toBe(true)
  return (value as unknown[]).map(asRecord)
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  } catch (error) {
    return error
  }
  throw new Error('expected the operation to reject')
}

function expectFailure(error: unknown, code: string, detail?: string): ReviewFailure {
  expect(error).toBeInstanceOf(ReviewFailure)
  const failure = error as ReviewFailure
  expect(failure.code).toBe(code)
  if (detail !== undefined) expect(failure.detail).toBe(detail)
  return failure
}

function request(overrides: Partial<ReviewerModelRequest> = {}): ReviewerModelRequest {
  const base: ReviewerModelRequest = {
    route: { provider: PROVIDER, model: MODEL },
    systemPrompt: 'review system prompt',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'task' }] }],
    tools: [],
  }
  return { ...base, ...overrides }
}

async function* streamOf(chunks: readonly unknown[]): AsyncGenerator<unknown> {
  for (const chunk of chunks) yield chunk
}

function scriptedStreams(
  handler: (request: unknown) => AsyncIterable<unknown>,
): { ctx: DshReviewerContext; requests: unknown[] } {
  const requests: unknown[] = []
  return {
    ctx: {
      llm: {
        stream(input: unknown) {
          requests.push(input)
          return handler(input)
        },
      },
    },
    requests,
  }
}

const READ_DEFINITION = {
  name: 'read',
  description: 'Read a workspace file.',
  parameters: { type: 'object', properties: { path: { type: 'string' } } },
  execute: () => {
    throw new Error('tool definitions must not leak execute')
  },
  output: { type: 'object' },
}

const GLOB_DEFINITION = {
  name: 'glob',
  description: 'Find workspace paths.',
  parameters: { type: 'object', properties: { pattern: { type: 'string' } } },
  extra: 'host-only metadata',
}

const GREP_DEFINITION = {
  name: 'grep',
  description: 'Search workspace text.',
  parameters: { type: 'object', properties: { pattern: { type: 'string' } } },
}

type GetCall = { args: readonly unknown[] }

function createFakeTools(
  definitions: Readonly<Record<string, unknown>>,
  execute?: (input: unknown) => unknown,
): {
  tools: Record<string, unknown>
  getCalls: GetCall[]
  executeCalls: unknown[]
} {
  const getCalls: GetCall[] = []
  const executeCalls: unknown[] = []
  const tools: Record<string, unknown> = {
    get(this: unknown, ...args: unknown[]) {
      expect(this).toBe(tools)
      getCalls.push({ args })
      const name = args[0]
      return typeof name === 'string' ? definitions[name] : undefined
    },
  }
  if (execute !== undefined) {
    tools.execute = function (this: unknown, input: unknown) {
      expect(this).toBe(tools)
      executeCalls.push(input)
      return execute(input)
    }
  }
  return { tools, getCalls, executeCalls }
}

describe('DSH model catalog and route helpers', () => {
  it('normalizes provider entries from strings and id objects through ctx.get', async () => {
    const ctx = {
      get(name: string) {
        return name === 'llm'
          ? {
              listProviders: async () => [
                'openai',
                { id: 'deepseek', label: 'DeepSeek' },
                { id: 42 },
                { name: 'missing-id' },
                null,
                7,
                { id: '' },
              ],
            }
          : undefined
      },
    }
    await expect(listProviderIds(ctx)).resolves.toEqual(['openai', 'deepseek'])
  })

  it('normalizes model entries and passes the provider id to listModels', async () => {
    const calls: string[] = []
    const ctx = {
      llm: {
        async listModels(provider: string) {
          calls.push(provider)
          return [{ id: 'model-a' }, 'model-b', { id: null }, 'model-b']
        },
      },
    }
    await expect(listModelIds(ctx, 'deepseek')).resolves.toEqual([
      'model-a',
      'model-b',
      'model-b',
    ])
    expect(calls).toEqual(['deepseek'])
  })

  it.each([
    ['missing llm service', {}],
    ['missing listProviders', { llm: {} }],
    [
      'non-array provider result',
      { llm: { listProviders: async () => ({ providers: ['p'] }) } },
    ],
    [
      'throwing listProviders',
      {
        llm: {
          listProviders() {
            throw new Error('secret provider failure')
          },
        },
      },
    ],
  ])('fails closed with REVIEWER_MODEL_UNAVAILABLE for %s', async (_label, ctx) => {
    const failure = expectFailure(
      await rejection(listProviderIds(ctx)),
      'REVIEWER_MODEL_UNAVAILABLE',
    )
    expect(failure.message).not.toContain('secret')
  })

  it.each([
    ['missing llm service', {}],
    ['missing listModels', { llm: {} }],
    [
      'rejected listModels',
      { llm: { listModels: async () => Promise.reject(new Error('secret model failure')) } },
    ],
    ['non-array model result', { llm: { listModels: async () => null } }],
  ])('fails closed with REVIEWER_MODEL_UNAVAILABLE for %s', async (_label, ctx) => {
    const failure = expectFailure(
      await rejection(listModelIds(ctx, PROVIDER)),
      'REVIEWER_MODEL_UNAVAILABLE',
    )
    expect(failure.message).not.toContain('secret')
  })

  it('resolves follow fields from agent.options when the current-model interface is absent', () => {
    expect(resolveFollowRoute(AGENT)).toEqual({
      provider: 'agent-provider',
      model: 'agent-model',
      reasoningEffort: 'agent-effort',
    })
  })

  it('prefers the live session model selection over initial agent.options', () => {
    const current = vi.fn(() => ({
      provider: 'selected-provider',
      model: 'selected-model',
      reasoningEffort: 'selected-effort',
    }))
    const agent = { options: { ...AGENT.options }, model: { current } }
    expect(resolveFollowRoute(agent)).toEqual({
      provider: 'selected-provider',
      model: 'selected-model',
      reasoningEffort: 'selected-effort',
    })
    expect(current).toHaveBeenCalledTimes(1)
    expect(resolveFollowRoute({ options: { ...AGENT.options }, model: {} })).toEqual({
      provider: 'agent-provider',
      model: 'agent-model',
      reasoningEffort: 'agent-effort',
    })
  })

  it('fails closed when the live model selection is absent, malformed or throws', () => {
    const empty = { provider: '', model: '', reasoningEffort: '' }
    expect(resolveFollowRoute({ options: AGENT.options, model: { current: () => undefined } })).toEqual(empty)
    expect(resolveFollowRoute({ options: AGENT.options, model: { current: () => ({ provider: 'p', model: 7 }) } })).toEqual({
      provider: 'p',
      model: '',
      reasoningEffort: '',
    })
    expect(
      resolveFollowRoute({
        options: AGENT.options,
        model: {
          current() {
            throw new Error('secret model selection failure')
          },
        },
      }),
    ).toEqual(empty)
  })

  it.each([
    ['no agent', undefined, { provider: '', model: '', reasoningEffort: '' }],
    ['no options', { session: { id: 's' } }, { provider: '', model: '', reasoningEffort: '' }],
    [
      'partial options with non-string fields',
      { options: { provider: 'p', model: 7, reasoningEffort: null } },
      { provider: 'p', model: '', reasoningEffort: '' },
    ],
    [
      'only reasoning effort',
      { options: { reasoningEffort: 'high' } },
      { provider: '', model: '', reasoningEffort: 'high' },
    ],
  ])('keeps missing follow fields empty for %s', (_label, agent, expected) => {
    expect(resolveFollowRoute(agent)).toEqual(expected)
  })

  it('does not leak a throwing options getter from resolveFollowRoute', () => {
    const agent = {
      get options(): unknown {
        throw new Error('secret options failure')
      },
    }
    expect(resolveFollowRoute(agent)).toEqual({ provider: '', model: '', reasoningEffort: '' })
  })

  it('reports the reviewer session id only for a non-empty string session id', () => {
    expect(reviewerSessionIdFor(AGENT)).toBe('session-1-auto-reviewer')
    expect(reviewerSessionIdFor({ session: { id: '' } })).toBeUndefined()
    expect(reviewerSessionIdFor({ session: { id: 12 } })).toBeUndefined()
    expect(reviewerSessionIdFor({ session: null })).toBeUndefined()
    expect(reviewerSessionIdFor({})).toBeUndefined()
    expect(reviewerSessionIdFor(undefined)).toBeUndefined()
  })

  it('does not leak a throwing session getter from reviewerSessionIdFor', () => {
    const agent = {
      get session(): unknown {
        throw new Error('secret session failure')
      },
    }
    expect(reviewerSessionIdFor(agent)).toBeUndefined()
  })

  it('reads a validated locale preference from the settings descriptor', () => {
    const ctx = {
      get(name: string) {
        if (name !== 'settings') return undefined
        return {
          describe: () => [
            { ns: 'theme', value: { preference: 'dark' } },
            { ns: 'locale', value: { preference: 'zh-TW' } },
          ],
        }
      },
    }
    expect(readSavedLanguagePreference(ctx)).toBe('zh-TW')
  })

  it.each(['not a tag', 'zh_CN', '', '   ', 'zh-', 'zh--CN', 123, null, undefined])(
    'rejects invalid saved locale preference %j',
    (preference) => {
      const ctx = {
        settings: {
          describe: () => [{ ns: 'locale', value: { preference } }],
        },
      }
      expect(readSavedLanguagePreference(ctx)).toBeUndefined()
    },
  )

  it('ignores missing, malformed, or throwing settings services', () => {
    expect(readSavedLanguagePreference({})).toBeUndefined()
    expect(readSavedLanguagePreference({ settings: { describe: () => 'nope' } })).toBeUndefined()
    expect(
      readSavedLanguagePreference({
        settings: { describe: () => [{ ns: 'other', value: { preference: 'zh-CN' } }] },
      }),
    ).toBeUndefined()
    expect(
      readSavedLanguagePreference({
        get() {
          throw new Error('secret settings failure')
        },
      }),
    ).toBeUndefined()
    expect(
      readSavedLanguagePreference({
        settings: {
          describe() {
            throw new Error('secret descriptor failure')
          },
        },
      }),
    ).toBeUndefined()
  })
})

describe('createReviewerSession route resolution and verification', () => {
  const followSettings = () =>
    settings({
      reviewerRouteMode: 'follow',
      reviewerProvider: 'specific-provider',
      reviewerModel: 'specific-model',
      reviewerReasoningEffort: 'specific-effort',
    })

  it('follow mode uses agent.options only and never falls back to saved specific fields', () => {
    const session = createReviewerSession({}, AGENT)
    expect(session.resolveRoute(followSettings())).toEqual({
      provider: 'agent-provider',
      model: 'agent-model',
      reasoningEffort: 'agent-effort',
    })
    const partial = createReviewerSession({}, { options: { provider: 'agent-provider' } })
    expect(partial.resolveRoute(followSettings())).toEqual({
      provider: 'agent-provider',
      model: '',
      reasoningEffort: '',
    })
  })

  it('specific mode uses the settings reviewer fields and ignores the agent route', () => {
    const session = createReviewerSession({}, AGENT)
    expect(
      session.resolveRoute(
        settings({
          reviewerProvider: 'specific-provider',
          reviewerModel: 'specific-model',
          reviewerReasoningEffort: 'specific-effort',
        }),
      ),
    ).toEqual({
      provider: 'specific-provider',
      model: 'specific-model',
      reasoningEffort: 'specific-effort',
    })
    const empty = createReviewerSession({}, AGENT)
    expect(empty.resolveRoute(settings())).toEqual({
      provider: '',
      model: '',
      reasoningEffort: '',
    })
  })

  it('exposes the request session id without adding another suffix', () => {
    const session = createReviewerSession({}, AGENT)
    expect(session.requestSessionId?.()).toBe('session-1-auto-reviewer')
    const noSession = createReviewerSession({}, {})
    expect(noSession.requestSessionId?.()).toBeUndefined()
  })

  it('prefers a validated saved locale preference over the system locale', () => {
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({
      locale: 'en-US',
    } as Intl.ResolvedDateTimeFormatOptions)
    const session = createReviewerSession(
      { settings: { describe: () => [{ ns: 'locale', value: { preference: 'zh-CN' } }] } },
      {},
    )
    expect(session.languageHint()).toBe('zh-CN')
  })

  it('falls back to a validated system locale when no saved preference is usable', () => {
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({
      locale: 'zh-CN',
    } as Intl.ResolvedDateTimeFormatOptions)
    for (const ctx of [
      {},
      { settings: { describe: () => [{ ns: 'locale', value: { preference: 'bad tag!' } }] } },
      {
        settings: {
          describe() {
            throw new Error('settings unavailable')
          },
        },
      },
    ]) {
      expect(createReviewerSession(ctx, {}).languageHint()).toBe('zh-CN')
    }
  })

  it('returns undefined when neither saved nor system locale is valid', () => {
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({
      locale: 'not a locale',
    } as Intl.ResolvedDateTimeFormatOptions)
    expect(createReviewerSession({}, {}).languageHint()).toBeUndefined()
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockImplementation(() => {
      throw new Error('locale unavailable')
    })
    expect(createReviewerSession({}, {}).languageHint()).toBeUndefined()
  })

  it('verifies provider and model routes against normalized live catalogs', async () => {
    const events: string[] = []
    const ctx = {
      llm: {
        async listProviders() {
          events.push('providers')
          return ['other', { id: PROVIDER }]
        },
        async listModels(provider: string) {
          events.push(`models:${provider}`)
          return [{ id: 'other-model' }, MODEL]
        },
      },
    }
    const session = createReviewerSession(ctx, AGENT)
    await expect(
      session.verifyRoute({ provider: PROVIDER, model: MODEL, reasoningEffort: '' }),
    ).resolves.toBeUndefined()
    expect(events).toEqual(['providers', `models:${PROVIDER}`])
  })

  const route = (overrides: Partial<ReviewerRoute> = {}): ReviewerRoute => ({
    provider: PROVIDER,
    model: MODEL,
    reasoningEffort: '',
    ...overrides,
  })

  it.each([
    [
      'provider missing from catalog',
      { llm: { listProviders: async () => ['other'], listModels: async () => [MODEL] } },
      route(),
    ],
    [
      'model missing from catalog',
      { llm: { listProviders: async () => [PROVIDER], listModels: async () => ['other'] } },
      route(),
    ],
    [
      'listProviders throws',
      {
        llm: {
          listProviders: async () => Promise.reject(new Error('secret provider failure')),
          listModels: async () => [MODEL],
        },
      },
      route(),
    ],
    [
      'listModels throws',
      {
        llm: {
          listProviders: async () => [PROVIDER],
          listModels: async () => Promise.reject(new Error('secret model failure')),
        },
      },
      route(),
    ],
    [
      'listProviders is missing',
      { llm: { listModels: async () => [MODEL] } },
      route(),
    ],
    [
      'listModels is missing',
      { llm: { listProviders: async () => [PROVIDER] } },
      route(),
    ],
    [
      'provider catalog is not an array',
      { llm: { listProviders: async () => 'openai', listModels: async () => [MODEL] } },
      route(),
    ],
    [
      'model catalog is not an array',
      { llm: { listProviders: async () => [PROVIDER], listModels: async () => ({}) } },
      route(),
    ],
    ['llm service is missing', {}, route()],
    ['route is absent', { llm: { listProviders: async () => [PROVIDER] } }, undefined],
    ['route provider is empty', { llm: { listProviders: async () => [PROVIDER] } }, route({ provider: '' })],
    ['route model is blank', { llm: { listProviders: async () => [PROVIDER] } }, route({ model: '   ' })],
  ])('maps %s to REVIEWER_MODEL_UNAVAILABLE without raw errors', async (_label, ctx, candidate) => {
    const session = createReviewerSession(ctx, AGENT)
    const failure = expectFailure(
      await rejection(session.verifyRoute(candidate as ReviewerRoute)),
      'REVIEWER_MODEL_UNAVAILABLE',
    )
    expect(failure.message).not.toContain('secret')
  })

  it('does not start catalog lookups when the verification signal is already aborted', async () => {
    let calls = 0
    const ctx = {
      llm: {
        async listProviders() {
          calls += 1
          return [PROVIDER]
        },
      },
    }
    const session = createReviewerSession(ctx, AGENT)
    const error = await rejection(session.verifyRoute(route(), AbortSignal.abort()))
    expect(calls).toBe(0)
    expect((error as { name?: string }).name).toBe('AbortError')
  })
})

describe('createReviewerSession read-only tool declarations', () => {
  it('declares only real registered whitelist tools and strips host-only fields', () => {
    const fake = createFakeTools({
      read: READ_DEFINITION,
      glob: GLOB_DEFINITION,
      grep: GREP_DEFINITION,
      bash: { name: 'bash', description: 'not allowed' },
      write: { name: 'write', description: 'not allowed' },
      structured_output: { name: 'structured_output', description: 'core owns this' },
    })
    const session = createReviewerSession({ tools: fake.tools }, AGENT)
    expect(session.tools).toEqual([
      {
        name: 'read',
        description: READ_DEFINITION.description,
        parameters: READ_DEFINITION.parameters,
      },
      {
        name: 'glob',
        description: GLOB_DEFINITION.description,
        parameters: GLOB_DEFINITION.parameters,
      },
      {
        name: 'grep',
        description: GREP_DEFINITION.description,
        parameters: GREP_DEFINITION.parameters,
      },
    ])
    expect(fake.getCalls.map((call) => call.args[0])).toEqual(['read', 'glob', 'grep'])
    expect(fake.getCalls.every((call) => call.args[1] === AGENT)).toBe(true)
    expect(session.tools.map((tool) => tool.name)).not.toContain('structured_output')
    expect(session.tools.map((tool) => tool.name)).not.toContain('bash')
    expect(session.tools.map((tool) => tool.name)).not.toContain('write')
    for (const tool of session.tools) {
      expect(Object.keys(tool).sort()).toEqual(['description', 'name', 'parameters'])
    }
  })

  it('omits tools whose registered definition has a mismatched name or invalid shape', () => {
    const fake = createFakeTools({
      read: { ...READ_DEFINITION, name: 'bash' },
      glob: null,
      grep: { name: 'grep', description: 42, parameters: { type: 'object' } },
    })
    const session = createReviewerSession({ tools: fake.tools }, AGENT)
    expect(session.tools).toEqual([{ name: 'grep', parameters: { type: 'object' } }])
  })

  it('does not fall back to an agentless lookup when the agent-scoped lookup has no definition', async () => {
    const calls: Array<{ args: readonly unknown[] }> = []
    const definitions: Record<string, unknown> = {
      read: READ_DEFINITION,
      glob: GLOB_DEFINITION,
      grep: GREP_DEFINITION,
    }
    const tools = {
      get(...args: unknown[]) {
        calls.push({ args })
        const name = args[0]
        if (typeof name !== 'string') return undefined
        // 模拟 agent 所在根遮蔽了默认根：只有不带作用域的错误查找才能看到定义。
        return args.length === 1 ? definitions[name] : undefined
      },
    }
    const session = createReviewerSession({ tools }, AGENT)
    expect(session.tools).toEqual([])
    expect(calls.map((call) => call.args)).toEqual([
      ['read', AGENT],
      ['glob', AGENT],
      ['grep', AGENT],
    ])

    const results = await session.executeTools([
      { id: 'call_read', name: 'read', arguments: '{}' },
      { id: 'call_glob', name: 'glob', arguments: '{}' },
    ])
    expect(results).toEqual([
      {
        callId: 'call_read',
        content: [{ type: 'text', text: 'Tool "read" is not available to the reviewer.' }],
        isError: true,
      },
      {
        callId: 'call_glob',
        content: [{ type: 'text', text: 'Tool "glob" is not available to the reviewer.' }],
        isError: true,
      },
    ])
    // 声明与执行前复核都只使用 agent 作用域，不出现单参数的无作用域查找。
    expect(calls.every((call) => call.args.length === 2 && call.args[1] === AGENT)).toBe(true)
    expect(calls).toHaveLength(6)
  })

  it('uses an unscoped get only when no agent is defined', () => {
    const calls: Array<{ args: readonly unknown[] }> = []
    const definitions: Record<string, unknown> = {
      read: READ_DEFINITION,
      glob: GLOB_DEFINITION,
    }
    const tools = {
      get(...args: unknown[]) {
        calls.push({ args })
        const name = args[0]
        if (typeof name !== 'string') return undefined
        return args.length === 1 ? definitions[name] : undefined
      },
    }
    const session = createReviewerSession({ tools }, undefined)
    expect(session.tools.map((tool) => tool.name)).toEqual(['read', 'glob'])
    expect(calls.map((call) => call.args)).toEqual([['read'], ['glob'], ['grep']])
  })

  it('tolerates missing tools services, throwing lookups, and missing definitions', () => {
    expect(createReviewerSession({}, AGENT).tools).toEqual([])
    expect(createReviewerSession({ tools: {} }, AGENT).tools).toEqual([])
    expect(createReviewerSession({ tools: { get: 'nope' } }, AGENT).tools).toEqual([])
    const throwing = {
      tools: {
        get(name: string) {
          if (name === 'glob') throw new Error('secret lookup failure')
          if (name === 'grep') return undefined
          return READ_DEFINITION
        },
      },
    }
    expect(createReviewerSession(throwing, AGENT).tools.map((tool) => tool.name)).toEqual(['read'])
  })

  it('does not request unrelated host services while declaring tools and choosing a language', () => {
    const requested: string[] = []
    const fake = createFakeTools({ read: READ_DEFINITION, glob: GLOB_DEFINITION })
    const ctx = {
      get(name: string) {
        requested.push(name)
        if (name === 'tools') return fake.tools
        if (name === 'llm') return undefined
        if (name === 'settings') {
          return { describe: () => [{ ns: 'locale', value: { preference: 'en' } }] }
        }
        throw new Error(`unexpected service lookup: ${name}`)
      },
    }
    const session = createReviewerSession(ctx, AGENT)
    expect(session.tools.map((tool) => tool.name)).toEqual(['read', 'glob'])
    expect(session.languageHint()).toBe('en')
    expect(new Set(requested)).toEqual(new Set(['tools', 'settings']))
  })
})

describe('createReviewerSession request translation', () => {
  it('maps domain messages, tools, route, prompt, session id, and signal to a DSH request', async () => {
    const fakeTools = createFakeTools({
      read: READ_DEFINITION,
      glob: GLOB_DEFINITION,
      grep: GREP_DEFINITION,
      structured_output: { name: 'structured_output', description: 'host copy must not be read' },
    })
    const scripted = scriptedStreams(() => streamOf([{ type: 'finish', reason: { kind: 'stop' } }]))
    const ctx: DshReviewerContext = { ...scripted.ctx, tools: fakeTools.tools }
    const session = createReviewerSession(ctx, AGENT)
    const signal = new AbortController().signal
    const messages: ReviewMessage[] = [
      { role: 'user', content: [{ type: 'text', text: 'evidence task' }] },
      {
        role: 'assistant',
        content: [
          { type: 'reasoning', text: 'consider risks' },
          { type: 'tool-call', id: 'call_read_1', name: 'read', arguments: '{"path":"a.ts"}' },
        ],
      },
      {
        role: 'tool',
        toolCallId: 'call_read_1',
        content: [{ type: 'text', text: 'file contents' }],
        isError: true,
      },
    ]
    const tools = [
      { name: 'read', description: 'Read a file.', parameters: { type: 'object' } },
      {
        name: 'structured_output',
        description: 'Submit the final verdict.',
        parameters: { type: 'object' },
      },
    ]
    const response = await session.complete(
      request({
        route: { provider: 'p', model: 'm', reasoningEffort: 'high' },
        sessionId: 'session-1-auto-reviewer',
        systemPrompt: 'review system prompt',
        messages,
        tools,
        signal,
      }),
    )
    expect(response).toEqual({ blocks: [], finish: { kind: 'stop' } })
    expect(scripted.requests).toHaveLength(1)
    const sent = asRecord(scripted.requests[0])
    expect(sent.provider).toBe('p')
    expect(sent.model).toBe('m')
    expect(sent.reasoningEffort).toBe('high')
    expect(sent.sessionId).toBe('session-1-auto-reviewer')
    expect(sent.system).toBe('review system prompt')
    expect(sent.signal).toBe(signal)
    expect(sent.tools).toEqual(tools)
    expect(Object.keys(sent).sort()).toEqual(
      ['messages', 'model', 'provider', 'reasoningEffort', 'sessionId', 'signal', 'system', 'tools'].sort(),
    )

    const sentMessages = asRecords(sent.messages)
    expect(sentMessages).toHaveLength(3)
    for (const message of sentMessages) {
      expect(typeof message.id).toBe('string')
      expect((message.id as string).length).toBeGreaterThan(0)
    }
    expect(new Set(sentMessages.map((message) => message.id)).size).toBe(3)

    expect(sentMessages[0]).toMatchObject({
      role: 'user',
      source: { kind: 'user' },
      content: [{ type: 'text', text: 'evidence task' }],
    })
    expect(sentMessages[1]).toMatchObject({
      role: 'assistant',
      source: { kind: 'model', provider: 'p', model: 'm' },
      content: [
        { type: 'reasoning', text: 'consider risks' },
        { type: 'tool-call', id: 'call_read_1', name: 'read', arguments: '{"path":"a.ts"}' },
      ],
    })
    expect(sentMessages[2]).toMatchObject({
      role: 'tool',
      toolCallId: 'call_read_1',
      source: { kind: 'tool', callId: 'call_read_1' },
      isError: true,
      content: [{ type: 'text', text: 'file contents' }],
    })

    // 请求中的工具声明原样来自核心（含核心追加的 structured_output），
    // 适配器不能读取宿主同名工具替换它，也不能夹带宿主工具。
    expect(sent.tools).not.toBe(tools)
    expect(fakeTools.getCalls).toEqual([])
  })

  it('omits empty reasoningEffort and an undefined sessionId, and builds fresh messages', async () => {
    const scripted = scriptedStreams(async function* () {
      yield { type: 'finish', reason: { kind: 'stop' } }
    })
    const session = createReviewerSession(scripted.ctx, AGENT)
    const messages: ReviewMessage[] = [
      { role: 'user', content: [{ type: 'text', text: 'same' }] },
      { role: 'user', content: [{ type: 'text', text: 'same' }] },
    ]
    await session.complete(
      request({
        route: { provider: 'p', model: 'm', reasoningEffort: '' },
        systemPrompt: renderReviewSystemPrompt('en'),
        messages,
        tools: [{ name: 'structured_output' }],
      }),
    )
    await session.complete(
      request({
        route: { provider: 'p', model: 'm' },
        messages,
        tools: [{ name: 'structured_output' }],
      }),
    )
    const first = asRecord(scripted.requests[0])
    const second = asRecord(scripted.requests[1])
    expect('reasoningEffort' in first).toBe(false)
    expect('sessionId' in first).toBe(false)
    expect(first.signal).toBeUndefined()
    expect('reasoningEffort' in second).toBe(false)
    expect('sessionId' in second).toBe(false)

    const firstMessages = asRecords(first.messages)
    const secondMessages = asRecords(second.messages)
    expect(firstMessages[0]?.content).toEqual([{ type: 'text', text: 'same' }])
    expect(firstMessages[0]?.content).not.toBe(messages[0]?.content)
    // 每次请求都重新生成消息 id，重放相同领域消息不会复用宿主标识。
    expect(firstMessages[0]?.id).not.toBe(secondMessages[0]?.id)
    expect(firstMessages[0]?.id).not.toBe(firstMessages[1]?.id)
    // 工具声明同样重建，且只保留领域三字段。
    expect(first.tools).toEqual([{ name: 'structured_output' }])
  })
})

describe('createReviewerSession stream normalization', () => {
  it('assembles ordered text, reasoning, and tool-call blocks with raw usage and finish', async () => {
    const rawUsage = {
      inputTokens: 12,
      outputTokens: 7,
      totalTokens: 19,
      cacheReadTokens: 3,
      providerExtra: 'kept for shared normalization to ignore',
    }
    const chunks: unknown[] = [
      { type: 'block-start', index: 2, blockType: 'tool-call' },
      { type: 'block-start', index: 0, blockType: 'reasoning' },
      { type: 'block-start', index: 1, blockType: 'text' },
      { type: 'reasoning-delta', index: 0, text: 'think ' },
      { type: 'reasoning-delta', index: 0, text: 'more' },
      { type: 'text-delta', index: 1, text: 'hello ' },
      { type: 'tool-call-delta', index: 2, id: 'call_read', name: 'read', argumentsDelta: '{"path":' },
      { type: 'text-delta', index: 1, text: 'world' },
      { type: 'tool-call-delta', index: 2, argumentsDelta: '"a.txt"}' },
      { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'think more' } },
      { type: 'block-end', index: 1, block: { type: 'text', text: 'hello world' } },
      {
        type: 'block-end',
        index: 2,
        block: { type: 'tool-call', id: 'call_read', name: 'read', arguments: '{"path":"a.txt"}' },
      },
      { type: 'usage', usage: rawUsage },
      { type: 'finish', reason: { kind: 'tool-calls' } },
    ]
    const scripted = scriptedStreams(() => streamOf(chunks))
    const session = createReviewerSession(scripted.ctx, {})
    const response = await session.complete(request())
    expect(response.blocks).toEqual([
      { type: 'reasoning', text: 'think more' },
      { type: 'text', text: 'hello world' },
      { type: 'tool-call', id: 'call_read', name: 'read', arguments: '{"path":"a.txt"}' },
    ])
    expect(response.usage).toBe(rawUsage)
    expect(response.finish).toEqual({ kind: 'tool-calls' })
  })

  it('assembles delta-only blocks with gaps in sorted index order', async () => {
    const scripted = scriptedStreams(() =>
      streamOf([
        { type: 'text-delta', index: 3, text: 'tail' },
        { type: 'reasoning-delta', index: 1, text: 'why ' },
        { type: 'reasoning-delta', index: 1, text: 'not' },
        { type: 'tool-call-delta', index: 2, id: 'call_glob', name: 'glob', argumentsDelta: '{"pattern":"**"}' },
        { type: 'usage', usage: { inputTokens: 1, outputTokens: 2 } },
        { type: 'finish', reason: { kind: 'stop' } },
      ]),
    )
    const session = createReviewerSession(scripted.ctx, {})
    const response = await session.complete(request())
    expect(response).toEqual({
      blocks: [
        { type: 'reasoning', text: 'why not' },
        { type: 'tool-call', id: 'call_glob', name: 'glob', arguments: '{"pattern":"**"}' },
        { type: 'text', text: 'tail' },
      ],
      usage: { inputTokens: 1, outputTokens: 2 },
      finish: { kind: 'stop' },
    })
  })

  it('assembles open blocks from deltas and keeps tool-call id/name across partial chunks', async () => {
    const scripted = scriptedStreams(() =>
      streamOf([
        { type: 'block-start', index: 0, blockType: 'tool-call' },
        { type: 'tool-call-delta', index: 0, id: 'call_1', name: 'read', argumentsDelta: '{"p":' },
        { type: 'tool-call-delta', index: 0, argumentsDelta: '1}' },
        { type: 'tool-call-delta', index: 1 },
        { type: 'text-delta', index: 2, text: 'open text' },
        { type: 'reasoning-delta', index: 3, text: 'open reasoning' },
        { type: 'finish', reason: { kind: 'stop' } },
      ]),
    )
    const session = createReviewerSession(scripted.ctx, {})
    const response = await session.complete(request())
    expect(response.blocks).toEqual([
      { type: 'tool-call', id: 'call_1', name: 'read', arguments: '{"p":1}' },
      { type: 'tool-call', id: 'call-1', name: '', arguments: '' },
      { type: 'text', text: 'open text' },
      { type: 'reasoning', text: 'open reasoning' },
    ])
    expect(response.finish).toEqual({ kind: 'stop' })
  })

  it('uses block-end content as final content with delta fallback for missing fields', async () => {
    const scripted = scriptedStreams(() =>
      streamOf([
        { type: 'text-delta', index: 0, text: 'partial' },
        { type: 'block-end', index: 0, block: { type: 'text', text: 'closed text' } },
        {
          type: 'block-end',
          index: 1,
          block: { type: 'tool-call', id: 'call_closed', name: 'grep' },
        },
        { type: 'block-end', index: 2, block: { type: 'reasoning', text: 'closed reasoning' } },
        { type: 'finish', reason: { kind: 'stop' } },
      ]),
    )
    const session = createReviewerSession(scripted.ctx, {})
    const response = await session.complete(request())
    expect(response.blocks).toEqual([
      { type: 'text', text: 'closed text' },
      { type: 'tool-call', id: 'call_closed', name: 'grep', arguments: '' },
      { type: 'reasoning', text: 'closed reasoning' },
    ])
  })

  it('ignores unknown chunk types and tolerates null chunks', async () => {
    const scripted = scriptedStreams(() =>
      streamOf([
        null,
        undefined,
        { type: 'future-metadata', index: 0, payload: 'ignored' },
        { type: 'text-delta', index: 0, text: 'kept' },
        { type: 'finish', reason: { kind: 'stop' } },
      ]),
    )
    const session = createReviewerSession(scripted.ctx, {})
    await expect(session.complete(request())).resolves.toEqual({
      blocks: [{ type: 'text', text: 'kept' }],
      finish: { kind: 'stop' },
    })
  })

  it('preserves raw usage from the last usage chunk so invalid values remain missing', async () => {
    const firstUsage = { inputTokens: 1, outputTokens: 1 }
    const invalidUsage = { inputTokens: -4, outputTokens: 'many', totalTokens: null }
    const scripted = scriptedStreams(() =>
      streamOf([
        { type: 'text-delta', index: 0, text: 'ok' },
        { type: 'usage', usage: firstUsage },
        { type: 'usage', usage: invalidUsage },
        { type: 'finish', reason: { kind: 'stop' } },
      ]),
    )
    const session = createReviewerSession(scripted.ctx, {})
    const response = await session.complete(request())
    expect(response.usage).toBe(invalidUsage)
    expect(response.usage).not.toBe(firstUsage)
    expect(response.finish).toEqual({ kind: 'stop' })
  })

  it.each([
    ['stop', { kind: 'stop' }, { kind: 'stop' }],
    ['tool-calls', { kind: 'tool-calls' }, { kind: 'tool-calls' }],
    ['max-tokens', { kind: 'max-tokens' }, { kind: 'max-tokens' }],
    [
      'error with provider failure details',
      { kind: 'error', failure: { code: 'rate_limit', message: 'secret provider detail' } },
      { kind: 'error', failure: { code: 'rate_limit' } },
    ],
    ['error without a code', { kind: 'error', failure: { message: 'secret' } }, { kind: 'error' }],
    ['aborted', { kind: 'aborted', failure: { code: 'user_cancel', message: 'secret' } }, { kind: 'aborted' }],
  ])('maps provider finish reason %s explicitly', async (_label, reason, expected) => {
    const scripted = scriptedStreams(() =>
      streamOf([
        { type: 'text-delta', index: 0, text: 'partial reply' },
        { type: 'finish', reason },
      ]),
    )
    const session = createReviewerSession(scripted.ctx, {})
    const response = await session.complete(request())
    expect(response.finish).toEqual(expected)
    expect(response.blocks).toEqual([{ type: 'text', text: 'partial reply' }])
    expect(JSON.stringify(response)).not.toContain('secret')
  })

  it.each([
    ['no finish chunk', [{ type: 'text-delta', index: 0, text: 'partial' }]],
    ['finish chunk without a reason', [{ type: 'finish' }]],
    ['finish reason is null', [{ type: 'finish', reason: null }]],
    ['finish kind is missing', [{ type: 'finish', reason: {} }]],
    ['finish kind is not a string', [{ type: 'finish', reason: { kind: 7 } }]],
    ['finish kind is unknown', [{ type: 'finish', reason: { kind: 'length' } }]],
  ])('maps %s to an invalid finish instead of stop', async (_label, chunks) => {
    const scripted = scriptedStreams(() => streamOf(chunks))
    const session = createReviewerSession(scripted.ctx, {})
    const response: ReviewerModelResponse = await session.complete(request())
    expect(response.finish).toEqual({ kind: 'invalid' })
    expect(response.blocks).toEqual(
      chunks.some((chunk) => (chunk as { type?: string }).type === 'text-delta')
        ? [{ type: 'text', text: 'partial' }]
        : [],
    )
  })

  it('propagates a mid-stream error instead of returning partial success', async () => {
    const streamError = new Error('provider stream broke')
    const scripted = scriptedStreams(async function* () {
      yield { type: 'text-delta', index: 0, text: 'partial' }
      yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } }
      throw streamError
    })
    const session = createReviewerSession(scripted.ctx, {})
    await expect(session.complete(request())).rejects.toBe(streamError)
  })

  it('propagates an AbortError raised by the stream', async () => {
    const abortError = new DOMException('stream cancelled', 'AbortError')
    const scripted = scriptedStreams(async function* () {
      yield { type: 'text-delta', index: 0, text: 'partial' }
      throw abortError
    })
    const session = createReviewerSession(scripted.ctx, {})
    const error = await rejection(session.complete(request()))
    expect(error).toBe(abortError)
    expect((error as { name?: string }).name).toBe('AbortError')
  })

  it('does not call the model stream when the request signal is already aborted', async () => {
    const controller = new AbortController()
    const reason = new DOMException('user cancelled', 'AbortError')
    controller.abort(reason)
    let calls = 0
    const ctx = {
      llm: {
        stream() {
          calls += 1
          return streamOf([{ type: 'finish', reason: { kind: 'stop' } }])
        },
      },
    }
    const session = createReviewerSession(ctx, {})
    const error = await rejection(session.complete(request({ signal: controller.signal })))
    expect(calls).toBe(0)
    expect(error).toBe(reason)
  })

  it('rejects a stream that ignores cancellation and goes on to finish normally', async () => {
    const controller = new AbortController()
    const scripted = scriptedStreams(async function* () {
      yield { type: 'text-delta', index: 0, text: 'before cancel' }
      controller.abort(new DOMException('cancelled mid-stream', 'AbortError'))
      yield { type: 'finish', reason: { kind: 'stop' } }
    })
    const session = createReviewerSession(scripted.ctx, {})
    const error = await rejection(session.complete(request({ signal: controller.signal })))
    expect((error as { name?: string }).name).toBe('AbortError')
    expect(JSON.stringify(error)).not.toContain('before cancel')
  })

  it.each([
    ['missing llm service', {}, 'llm stream is missing'],
    ['missing stream method', { llm: {} }, 'stream method is missing'],
    ['non-iterable stream result', { llm: { stream: () => ({ chunks: [] }) } }, 'not iterable'],
    ['throwing stream call', { llm: { stream: () => { throw new Error('secret stream failure') } } }, 'throws'],
  ])('fails closed when %s', async (_label, ctx, _hint) => {
    const session = createReviewerSession(ctx, {})
    const error = await rejection(session.complete(request()))
    expect(error).toBeInstanceOf(Error)
    if (error instanceof ReviewFailure) {
      expect(error.code).toBe('REVIEWER_FAILED')
      expect(error.message).not.toContain('secret')
    } else {
      // 同步调用 stream 抛出的原始错误由核心统一脱敏为 REVIEWER_FAILED。
      expect((error as Error).message).toContain('secret stream failure')
    }
  })

  it.each([
    ['negative index', { type: 'text-delta', index: -1, text: 'x' }],
    ['fractional index', { type: 'text-delta', index: 1.5, text: 'x' }],
    ['string index', { type: 'text-delta', index: '0', text: 'x' }],
    ['missing index', { type: 'text-delta', text: 'x' }],
    ['missing text', { type: 'text-delta', index: 0 }],
    ['non-string text', { type: 'reasoning-delta', index: 0, text: 5 }],
    ['block-start without a supported type', { type: 'block-start', index: 0, blockType: 'image' }],
    ['block-end without a block', { type: 'block-end', index: 0 }],
    ['block-end with an unknown block', { type: 'block-end', index: 0, block: { type: 'image' } }],
    [
      'conflicting block types at one index',
      [
        { type: 'text-delta', index: 0, text: 'text' },
        { type: 'tool-call-delta', index: 0, name: 'read', argumentsDelta: '{}' },
      ],
    ],
  ])('fails closed on malformed stream chunks: %s', async (_label, chunk) => {
    const chunks = Array.isArray(chunk) ? chunk : [chunk]
    const scripted = scriptedStreams(() =>
      streamOf([...chunks, { type: 'finish', reason: { kind: 'stop' } }]),
    )
    const session = createReviewerSession(scripted.ctx, {})
    const failure = expectFailure(await rejection(session.complete(request())), 'REVIEWER_FAILED')
    expect(failure.detail).toBe('invalid_stream')
  })

  it('propagates an error thrown while reading usage from a chunk', async () => {
    const usageError = new Error('usage getter failed')
    const badChunk = {
      type: 'usage',
      get usage(): unknown {
        throw usageError
      },
    }
    const scripted = scriptedStreams(() => streamOf([badChunk]))
    const session = createReviewerSession(scripted.ctx, {})
    await expect(session.complete(request())).rejects.toBe(usageError)
  })
})

describe('createReviewerSession read-only tool execution', () => {
  const READ_CALL: ReviewerToolCall = { id: 'call_read', name: 'read', arguments: '{"path":"a.ts"}' }
  const GREP_CALL: ReviewerToolCall = { id: 'call_grep', name: 'grep', arguments: '{"pattern":"x"}' }

  it('executes only registered whitelist calls and aligns normalized results by callId', async () => {
    const fake = createFakeTools(
      {
        read: READ_DEFINITION,
        grep: GREP_DEFINITION,
        write: { name: 'write', description: 'registered but not allowed' },
        bash: { name: 'bash', description: 'registered but not allowed' },
      },
      async () => ({
        results: [
          {
            callId: 'call_write',
            result: { content: [{ type: 'text', text: 'should be ignored' }], isError: false },
          },
          {
            callId: 'call_read',
            result: {
              content: [{ type: 'text', text: 'export const value = 1' }],
              isError: false,
              value: 'host value must not leak',
            },
          },
          {
            callId: 'call_grep',
            result: { content: [{ type: 'text', text: 'search failed' }], isError: true },
          },
        ],
      }),
    )
    const session = createReviewerSession({ tools: fake.tools }, AGENT)
    const signal = new AbortController().signal
    const calls: ReviewerToolCall[] = [
      READ_CALL,
      { id: 'call_bash', name: 'bash', arguments: '{"command":"rm -rf"}' },
      { id: 'call_write', name: 'write', arguments: '{"path":"a.ts"}' },
      { id: 'call_glob', name: 'glob', arguments: '{"pattern":"**"}' },
      GREP_CALL,
      { id: 'call_verdict', name: 'structured_output', arguments: '{"decision":"allow","reason":"x"}' },
    ]
    const results = await session.executeTools(calls, signal)
    expect(fake.executeCalls).toHaveLength(1)
    const input = asRecord(fake.executeCalls[0])
    expect(Object.keys(input).sort()).toEqual(['agent', 'calls', 'signal'])
    expect(input.agent).toBe(AGENT)
    expect(input.signal).toBe(signal)
    expect(input.calls).toEqual([READ_CALL, GREP_CALL])
    expect(input.calls).not.toBe(calls)

    expect(results).toEqual([
      {
        callId: 'call_read',
        content: [{ type: 'text', text: 'export const value = 1' }],
        isError: false,
      },
      {
        callId: 'call_bash',
        content: [{ type: 'text', text: 'Tool "bash" is not available to the reviewer.' }],
        isError: true,
      },
      {
        callId: 'call_write',
        content: [{ type: 'text', text: 'Tool "write" is not available to the reviewer.' }],
        isError: true,
      },
      {
        callId: 'call_glob',
        content: [{ type: 'text', text: 'Tool "glob" is not available to the reviewer.' }],
        isError: true,
      },
      {
        callId: 'call_grep',
        content: [{ type: 'text', text: 'search failed' }],
        isError: true,
      },
      {
        callId: 'call_verdict',
        content: [{ type: 'text', text: 'Tool "structured_output" is not available to the reviewer.' }],
        isError: true,
      },
    ])
    for (const result of results) {
      for (const block of result.content) {
        expect(Object.keys(block).sort()).toEqual(['text', 'type'])
      }
    }
    expect(new Set(fake.getCalls.map((call) => call.args[0]))).toEqual(
      new Set(['read', 'glob', 'grep']),
    )
  })

  it('does not call the batch executor when every requested tool is unavailable', async () => {
    let executeCalls = 0
    const fake = createFakeTools(
      { read: READ_DEFINITION, write: { name: 'write' } },
      async () => {
        executeCalls += 1
        return { results: [] }
      },
    )
    const calls: ReviewerToolCall[] = [
      { id: 'c1', name: 'write', arguments: '{}' },
      { id: 'c2', name: 'glob', arguments: '{}' },
      { id: 'c3', name: 'read', arguments: '{}' },
    ]
    // 让 read 在声明后、执行前从宿主注册表消失：执行前必须重新确认注册状态。
    const dynamicTools = {
      get(name: string) {
        if (name === 'read') return undefined
        return (fake.tools as { get(name: string): unknown }).get(name)
      },
      execute: fake.tools.execute,
    }
    const live = createReviewerSession({ tools: dynamicTools }, AGENT)
    const results = await live.executeTools(calls)
    expect(results).toEqual([
      {
        callId: 'c1',
        content: [{ type: 'text', text: 'Tool "write" is not available to the reviewer.' }],
        isError: true,
      },
      {
        callId: 'c2',
        content: [{ type: 'text', text: 'Tool "glob" is not available to the reviewer.' }],
        isError: true,
      },
      {
        callId: 'c3',
        content: [{ type: 'text', text: 'Tool "read" is not available to the reviewer.' }],
        isError: true,
      },
    ])
    expect(executeCalls).toBe(0)
    expect(fake.executeCalls).toHaveLength(0)
  })

  it('returns associated error results for missing, empty, or invalid batch entries', async () => {
    const fake = createFakeTools(
      { read: READ_DEFINITION, glob: GLOB_DEFINITION, grep: GREP_DEFINITION },
      async () => ({
        results: [
          null,
          { callId: 'missing-content' },
          { callId: 'empty-content', result: { content: [], isError: false } },
          { callId: 'non-array-content', result: { content: 'text', isError: false } },
          { callId: 'invalid-blocks', result: { content: [{ type: 'text', text: 7 }], isError: false } },
          { callId: 'unknown-block', result: { content: [{ type: 'image', url: 'x' }], isError: false } },
          { callId: 'empty-array-result', result: null },
          {
            callId: 'non-text-blocks',
            result: {
              content: [
                { type: 'text', text: 'line one' },
                { type: 'reasoning', text: 'hidden reasoning' },
              ],
              isError: false,
            },
          },
        ],
      }),
    )
    const session = createReviewerSession({ tools: fake.tools }, AGENT)
    const calls: ReviewerToolCall[] = [
      { id: 'not-returned', name: 'read', arguments: '{}' },
      { id: 'null-entry', name: 'read', arguments: '{}' },
      { id: 'missing-content', name: 'read', arguments: '{}' },
      { id: 'empty-content', name: 'glob', arguments: '{}' },
      { id: 'non-array-content', name: 'glob', arguments: '{}' },
      { id: 'invalid-blocks', name: 'grep', arguments: '{}' },
      { id: 'unknown-block', name: 'grep', arguments: '{}' },
      { id: 'empty-array-result', name: 'read', arguments: '{}' },
      { id: 'non-text-blocks', name: 'read', arguments: '{}' },
    ]
    const results = await session.executeTools(calls)
    expect(results.map((result) => result.callId)).toEqual(calls.map((call) => call.id))
    for (const result of results.slice(0, 8)) {
      expect(result.isError, result.callId).toBe(true)
      expect(result.content, result.callId).toHaveLength(1)
      expect(result.content[0]?.type).toBe('text')
      const text = result.content[0]?.type === 'text' ? result.content[0].text : ''
      expect(text.length, result.callId).toBeGreaterThan(20)
      expect(text).not.toContain('hidden reasoning')
    }
    expect(results[0]?.content).toEqual([
      { type: 'text', text: 'The read-only tool returned no result.' },
    ])
    expect(results[8]).toEqual({
      callId: 'non-text-blocks',
      content: [
        { type: 'text', text: 'line one' },
        { type: 'reasoning', text: 'hidden reasoning' },
      ],
      isError: false,
    })
  })

  it('returns no-result errors when execute reports no results at all', async () => {
    for (const batch of [undefined, null, {}, { results: null }, { results: 'nope' }]) {
      const fake = createFakeTools({ read: READ_DEFINITION }, async () => batch)
      const session = createReviewerSession({ tools: fake.tools }, AGENT)
      const results = await session.executeTools([READ_CALL])
      expect(results).toEqual([
        {
          callId: 'call_read',
          content: [{ type: 'text', text: 'The read-only tool returned no result.' }],
          isError: true,
        },
      ])
    }
  })

  it('propagates a thrown batch execution error unchanged', async () => {
    const batchError = new Error('tool batch exploded')
    const fake = createFakeTools({ read: READ_DEFINITION }, () => Promise.reject(batchError))
    const session = createReviewerSession({ tools: fake.tools }, AGENT)
    await expect(session.executeTools([READ_CALL])).rejects.toBe(batchError)
    expect(fake.executeCalls).toHaveLength(1)
  })

  it('propagates a synchronous throw from execute and does not swallow it as a tool result', async () => {
    const batchError = new Error('tool batch threw synchronously')
    const fake = createFakeTools({ read: READ_DEFINITION }, () => {
      throw batchError
    })
    const session = createReviewerSession({ tools: fake.tools }, AGENT)
    await expect(session.executeTools([READ_CALL])).rejects.toBe(batchError)
  })

  it.each([
    ['tools service missing', {}],
    ['tools get missing', { tools: { execute: async () => ({ results: [] }) } }],
  ])('returns per-call error results when %s cannot confirm registration', async (_label, ctx) => {
    const session = createReviewerSession(ctx, AGENT)
    const results = await session.executeTools([READ_CALL])
    expect(results).toEqual([
      {
        callId: 'call_read',
        content: [{ type: 'text', text: 'Tool "read" is not available to the reviewer.' }],
        isError: true,
      },
    ])
  })

  it('fails closed when a registered allowed call cannot be executed because execute is missing', async () => {
    const session = createReviewerSession({ tools: { get: () => READ_DEFINITION } }, AGENT)
    const error = await rejection(session.executeTools([READ_CALL]))
    expect(error).toBeInstanceOf(ReviewFailure)
    expect(error).toMatchObject({ code: 'REVIEWER_FAILED' })
  })

  it('does not execute calls for an unregistered definition whose name mismatches', async () => {
    const fake = createFakeTools(
      { read: { ...READ_DEFINITION, name: 'bash' } },
      async () => {
        throw new Error('should not execute')
      },
    )
    const session = createReviewerSession({ tools: fake.tools }, AGENT)
    const results = await session.executeTools([READ_CALL])
    expect(fake.executeCalls).toHaveLength(0)
    expect(results).toEqual([
      {
        callId: 'call_read',
        content: [{ type: 'text', text: 'Tool "read" is not available to the reviewer.' }],
        isError: true,
      },
    ])
  })

  it('passes the domain signal through and rejects after an already aborted signal', async () => {
    let executed = 0
    const fake = createFakeTools({ read: READ_DEFINITION }, async () => {
      executed += 1
      return { results: [] }
    })
    const session = createReviewerSession({ tools: fake.tools }, AGENT)
    const controller = new AbortController()
    const reason = new DOMException('cancelled before tools', 'AbortError')
    controller.abort(reason)
    const error = await rejection(session.executeTools([READ_CALL], controller.signal))
    expect(error).toBe(reason)
    expect(executed).toBe(0)
    expect(fake.executeCalls).toHaveLength(0)
  })
})

describe('DSH reviewer adapter with the real core reviewer loop', () => {
  it('completes a strict allow verdict from real stream chunks', async () => {
    const parsedArguments = JSON.stringify({ decision: 'allow', reason: 'read-only change is safe' })
    const splitAt = 9
    let capturedTools: unknown
    const ctx = {
      llm: {
        async listProviders() {
          return [PROVIDER]
        },
        async listModels(provider: string) {
          return provider === PROVIDER ? [{ id: MODEL }] : []
        },
        stream(input: unknown) {
          capturedTools = asRecord(input).tools
          return streamOf([
            { type: 'block-start', index: 0, blockType: 'tool-call' },
            { type: 'tool-call-delta', index: 0, id: 'verdict_1', name: 'structured_output' },
            { type: 'tool-call-delta', index: 0, argumentsDelta: parsedArguments.slice(0, splitAt) },
            { type: 'tool-call-delta', index: 0, argumentsDelta: parsedArguments.slice(splitAt) },
            {
              type: 'block-end',
              index: 0,
              block: {
                type: 'tool-call',
                id: 'verdict_1',
                name: 'structured_output',
                arguments: parsedArguments,
              },
            },
            { type: 'usage', usage: { inputTokens: 20, outputTokens: 8, totalTokens: 28 } },
            { type: 'finish', reason: { kind: 'stop' } },
          ])
        },
      },
    }
    const session = createReviewerSession(ctx, AGENT)
    const verdict = await review({
      session,
      evidence: EVIDENCE,
      settings: settings({
        reviewerProvider: PROVIDER,
        reviewerModel: MODEL,
        reviewerReasonLanguage: 'en',
      }),
    })
    expect(verdict).toEqual({ decision: 'allow', reason: 'read-only change is safe' })
    expect(capturedTools).toEqual([
      {
        name: 'structured_output',
        description: 'Submit the final review verdict. This is the only accepted final response.',
        parameters: expect.objectContaining({ type: 'object' }),
      },
    ])
  })

  it('fails closed through core when the provider omits a finish reason', async () => {
    const parsedArguments = JSON.stringify({ decision: 'allow', reason: 'looks fine' })
    const ctx = {
      llm: {
        async listProviders() {
          return [PROVIDER]
        },
        async listModels() {
          return [MODEL]
        },
        stream() {
          return streamOf([
            {
              type: 'text-delta',
              index: 0,
              text: 'prose only',
            },
            {
              type: 'tool-call-delta',
              index: 1,
              id: 'verdict_1',
              name: 'structured_output',
              argumentsDelta: parsedArguments,
            },
          ])
        },
      },
    }
    const session = createReviewerSession(ctx, AGENT)
    const failure = expectFailure(
      await rejection(
        review({
          session,
          evidence: EVIDENCE,
          settings: settings({
            reviewerProvider: PROVIDER,
            reviewerModel: MODEL,
            reviewerReasonLanguage: 'en',
          }),
        }),
      ),
      'REVIEWER_FAILED',
      'provider_finished_invalid',
    )
    expect(failure.message).toContain('finish reason')
  })

  it('rejects a cancelled core review through the adapter without returning allow', async () => {
    const controller = new AbortController()
    const ctx = {
      llm: {
        async listProviders() {
          return [PROVIDER]
        },
        async listModels() {
          return [MODEL]
        },
        stream() {
          const error = new DOMException('cancelled', 'AbortError')
          return {
            [Symbol.asyncIterator]() {
              return {
                next() {
                  controller.abort(error)
                  return Promise.reject(error)
                },
              }
            },
          }
        },
      },
    }
    const session = createReviewerSession(ctx, AGENT)
    const failure = expectFailure(
      await rejection(
        review({
          session,
          evidence: EVIDENCE,
          settings: settings({
            reviewerProvider: PROVIDER,
            reviewerModel: MODEL,
            reviewerReasonLanguage: 'en',
          }),
          signal: controller.signal,
        }),
      ),
      'CANCELLED',
    )
    expect(failure.message).toContain('cancelled')
  })
})
