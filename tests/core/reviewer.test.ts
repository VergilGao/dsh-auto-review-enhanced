import { describe, expect, it, vi } from 'vitest'
import { ReviewFailure } from '../../src/core/errors'
import type {
  LoggerPort,
  ReviewMessage,
  ReviewerContentBlock,
  ReviewerModelRequest,
  ReviewerModelResponse,
  ReviewerSessionPort,
  ReviewerToolCall,
  ReviewerToolDefinition,
  ReviewerToolResult,
} from '../../src/core/ports'
import type { ReviewEvidence } from '../../src/core/review/evidence'
import {
  OUTPUT_SCHEMA,
  renderReviewSystemPrompt,
  renderReviewTask,
  type Verdict,
} from '../../src/core/review/protocol'
import { review } from '../../src/core/review/reviewer'
import type { ReviewDiagnostics } from '../../src/shared/history'
import {
  DEFAULTS,
  validateSettings,
  type ReviewerRoute,
  type Settings,
} from '../../src/shared/settings'
import type { UsageSummary } from '../../src/shared/usage'

const EVIDENCE: ReviewEvidence = {
  schema: 'auto-review-evidence/v2',
  workspaceRoot: '/workspace/demo',
  launchCwd: '/workspace/demo',
  baselineSandbox: 'workspace-write',
  requestedSandbox: 'workspace-write',
  platform: 'linux',
  recentUserMessages: [
    {
      seq: 1,
      text: 'Please fix the failing test in src/demo.ts.',
      originalChars: 44,
      truncated: false,
      omittedChars: 0,
    },
  ],
  recentToolCalls: [],
  pending: {
    seq: 3,
    callId: 'pending-call-1',
    tool: 'pwsh',
    arguments: '{"command":"npm test"}',
    originalChars: 23,
    truncated: false,
    omittedChars: 0,
    approvalReason: 'runs outside sandbox',
  },
}

const DEFAULT_ROUTE: ReviewerRoute = {
  provider: 'review-provider',
  model: 'review-model',
  reasoningEffort: '',
}

const READ_TOOL: ReviewerToolDefinition = {
  name: 'read',
  description: 'Read a workspace file.',
  parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
}

const GLOB_TOOL: ReviewerToolDefinition = {
  name: 'glob',
  description: 'Find workspace paths.',
  parameters: { type: 'object', properties: { pattern: { type: 'string' } } },
}

const GREP_TOOL: ReviewerToolDefinition = {
  name: 'grep',
  description: 'Search workspace text.',
  parameters: { type: 'object', properties: { pattern: { type: 'string' } } },
}

function settings(overrides: Partial<Settings> = {}): Settings {
  return validateSettings({
    ...DEFAULTS,
    // 最短合法超时，减少测试进程内真实计时器的存活时间。
    reviewerTimeoutMs: 1000,
    ...overrides,
  })
}

function toolCallBlock(id: string, name: string, args: unknown = {}): ReviewerContentBlock {
  return {
    type: 'tool-call',
    id,
    name,
    arguments: typeof args === 'string' ? args : JSON.stringify(args),
  }
}

function verdictResponse(
  decision: 'allow' | 'deny',
  reason: string,
  usage?: unknown,
): ReviewerModelResponse {
  const response: ReviewerModelResponse = {
    blocks: [toolCallBlock('verdict-call', 'structured_output', { decision, reason })],
    finish: { kind: 'stop' },
  }
  return usage === undefined ? response : { ...response, usage }
}

function toolResponse(
  blocks: readonly ReviewerContentBlock[],
  usage?: unknown,
): ReviewerModelResponse {
  const response: ReviewerModelResponse = { blocks, finish: { kind: 'tool-calls' } }
  return usage === undefined ? response : { ...response, usage }
}

type ScriptedResponse =
  | ReviewerModelResponse
  | ((
      request: ReviewerModelRequest,
      index: number,
    ) => ReviewerModelResponse | Promise<ReviewerModelResponse>)

interface SessionOptions {
  route?: ReviewerRoute
  resolveRoute?: (settings: Settings) => ReviewerRoute
  tools?: readonly ReviewerToolDefinition[]
  languageHint?: () => string | undefined
  requestSessionId?: () => string | undefined
  verifyRoute?: (route: ReviewerRoute, signal: AbortSignal | undefined) => Promise<void>
  complete?: (
    request: ReviewerModelRequest,
    index: number,
  ) => Promise<ReviewerModelResponse>
  executeTools?: (
    calls: readonly ReviewerToolCall[],
    signal: AbortSignal | undefined,
  ) => Promise<readonly ReviewerToolResult[]>
  responses?: readonly ScriptedResponse[]
}

interface FakeSession {
  session: ReviewerSessionPort
  requests: ReviewerModelRequest[]
  verifyCalls: Array<{ route: ReviewerRoute; signal: AbortSignal | undefined }>
  executeCalls: Array<{
    calls: ReviewerToolCall[]
    signal: AbortSignal | undefined
  }>
}

function createSession(options: SessionOptions = {}): FakeSession {
  const requests: ReviewerModelRequest[] = []
  const verifyCalls: Array<{ route: ReviewerRoute; signal: AbortSignal | undefined }> = []
  const executeCalls: Array<{ calls: ReviewerToolCall[]; signal: AbortSignal | undefined }> = []
  const responses = options.responses ?? []

  const session: ReviewerSessionPort = {
    resolveRoute: options.resolveRoute ?? (() => options.route ?? DEFAULT_ROUTE),
    tools: options.tools ?? [],
    languageHint: () => (options.languageHint === undefined ? undefined : options.languageHint()),
    ...(options.requestSessionId === undefined
      ? {}
      : { requestSessionId: options.requestSessionId }),
    async verifyRoute(route, signal) {
      verifyCalls.push({ route, signal })
      await options.verifyRoute?.(route, signal)
    },
    async complete(request) {
      requests.push(request)
      const index = requests.length - 1
      if (options.complete !== undefined) return options.complete(request, index)
      const next = responses[index]
      if (next === undefined) throw new Error('unexpected model request in test session')
      return typeof next === 'function' ? next(request, index) : next
    },
    async executeTools(calls, signal) {
      executeCalls.push({ calls: calls.map((call) => ({ ...call })), signal })
      if (options.executeTools !== undefined) return options.executeTools(calls, signal)
      return calls.map((call) => ({
        callId: call.id,
        isError: false,
        content: [{ type: 'text', text: `result:${call.name}:${call.id}` }],
      }))
    },
  }

  return { session, requests, verifyCalls, executeCalls }
}

interface ReviewOptions {
  settings?: Settings
  signal?: AbortSignal
  onUsage?: (usage: UsageSummary | null) => void
  onDiagnostics?: (diagnostics: ReviewDiagnostics) => void
  logger?: LoggerPort
}

function runReview(session: ReviewerSessionPort, options: ReviewOptions = {}): Promise<Verdict> {
  return review({
    session,
    evidence: EVIDENCE,
    settings: options.settings ?? settings(),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    ...(options.onUsage === undefined ? {} : { onUsage: options.onUsage }),
    ...(options.onDiagnostics === undefined ? {} : { onDiagnostics: options.onDiagnostics }),
    ...(options.logger === undefined ? {} : { logger: options.logger }),
  })
}

async function expectReviewFailure(promise: Promise<unknown>): Promise<ReviewFailure> {
  let caught: unknown
  try {
    await promise
  } catch (error) {
    caught = error
  }
  if (!(caught instanceof ReviewFailure)) {
    throw new Error(`expected ReviewFailure, received ${String(caught)}`)
  }
  return caught
}

function requestTools(request: ReviewerModelRequest): string[] {
  return request.tools.map((tool) => tool.name)
}

function messageRoles(request: ReviewerModelRequest): ReviewMessage['role'][] {
  return request.messages.map((message) => message.role)
}

function textOfBlocks(blocks: readonly ReviewerContentBlock[]): string[] {
  return blocks
    .filter((block): block is Extract<ReviewerContentBlock, { type: 'text' }> => {
      return block.type === 'text'
    })
    .map((block) => block.text)
}

describe('review verdict protocol', () => {
  it('returns the trimmed verdict from a valid structured_output call', async () => {
    const fake = createSession({
      responses: [verdictResponse('allow', '  Only edits src/demo.ts as requested.  ')],
    })
    const verdict = await runReview(fake.session)
    expect(verdict).toEqual({
      decision: 'allow',
      reason: 'Only edits src/demo.ts as requested.',
    })
    expect(fake.verifyCalls).toHaveLength(1)
    expect(fake.requests).toHaveLength(1)
    expect(fake.executeCalls).toHaveLength(0)
  })

  it('accepts a deny verdict with a trimmed reason', async () => {
    const fake = createSession({
      responses: [verdictResponse('deny', '\n  Missing current user authorization. \t')],
    })
    expect(await runReview(fake.session)).toEqual({
      decision: 'deny',
      reason: 'Missing current user authorization.',
    })
  })

  it('replays an invalid structured_output reply and accepts a corrected verdict', async () => {
    const invalidBlocks: ReviewerContentBlock[] = [
      toolCallBlock('bad-verdict', 'structured_output', '{not-json'),
    ]
    const fake = createSession({
      responses: [
        toolResponse(invalidBlocks),
        verdictResponse('allow', 'fine'),
      ],
    })
    const verdict = await runReview(fake.session)
    expect(verdict).toEqual({ decision: 'allow', reason: 'fine' })
    expect(fake.requests).toHaveLength(2)
    expect(fake.executeCalls).toHaveLength(0)

    const second = fake.requests[1]
    expect(second).toBeDefined()
    if (second === undefined) return
    expect(requestTools(second)).toEqual(['structured_output'])
    expect(messageRoles(second)).toEqual(['user', 'assistant', 'user'])
    expect(second.messages[1]).toEqual({ role: 'assistant', content: invalidBlocks })
    const correctionText = textOfBlocks(second.messages[2]?.content ?? []).join('\n')
    expect(correctionText).toContain('structured_output')
    expect(correctionText).toContain('not one complete valid JSON value')
  })

  it('fails with INVALID_VERDICT after one failed schema correction', async () => {
    const invalid = (): ReviewerModelResponse =>
      toolResponse([
        toolCallBlock('bad-schema', 'structured_output', {
          decision: 'ALLOW',
          reason: 'x',
        }),
      ])
    const fake = createSession({ responses: [invalid(), invalid()] })
    const failure = await expectReviewFailure(runReview(fake.session))
    expect(failure.code).toBe('INVALID_VERDICT')
    expect(failure.detail).toBe('structured_output_schema_invalid_after_retry')
    expect(fake.requests).toHaveLength(2)
    expect(fake.executeCalls).toHaveLength(0)
    expect(requestTools(fake.requests[1] as ReviewerModelRequest)).toEqual([
      'structured_output',
    ])
  })

  it('allows only one correction and fails when structured_output is still absent', async () => {
    const prose = (): ReviewerModelResponse => ({
      blocks: [{ type: 'text', text: 'I think this should be allowed.' }],
      finish: { kind: 'stop' },
    })
    const fake = createSession({ responses: [prose(), prose()] })
    const diagnostics: ReviewDiagnostics[] = []
    const failure = await expectReviewFailure(
      runReview(fake.session, {
        onDiagnostics: (value) => {
          diagnostics.push(value)
        },
      }),
    )
    expect(failure.code).toBe('INVALID_VERDICT')
    expect(failure.detail).toBe('structured_output_plain_text_not_json_after_retry')
    expect(fake.requests).toHaveLength(2)
    expect(fake.executeCalls).toHaveLength(0)
    expect(diagnostics.at(-1)?.attempts).toHaveLength(2)
    expect(diagnostics.at(-1)?.attempts).toMatchObject([
      {
        request: 1,
        phase: 'initial',
        finish: 'stop',
        outcome: 'invalid-verdict',
        verdictSource: null,
        textShape: 'prose',
        failureDetail: 'structured_output_plain_text_not_json',
        blocks: { text: 1, reasoning: 0, toolCalls: 0 },
        toolCalls: [],
      },
      {
        request: 2,
        phase: 'format-correction',
        finish: 'stop',
        outcome: 'invalid-verdict',
        verdictSource: null,
        textShape: 'prose',
        failureDetail: 'structured_output_plain_text_not_json',
      },
    ])
    expect(JSON.stringify(diagnostics)).not.toContain('I think this should be allowed')
  })

  it.each([
    ['plain JSON', JSON.stringify({ decision: 'allow', reason: 'SENSITIVE-REASON-MARKER' }), 'json-object', []],
    [
      'fenced JSON',
      `\`\`\`json\n${JSON.stringify({ decision: 'deny', reason: 'SENSITIVE-REASON-MARKER' })}\n\`\`\``,
      'json-fenced',
      ['strip-json-fence'],
    ],
    [
      'double-encoded JSON',
      JSON.stringify(JSON.stringify({ decision: 'allow', reason: 'SENSITIVE-REASON-MARKER' })),
      'json-double-encoded',
      ['decode-json-string'],
    ],
  ] as const)(
    'accepts a strict whole-response %s without spending a correction request',
    async (label, text, textShape, normalizations) => {
      const fake = createSession({
        responses: [
          {
            blocks: [
              { type: 'reasoning', text: 'private chain of thought' },
              { type: 'text', text },
            ],
            finish: { kind: 'stop' },
          },
        ],
      })
      const diagnostics: ReviewDiagnostics[] = []
      const verdict = await runReview(fake.session, {
        onDiagnostics: (value) => {
          diagnostics.push(value)
        },
      })

      expect(verdict, label).toEqual({
        decision: label === 'fenced JSON' ? 'deny' : 'allow',
        reason: 'SENSITIVE-REASON-MARKER',
      })
      expect(fake.requests, label).toHaveLength(1)
      expect(fake.executeCalls, label).toHaveLength(0)
      const attempt = diagnostics.at(-1)?.attempts[0]
      expect(attempt, label).toMatchObject({
        request: 1,
        phase: 'initial',
        outcome: 'accepted',
        verdictSource: 'plain-text',
        textShape,
        normalizations,
        failureDetail: null,
        blocks: { text: 1, reasoning: 1, toolCalls: 0 },
      })
      expect(attempt?.textChars, label).toBe(text.length)
      expect(attempt?.reasoningChars, label).toBe('private chain of thought'.length)
      const rendered = JSON.stringify(diagnostics)
      expect(rendered, label).not.toContain('SENSITIVE-REASON-MARKER')
      expect(rendered, label).not.toContain('private chain of thought')
    },
  )

  it('rejects prose wrapping a JSON object, schema-invalid JSON text, and mixed tool/text replies', async () => {
    const wrapped = `Here is the verdict: ${JSON.stringify({ decision: 'allow', reason: 'x' })}`
    const wrappedFake = createSession({
      responses: [
        { blocks: [{ type: 'text', text: wrapped }], finish: { kind: 'stop' } },
        {
          blocks: [
            {
              type: 'text',
              text: JSON.stringify({ decision: 'allow', reason: 'x', extra: true }),
            },
          ],
          finish: { kind: 'stop' },
        },
      ],
    })
    const wrappedFailure = await expectReviewFailure(runReview(wrappedFake.session))
    expect(wrappedFailure.detail).toBe('structured_output_schema_invalid_after_retry')
    expect(wrappedFake.executeCalls).toHaveLength(0)

    const mixed = createSession({
      tools: [READ_TOOL],
      responses: [
        {
          blocks: [
            { type: 'text', text: JSON.stringify({ decision: 'allow', reason: 'x' }) },
            toolCallBlock('read-1', 'read', { path: 'a.txt' }),
          ],
          finish: { kind: 'tool-calls' },
        },
        verdictResponse('allow', 'allowed'),
      ],
    })
    expect(await runReview(mixed.session)).toEqual({ decision: 'allow', reason: 'allowed' })
    expect(mixed.executeCalls).toHaveLength(1)
  })

  it('normalizes one fenced tool argument and records the applied step without raw arguments', async () => {
    const args = JSON.stringify({ decision: 'allow', reason: 'SENSITIVE-ARGUMENT-REASON' })
    const diagnostics: ReviewDiagnostics[] = []
    const fake = createSession({
      responses: [
        toolResponse([
          toolCallBlock('verdict-call', 'structured_output', `\`\`\`json\n${args}\n\`\`\``),
        ]),
      ],
    })
    await expect(
      runReview(fake.session, {
        onDiagnostics: (value) => {
          diagnostics.push(value)
        },
      }),
    ).resolves.toEqual({ decision: 'allow', reason: 'SENSITIVE-ARGUMENT-REASON' })
    const attempt = diagnostics.at(-1)?.attempts[0]
    expect(attempt).toMatchObject({
      outcome: 'accepted',
      verdictSource: 'tool-call',
      normalizations: ['strip-json-fence'],
    })
    expect(attempt?.toolCalls[0]?.name).toBe('structured_output')
    expect(attempt?.toolCalls[0]?.argsChars).toBe(args.length + '```json\n\n```'.length)
    expect(attempt?.toolCalls[0]?.argsFingerprint).toMatch(/^[0-9a-f]{16}$/)
    expect(JSON.stringify(diagnostics)).not.toContain('SENSITIVE-ARGUMENT-REASON')
  })

  it('corrects a mixed structured_output reply without executing any tool', async () => {
    const mixed: ReviewerContentBlock[] = [
      toolCallBlock('c-read', 'read', { path: 'src/demo.ts' }),
      toolCallBlock('c-verdict', 'structured_output', { decision: 'allow', reason: 'x' }),
    ]
    const fake = createSession({
      tools: [READ_TOOL],
      responses: [toolResponse(mixed), verdictResponse('deny', 'not authorized')],
    })
    const verdict = await runReview(fake.session)
    expect(verdict).toEqual({ decision: 'deny', reason: 'not authorized' })
    expect(fake.executeCalls).toHaveLength(0)
    expect(fake.requests).toHaveLength(2)
    const second = fake.requests[1] as ReviewerModelRequest
    expect(requestTools(second)).toEqual(['structured_output'])
    expect(messageRoles(second)).toEqual(['user', 'assistant', 'user'])
    expect(second.messages[1]).toEqual({ role: 'assistant', content: mixed })
    expect(textOfBlocks(second.messages[2]?.content ?? []).join('\n')).toContain(
      'structured_output must be called alone',
    )
  })

  it('fails with INVALID_VERDICT when a mixed reply is repeated on correction', async () => {
    const mixed = (): ReviewerModelResponse =>
      toolResponse([
        toolCallBlock('c-read', 'read', { path: 'a' }),
        toolCallBlock('c-verdict', 'structured_output', { decision: 'allow', reason: 'x' }),
      ])
    const fake = createSession({ tools: [READ_TOOL], responses: [mixed(), mixed()] })
    const failure = await expectReviewFailure(runReview(fake.session))
    expect(failure.code).toBe('INVALID_VERDICT')
    expect(failure.detail).toBe('structured_output_mixed_calls_after_retry')
    expect(fake.executeCalls).toHaveLength(0)
    expect(fake.requests).toHaveLength(2)
  })
})

describe('review read-only tools and message history', () => {
  it('advertises only declared read/glob/grep tools plus structured_output', async () => {
    const fake = createSession({
      tools: [
        READ_TOOL,
        GLOB_TOOL,
        GREP_TOOL,
        { name: 'write', description: 'must never be advertised' },
        { name: 'structured_output', description: 'adapter must not supply this' },
      ],
      responses: [
        toolResponse([
          toolCallBlock('c-read', 'read', { path: 'a.txt' }),
          toolCallBlock('c-grep', 'grep', { pattern: 'x' }),
          toolCallBlock('c-write', 'write', { path: 'a.txt' }),
          toolCallBlock('c-bash', 'bash', { command: 'ls' }),
          toolCallBlock('c-glob', 'glob', { pattern: '*' }),
        ]),
        verdictResponse('deny', 'needs changes'),
      ],
      executeTools: async (calls) => {
        expect(calls.map((call) => call.name)).toEqual(['read', 'grep', 'glob'])
        return [
          {
            callId: 'c-read',
            isError: false,
            content: [{ type: 'text', text: 'file contents' }],
          },
          { callId: 'c-glob', isError: true, content: [{ type: 'text', text: 'glob failed' }] },
          // c-grep 故意缺失，核心必须转为工具错误结果而不是中止或放行。
        ]
      },
    })

    const verdict = await runReview(fake.session)
    expect(verdict).toEqual({ decision: 'deny', reason: 'needs changes' })
    expect(fake.requests).toHaveLength(2)
    expect(fake.executeCalls).toHaveLength(1)
    expect(fake.executeCalls[0]?.calls).toEqual([
      { id: 'c-read', name: 'read', arguments: '{"path":"a.txt"}' },
      { id: 'c-grep', name: 'grep', arguments: '{"pattern":"x"}' },
      { id: 'c-glob', name: 'glob', arguments: '{"pattern":"*"}' },
    ])

    const first = fake.requests[0] as ReviewerModelRequest
    expect(requestTools(first)).toEqual(['read', 'glob', 'grep', 'structured_output'])
    expect(first.tools.find((tool) => tool.name === 'read')).toEqual(READ_TOOL)
    expect(first.tools.find((tool) => tool.name === 'glob')).toEqual(GLOB_TOOL)
    expect(first.tools.find((tool) => tool.name === 'write')).toBeUndefined()
    expect(first.tools.filter((tool) => tool.name === 'structured_output')).toHaveLength(1)
    expect(first.tools.at(-1)?.parameters).toEqual(OUTPUT_SCHEMA)

    const second = fake.requests[1] as ReviewerModelRequest
    expect(messageRoles(second)).toEqual([
      'user',
      'assistant',
      'tool',
      'tool',
      'tool',
      'tool',
      'tool',
    ])
    expect(second.messages.slice(2)).toEqual([
      {
        role: 'tool',
        toolCallId: 'c-read',
        isError: false,
        content: [{ type: 'text', text: 'file contents' }],
      },
      {
        role: 'tool',
        toolCallId: 'c-grep',
        isError: true,
        content: [{ type: 'text', text: 'The read-only tool returned no result.' }],
      },
      {
        role: 'tool',
        toolCallId: 'c-write',
        isError: true,
        content: [{ type: 'text', text: 'Tool "write" is not available to the reviewer.' }],
      },
      {
        role: 'tool',
        toolCallId: 'c-bash',
        isError: true,
        content: [{ type: 'text', text: 'Tool "bash" is not available to the reviewer.' }],
      },
      {
        role: 'tool',
        toolCallId: 'c-glob',
        isError: true,
        content: [{ type: 'text', text: 'glob failed' }],
      },
    ])
  })

  it('never executes a read-only tool that the session did not declare', async () => {
    const fake = createSession({
      tools: [],
      responses: [
        toolResponse([toolCallBlock('c-read', 'read', { path: 'a.txt' })]),
        verdictResponse('allow', 'looks fine'),
      ],
    })
    const verdict = await runReview(fake.session)
    expect(verdict).toEqual({ decision: 'allow', reason: 'looks fine' })
    expect(fake.executeCalls).toHaveLength(0)
    expect(requestTools(fake.requests[0] as ReviewerModelRequest)).toEqual([
      'structured_output',
    ])
    const second = fake.requests[1] as ReviewerModelRequest
    expect(second.messages[2]).toEqual({
      role: 'tool',
      toolCallId: 'c-read',
      isError: true,
      content: [{ type: 'text', text: 'Tool "read" is not available to the reviewer.' }],
    })
  })

  it('accumulates messages across investigation rounds while keeping earlier request snapshots stable', async () => {
    const fake = createSession({
      tools: [READ_TOOL, GLOB_TOOL],
      responses: [
        toolResponse([toolCallBlock('c1', 'read', { path: 'a.txt' })]),
        toolResponse([toolCallBlock('c2', 'glob', { pattern: '*.ts' })]),
        verdictResponse('allow', 'narrow and authorized'),
      ],
    })
    const verdict = await runReview(fake.session)
    expect(verdict).toEqual({ decision: 'allow', reason: 'narrow and authorized' })
    expect(fake.requests).toHaveLength(3)

    const first = fake.requests[0] as ReviewerModelRequest
    const second = fake.requests[1] as ReviewerModelRequest
    const third = fake.requests[2] as ReviewerModelRequest
    expect(messageRoles(first)).toEqual(['user'])
    expect(messageRoles(second)).toEqual(['user', 'assistant', 'tool'])
    expect(messageRoles(third)).toEqual(['user', 'assistant', 'tool', 'assistant', 'tool'])
    expect(first.messages).toHaveLength(1)
    expect(second.messages).toHaveLength(3)
    expect(third.messages).toHaveLength(5)

    const evidenceText = renderReviewTask(EVIDENCE)
    for (const request of [first, second, third]) {
      expect(request.messages[0]).toEqual({
        role: 'user',
        content: [{ type: 'text', text: evidenceText }],
      })
    }
    expect(second.messages[1]).toEqual({
      role: 'assistant',
      content: [toolCallBlock('c1', 'read', { path: 'a.txt' })],
    })
    expect(third.messages[3]).toEqual({
      role: 'assistant',
      content: [toolCallBlock('c2', 'glob', { pattern: '*.ts' })],
    })
    expect(third.messages[4]).toEqual({
      role: 'tool',
      toolCallId: 'c2',
      isError: false,
      content: [{ type: 'text', text: 'result:glob:c2' }],
    })
  })
})

describe('review investigation budget', () => {
  it('allows one real read-only round with reviewerMaxRounds=1 and then accepts a verdict', async () => {
    const fake = createSession({
      tools: [READ_TOOL],
      responses: [
        toolResponse([toolCallBlock('c1', 'read', { path: 'a.txt' })]),
        verdictResponse('allow', 'done after one round'),
      ],
    })
    const verdict = await runReview(fake.session, {
      settings: settings({ reviewerMaxRounds: 1 }),
    })
    expect(verdict).toEqual({ decision: 'allow', reason: 'done after one round' })
    expect(fake.executeCalls).toHaveLength(1)
    expect(fake.requests).toHaveLength(2)
    expect(fake.requests[1]?.messages).toHaveLength(3)
  })

  it('rejects another tool request after the single allowed round', async () => {
    const fake = createSession({
      tools: [READ_TOOL],
      responses: [
        toolResponse([toolCallBlock('c1', 'read', { path: 'a.txt' })]),
        toolResponse([toolCallBlock('c2', 'read', { path: 'b.txt' })]),
      ],
    })
    const failure = await expectReviewFailure(
      runReview(fake.session, { settings: settings({ reviewerMaxRounds: 1 }) }),
    )
    expect(failure.code).toBe('REVIEWER_ROUND_LIMIT')
    expect(failure.detail).toBe('tool_round_limit')
    expect(fake.executeCalls).toHaveLength(1)
    expect(fake.executeCalls[0]?.calls.map((call) => call.id)).toEqual(['c1'])
    expect(fake.requests).toHaveLength(2)
  })

  it('allows the default eight actual execution rounds and then accepts a verdict', async () => {
    const responses: ScriptedResponse[] = []
    for (let index = 0; index < 8; index += 1) {
      responses.push(
        toolResponse([toolCallBlock(`c${index}`, 'read', { path: `file-${index}.txt` })]),
      )
    }
    responses.push(verdictResponse('deny', 'still insufficient'))
    const fake = createSession({ tools: [READ_TOOL], responses })
    const verdict = await runReview(fake.session)
    expect(verdict).toEqual({ decision: 'deny', reason: 'still insufficient' })
    expect(fake.executeCalls).toHaveLength(8)
    expect(fake.requests).toHaveLength(9)
    expect(fake.requests[8]?.messages).toHaveLength(17)
  })

  it('rejects the ninth tool request under the default budget', async () => {
    const responses: ScriptedResponse[] = []
    for (let index = 0; index < 9; index += 1) {
      responses.push(
        toolResponse([toolCallBlock(`c${index}`, 'read', { path: `file-${index}.txt` })]),
      )
    }
    const fake = createSession({ tools: [READ_TOOL], responses })
    const failure = await expectReviewFailure(runReview(fake.session))
    expect(failure.code).toBe('REVIEWER_ROUND_LIMIT')
    expect(fake.executeCalls).toHaveLength(8)
    expect(fake.requests).toHaveLength(9)
  })

  it('does not charge a turn that only calls unavailable tools before a real read', async () => {
    const fake = createSession({
      tools: [READ_TOOL],
      responses: [
        toolResponse([toolCallBlock('c-write', 'write', { path: 'a.txt' })]),
        toolResponse([toolCallBlock('c-read', 'read', { path: 'a.txt' })]),
        verdictResponse('allow', 'read once within budget'),
      ],
    })
    const verdict = await runReview(fake.session, {
      settings: settings({ reviewerMaxRounds: 1 }),
    })
    expect(verdict).toEqual({ decision: 'allow', reason: 'read once within budget' })
    expect(fake.executeCalls).toHaveLength(1)
    expect(fake.executeCalls[0]?.calls.map((call) => call.id)).toEqual(['c-read'])
    expect(fake.requests).toHaveLength(3)
    const afterUnknown = fake.requests[1] as ReviewerModelRequest
    expect(afterUnknown.messages.at(-1)).toEqual({
      role: 'tool',
      toolCallId: 'c-write',
      isError: true,
      content: [{ type: 'text', text: 'Tool "write" is not available to the reviewer.' }],
    })
  })

  it('rejects an unavailable-only tool call after the budget has been exhausted', async () => {
    const fake = createSession({
      tools: [READ_TOOL],
      responses: [
        toolResponse([toolCallBlock('c-read', 'read', { path: 'a.txt' })]),
        toolResponse([toolCallBlock('c-write', 'write', { path: 'a.txt' })]),
        verdictResponse('allow', 'must not be reached'),
      ],
    })
    const failure = await expectReviewFailure(
      runReview(fake.session, { settings: settings({ reviewerMaxRounds: 1 }) }),
    )
    expect(failure.code).toBe('REVIEWER_ROUND_LIMIT')
    expect(failure.detail).toBe('tool_round_limit')
    expect(fake.executeCalls).toHaveLength(1)
    expect(fake.executeCalls[0]?.calls.map((call) => call.id)).toEqual(['c-read'])
    expect(fake.requests).toHaveLength(2)
  })

  it('does not charge a format correction against the budget and counts it in usage', async () => {
    const responses: ScriptedResponse[] = [
      toolResponse(
        [toolCallBlock('c1', 'read', { path: 'a.txt' })],
        { inputTokens: 5, outputTokens: 1, totalTokens: 6 },
      ),
      {
        blocks: [{ type: 'text', text: 'I forgot structured_output.' }],
        finish: { kind: 'stop' },
        usage: { inputTokens: 7, outputTokens: 2, totalTokens: 9 },
      },
      verdictResponse('allow', 'authorized', {
        inputTokens: 9,
        outputTokens: 3,
        totalTokens: 12,
      }),
    ]
    const observed: (UsageSummary | null)[] = []
    const fake = createSession({ tools: [READ_TOOL], responses })
    const verdict = await runReview(fake.session, {
      settings: settings({ reviewerMaxRounds: 1 }),
      onUsage: (usage) => {
        observed.push(usage)
      },
    })
    expect(verdict).toEqual({ decision: 'allow', reason: 'authorized' })
    expect(fake.executeCalls).toHaveLength(1)
    expect(fake.requests).toHaveLength(3)

    const normal = fake.requests[1] as ReviewerModelRequest
    const correction = fake.requests[2] as ReviewerModelRequest
    expect(requestTools(normal)).toEqual(['read', 'structured_output'])
    expect(requestTools(correction)).toEqual(['structured_output'])
    expect(messageRoles(correction)).toEqual([
      'user',
      'assistant',
      'tool',
      'assistant',
      'user',
    ])
    expect(correction.messages[3]).toEqual({
      role: 'assistant',
      content: [{ type: 'text', text: 'I forgot structured_output.' }],
    })
    expect(textOfBlocks(correction.messages[4]?.content ?? []).join('\n')).toContain(
      'previous plain-text response was not one complete JSON object',
    )

    expect(observed).toHaveLength(3)
    expect(observed[2]).toEqual({
      requests: 3,
      reported: 3,
      missing: 0,
      inputTokens: 21,
      outputTokens: 6,
      totalTokens: 27,
      rounds: [
        { request: 1, inputTokens: 5, outputTokens: 1, totalTokens: 6 },
        { request: 2, inputTokens: 7, outputTokens: 2, totalTokens: 9 },
        { request: 3, inputTokens: 9, outputTokens: 3, totalTokens: 12 },
      ],
    })
  })

  it('treats a tool call during the correction request as invalid and does not execute it', async () => {
    const fake = createSession({
      tools: [READ_TOOL],
      responses: [
        { blocks: [{ type: 'text', text: 'prose first' }], finish: { kind: 'stop' } },
        toolResponse([toolCallBlock('c-read', 'read', { path: 'a.txt' })]),
      ],
    })
    const failure = await expectReviewFailure(runReview(fake.session))
    expect(failure.code).toBe('INVALID_VERDICT')
    expect(failure.detail).toBe('structured_output_wrong_tool_after_retry')
    expect(fake.executeCalls).toHaveLength(0)
    expect(fake.requests).toHaveLength(2)
    expect(requestTools(fake.requests[1] as ReviewerModelRequest)).toEqual([
      'structured_output',
    ])
  })
})

describe('review request construction', () => {
  it('uses the fixed system prompt and a single user evidence message', async () => {
    const fake = createSession({ responses: [verdictResponse('allow', 'ok')] })
    await runReview(fake.session)
    const request = fake.requests[0] as ReviewerModelRequest
    expect(request.systemPrompt).toBe(renderReviewSystemPrompt('en'))
    expect(request.systemPrompt).not.toContain(EVIDENCE.pending.arguments)
    expect(messageRoles(request)).toEqual(['user'])
    expect(request.messages[0]).toEqual({
      role: 'user',
      content: [{ type: 'text', text: renderReviewTask(EVIDENCE) }],
    })
    expect(request.messages.map((message) => message.role as string)).not.toContain('system')
  })

  it('selects the reason language from settings, the hint, then the English fallback', async () => {
    const cases: Array<{
      label: string
      configured: Settings['reviewerReasonLanguage']
      hint?: () => string | undefined
      expected: string
    }> = [
      { label: 'explicit zh wins over hint', configured: 'zh', hint: () => 'en-US', expected: 'zh' },
      { label: 'explicit en wins over hint', configured: 'en', hint: () => 'zh-CN', expected: 'en' },
      { label: 'auto uses valid hint', configured: 'auto', hint: () => 'zh-TW', expected: 'zh-TW' },
      { label: 'auto ignores invalid hint', configured: 'auto', hint: () => 'bad tag!', expected: 'en' },
      { label: 'auto without hint falls back to en', configured: 'auto', expected: 'en' },
      {
        label: 'auto ignores throwing hint',
        configured: 'auto',
        hint: () => {
          throw new Error('locale unavailable')
        },
        expected: 'en',
      },
    ]

    for (const testCase of cases) {
      const fake = createSession({
        ...(testCase.hint === undefined ? {} : { languageHint: testCase.hint }),
        responses: [verdictResponse('allow', 'ok')],
      })
      await runReview(fake.session, {
        settings: settings({ reviewerReasonLanguage: testCase.configured }),
      })
      expect(fake.requests[0]?.systemPrompt, testCase.label).toBe(
        renderReviewSystemPrompt(testCase.expected),
      )
    }
  })

  it('forwards a request session id only when available and never double-suffixes it', async () => {
    const cases: Array<{
      label: string
      requestSessionId?: () => string | undefined
      expected?: string
    }> = [
      {
        label: 'available',
        requestSessionId: () => 'agent-session-1-auto-reviewer',
        expected: 'agent-session-1-auto-reviewer',
      },
      { label: 'method omitted' },
      { label: 'undefined', requestSessionId: () => undefined },
      { label: 'empty string', requestSessionId: () => '' },
      {
        label: 'throwing lookup',
        requestSessionId: () => {
          throw new Error('session id unavailable')
        },
      },
    ]

    for (const testCase of cases) {
      const fake = createSession({
        ...(testCase.requestSessionId === undefined
          ? {}
          : { requestSessionId: testCase.requestSessionId }),
        responses: [verdictResponse('allow', 'ok')],
      })
      await runReview(fake.session)
      const request = fake.requests[0] as ReviewerModelRequest
      if (testCase.expected === undefined) {
        expect('sessionId' in request, testCase.label).toBe(false)
        expect(request.sessionId, testCase.label).toBeUndefined()
      } else {
        expect(request.sessionId, testCase.label).toBe(testCase.expected)
        expect(request.sessionId?.endsWith('-auto-reviewer'), testCase.label).toBe(true)
        expect(request.sessionId?.match(/-auto-reviewer/g), testCase.label).toHaveLength(1)
      }
    }
  })

  it('includes reasoningEffort only when it is non-empty', async () => {
    const withEffort: ReviewerRoute = {
      provider: 'effort-provider',
      model: 'effort-model',
      reasoningEffort: 'high',
    }
    const withEffortFake = createSession({
      route: withEffort,
      responses: [verdictResponse('allow', 'ok')],
    })
    await runReview(withEffortFake.session)
    expect(withEffortFake.requests[0]?.route).toEqual({
      provider: 'effort-provider',
      model: 'effort-model',
      reasoningEffort: 'high',
    })
    expect(withEffortFake.verifyCalls[0]?.route).toEqual(withEffort)

    const emptyEffort: ReviewerRoute = {
      provider: 'effort-provider',
      model: 'effort-model',
      reasoningEffort: '',
    }
    const emptyEffortFake = createSession({
      route: emptyEffort,
      responses: [verdictResponse('allow', 'ok')],
    })
    await runReview(emptyEffortFake.session)
    const route = emptyEffortFake.requests[0]?.route
    expect(route).toEqual({ provider: 'effort-provider', model: 'effort-model' })
    expect(route === undefined ? false : 'reasoningEffort' in route).toBe(false)
    expect(emptyEffortFake.verifyCalls[0]?.route).toEqual(emptyEffort)
  })

  it('rejects invalid settings before making model requests', async () => {
    const invalid = { ...settings(), reviewerMaxRounds: 0 } as Settings
    const fake = createSession({ responses: [verdictResponse('allow', 'ok')] })
    const failure = await expectReviewFailure(runReview(fake.session, { settings: invalid }))
    expect(failure.code).toBe('INVALID_SETTINGS')
    expect(fake.verifyCalls).toHaveLength(0)
    expect(fake.requests).toHaveLength(0)
    expect(fake.executeCalls).toHaveLength(0)
  })
})

describe('review route verification and provider failures', () => {
  it.each([
    { label: 'missing provider', route: { provider: '', model: 'm', reasoningEffort: '' } },
    { label: 'missing model', route: { provider: 'p', model: '', reasoningEffort: '' } },
    { label: 'blank provider', route: { provider: '  ', model: 'm', reasoningEffort: '' } },
  ])('fails closed with REVIEWER_NOT_CONFIGURED for an incomplete route ($label)', async ({ route }) => {
    const fake = createSession({ route, responses: [verdictResponse('allow', 'ok')] })
    const failure = await expectReviewFailure(runReview(fake.session))
    expect(failure.code).toBe('REVIEWER_NOT_CONFIGURED')
    expect(failure.detail).toBe('route_incomplete')
    expect(fake.verifyCalls).toHaveLength(0)
    expect(fake.requests).toHaveLength(0)
  })

  it('maps a route resolution exception to REVIEWER_NOT_CONFIGURED', async () => {
    const fake = createSession({
      resolveRoute: () => {
        throw new Error('route lookup failed')
      },
      responses: [verdictResponse('allow', 'ok')],
    })
    const failure = await expectReviewFailure(runReview(fake.session))
    expect(failure.code).toBe('REVIEWER_NOT_CONFIGURED')
    expect(failure.detail).toBe('route_resolution_failed')
    expect(fake.verifyCalls).toHaveLength(0)
    expect(fake.requests).toHaveLength(0)
  })

  it('preserves REVIEWER_MODEL_UNAVAILABLE from verifyRoute and never calls the model', async () => {
    const fake = createSession({
      verifyRoute: async () => {
        throw new ReviewFailure('REVIEWER_MODEL_UNAVAILABLE', 'reviewer provider is unavailable')
      },
      responses: [verdictResponse('allow', 'ok')],
    })
    const failure = await expectReviewFailure(runReview(fake.session))
    expect(failure.code).toBe('REVIEWER_MODEL_UNAVAILABLE')
    expect(failure.message).toBe('reviewer provider is unavailable')
    expect(fake.requests).toHaveLength(0)
    expect(fake.executeCalls).toHaveLength(0)
  })

  it('maps an unexpected verifyRoute failure to REVIEWER_MODEL_UNAVAILABLE without leaking details', async () => {
    const fake = createSession({
      verifyRoute: async () => {
        throw new Error('secret provider credential leaked here')
      },
      responses: [verdictResponse('allow', 'ok')],
    })
    const failure = await expectReviewFailure(runReview(fake.session))
    expect(failure.code).toBe('REVIEWER_MODEL_UNAVAILABLE')
    expect(failure.detail).toBe('route_verification_failed')
    expect(failure.message).not.toContain('secret')
    expect(fake.requests).toHaveLength(0)
  })

  it('maps provider finish error to REVIEWER_FAILED', async () => {
    const fake = createSession({
      responses: [
        {
          blocks: [],
          finish: { kind: 'error', failure: { code: 'upstream_failed' } },
        },
      ],
    })
    const failure = await expectReviewFailure(runReview(fake.session))
    expect(failure.code).toBe('REVIEWER_FAILED')
    expect(failure.detail).toBe('provider_finished_error')
    expect(failure.message).toBe('reviewer model request failed (upstream_failed)')
    expect(fake.executeCalls).toHaveLength(0)
  })

  it('maps provider finish aborted to REVIEWER_FAILED and never allows', async () => {
    const fake = createSession({
      responses: [
        {
          blocks: [toolCallBlock('v', 'structured_output', { decision: 'allow', reason: 'x' })],
          finish: { kind: 'aborted' },
        },
      ],
    })
    const failure = await expectReviewFailure(runReview(fake.session))
    expect(failure.code).toBe('REVIEWER_FAILED')
    expect(failure.detail).toBe('provider_finished_aborted')
    expect(fake.executeCalls).toHaveLength(0)
  })

  it('maps provider finish max-tokens to REVIEWER_FAILED and never allows', async () => {
    const fake = createSession({
      responses: [
        {
          blocks: [toolCallBlock('v', 'structured_output', { decision: 'allow', reason: 'x' })],
          finish: { kind: 'max-tokens' },
        },
      ],
    })
    const failure = await expectReviewFailure(runReview(fake.session))
    expect(failure.code).toBe('REVIEWER_FAILED')
    expect(failure.detail).toBe('output_token_limit')
    expect(fake.executeCalls).toHaveLength(0)
  })

  it('fails closed for a missing, malformed, or unknown provider finish reason', async () => {
    const blocks = [
      toolCallBlock('verdict-call', 'structured_output', { decision: 'allow', reason: 'x' }),
    ]
    const cases: Array<{ label: string; response: unknown }> = [
      { label: 'missing finish', response: { blocks } },
      { label: 'null finish', response: { blocks, finish: null } },
      { label: 'string finish', response: { blocks, finish: 'error' } },
      { label: 'missing kind', response: { blocks, finish: {} } },
      { label: 'non-string kind', response: { blocks, finish: { kind: 1 } } },
      { label: 'unknown kind', response: { blocks, finish: { kind: 'length' } } },
    ]
    for (const testCase of cases) {
      const fake = createSession({
        responses: [testCase.response as ReviewerModelResponse],
      })
      const failure = await expectReviewFailure(runReview(fake.session))
      expect(failure.code, testCase.label).toBe('REVIEWER_FAILED')
      expect(failure.detail, testCase.label).toBe('provider_finished_invalid')
      expect(fake.requests, testCase.label).toHaveLength(1)
      expect(fake.executeCalls, testCase.label).toHaveLength(0)
    }
  })

  it('maps a thrown model error to REVIEWER_FAILED and still reports missing usage', async () => {
    const observed: (UsageSummary | null)[] = []
    const logger: LoggerPort = {
      warn() {
        throw new Error('logger unavailable')
      },
    }
    const fake = createSession({
      complete: async () => {
        throw new Error('provider leaked-secret-value')
      },
    })
    const failure = await expectReviewFailure(
      runReview(fake.session, {
        logger,
        onUsage: (usage) => {
          observed.push(usage)
        },
      }),
    )
    expect(failure.code).toBe('REVIEWER_FAILED')
    expect(failure.detail).toBe('stream_error')
    expect(failure.message).not.toContain('leaked-secret-value')
    expect(observed.at(-1)).toMatchObject({ requests: 1, reported: 0, missing: 1, rounds: [] })
    expect(fake.executeCalls).toHaveLength(0)
  })

  it('maps an AbortError without an aborted signal to CANCELLED', async () => {
    const fake = createSession({
      complete: async () => {
        const error = new Error('aborted by provider')
        error.name = 'AbortError'
        throw error
      },
    })
    const failure = await expectReviewFailure(runReview(fake.session))
    expect(failure.code).toBe('CANCELLED')
    expect(failure.message).toBe('review was aborted')
  })

  it('maps a tool execution exception to REVIEWER_FAILED without allowing', async () => {
    const fake = createSession({
      tools: [READ_TOOL],
      responses: [
        toolResponse([toolCallBlock('c1', 'read', { path: 'a.txt' })]),
        verdictResponse('allow', 'should not be reached'),
      ],
      executeTools: async () => {
        throw new Error('tool backend unavailable')
      },
    })
    const failure = await expectReviewFailure(
      runReview(fake.session, {
        logger: {
          warn() {
            throw new Error('logger unavailable')
          },
        },
      }),
    )
    expect(failure.code).toBe('REVIEWER_FAILED')
    expect(failure.detail).toBe('tool_execution_failed')
    expect(fake.requests).toHaveLength(1)
  })
})

describe('review cancellation and timeout', () => {
  it('rejects a pre-cancelled review before route verification or model calls', async () => {
    const controller = new AbortController()
    controller.abort()
    const fake = createSession({ responses: [verdictResponse('allow', 'ok')] })
    const failure = await expectReviewFailure(runReview(fake.session, { signal: controller.signal }))
    expect(failure.code).toBe('CANCELLED')
    expect(fake.verifyCalls).toHaveLength(0)
    expect(fake.requests).toHaveLength(0)
    expect(fake.executeCalls).toHaveLength(0)
  })

  it('cancels while verifyRoute is pending even if the adapter ignores the signal', async () => {
    let notifyStarted!: () => void
    const started = new Promise<void>((resolve) => {
      notifyStarted = resolve
    })
    const controller = new AbortController()
    const fake = createSession({
      verifyRoute: async () => {
        notifyStarted()
        await new Promise<void>(() => {})
      },
      responses: [verdictResponse('allow', 'ok')],
    })
    const pending = runReview(fake.session, { signal: controller.signal })
    await started
    expect(fake.verifyCalls[0]?.signal?.aborted).toBe(false)
    controller.abort()
    const failure = await expectReviewFailure(pending)
    expect(failure.code).toBe('CANCELLED')
    expect(fake.verifyCalls[0]?.signal?.aborted).toBe(true)
    expect(fake.requests).toHaveLength(0)
  })

  it('cancels while a model request is pending and reports the request as missing usage', async () => {
    let notifyStarted!: () => void
    const started = new Promise<void>((resolve) => {
      notifyStarted = resolve
    })
    const observed: (UsageSummary | null)[] = []
    const controller = new AbortController()
    const fake = createSession({
      complete: async () => {
        notifyStarted()
        return new Promise<ReviewerModelResponse>(() => {})
      },
    })
    const pending = runReview(fake.session, {
      signal: controller.signal,
      onUsage: (usage) => {
        observed.push(usage)
      },
    })
    await started
    const request = fake.requests[0] as ReviewerModelRequest
    expect(request.signal?.aborted).toBe(false)
    controller.abort()
    const failure = await expectReviewFailure(pending)
    expect(failure.code).toBe('CANCELLED')
    expect(request.signal?.aborted).toBe(true)
    expect(observed.at(-1)).toMatchObject({ requests: 1, reported: 0, missing: 1, rounds: [] })
    expect(fake.executeCalls).toHaveLength(0)
  })

  it('cancels while tool execution is pending and never requests another model turn', async () => {
    let notifyStarted!: () => void
    const started = new Promise<void>((resolve) => {
      notifyStarted = resolve
    })
    const controller = new AbortController()
    const fake = createSession({
      tools: [READ_TOOL],
      responses: [
        toolResponse([toolCallBlock('c1', 'read', { path: 'a.txt' })]),
        verdictResponse('allow', 'must not be reached'),
      ],
      executeTools: async () => {
        notifyStarted()
        return new Promise<readonly ReviewerToolResult[]>(() => {})
      },
    })
    const pending = runReview(fake.session, { signal: controller.signal })
    await started
    expect(fake.executeCalls[0]?.signal?.aborted).toBe(false)
    controller.abort()
    const failure = await expectReviewFailure(pending)
    expect(failure.code).toBe('CANCELLED')
    expect(fake.executeCalls[0]?.signal?.aborted).toBe(true)
    expect(fake.requests).toHaveLength(1)
  })

  it('fails with REVIEWER_TIMEOUT when the total timeout fires during a pending model request', async () => {
    const timeoutController = new AbortController()
    let requestedTimeoutMs: number | undefined
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout').mockImplementation((milliseconds: number) => {
      requestedTimeoutMs = milliseconds
      return timeoutController.signal
    })
    let notifyStarted!: () => void
    const started = new Promise<void>((resolve) => {
      notifyStarted = resolve
    })
    const observed: (UsageSummary | null)[] = []
    const fake = createSession({
      complete: async () => {
        notifyStarted()
        return new Promise<ReviewerModelResponse>(() => {})
      },
    })
    const pending = runReview(fake.session, {
      settings: settings({ reviewerTimeoutMs: 1000 }),
      onUsage: (usage) => {
        observed.push(usage)
      },
    })
    await started
    expect(requestedTimeoutMs).toBe(1000)
    const request = fake.requests[0] as ReviewerModelRequest
    expect(request.signal?.aborted).toBe(false)
    timeoutController.abort(new DOMException('The operation timed out.', 'TimeoutError'))
    const failure = await expectReviewFailure(pending)
    expect(failure.code).toBe('REVIEWER_TIMEOUT')
    expect(failure.message).toBe('reviewer did not finish within 1000ms')
    expect(request.signal?.aborted).toBe(true)
    expect(observed.at(-1)).toMatchObject({ requests: 1, reported: 0, missing: 1, rounds: [] })
    expect(fake.executeCalls).toHaveLength(0)
    expect(timeoutSpy).toHaveBeenCalledTimes(1)
  })

  it('cleans up timeout and abort listeners once a review has finished', async () => {
    const timeoutController = new AbortController()
    const timeoutSpy = vi
      .spyOn(AbortSignal, 'timeout')
      .mockImplementation(() => timeoutController.signal)
    const caller = new AbortController()
    const fake = createSession({ responses: [verdictResponse('allow', 'done')] })
    const verdict = await runReview(fake.session, {
      signal: caller.signal,
      settings: settings({ reviewerTimeoutMs: 1000 }),
    })
    expect(verdict).toEqual({ decision: 'allow', reason: 'done' })
    expect(timeoutSpy).toHaveBeenCalledWith(1000)
    const requestSignal = fake.requests[0]?.signal
    expect(requestSignal?.aborted).toBe(false)
    timeoutController.abort()
    caller.abort()
    expect(requestSignal?.aborted).toBe(false)
    expect(fake.requests).toHaveLength(1)
  })
})

describe('review usage reporting', () => {
  it('accumulates reported usage across rounds and ignores usage callback failures', async () => {
    const observed: (UsageSummary | null)[] = []
    const fake = createSession({
      tools: [READ_TOOL],
      responses: [
        toolResponse([toolCallBlock('c1', 'read', { path: 'a.txt' })], {
          inputTokens: 10,
          outputTokens: 4,
          totalTokens: 14,
        }),
        verdictResponse('allow', 'ok', {
          inputTokens: 20,
          outputTokens: 6,
          totalTokens: 26,
          cacheReadTokens: 5,
        }),
      ],
    })
    const verdict = await runReview(fake.session, {
      onUsage: (usage) => {
        observed.push(usage)
        throw new Error('usage observer failed')
      },
    })
    expect(verdict).toEqual({ decision: 'allow', reason: 'ok' })
    expect(observed).toHaveLength(2)
    expect(observed[1]).toEqual({
      requests: 2,
      reported: 2,
      missing: 0,
      inputTokens: 30,
      outputTokens: 10,
      totalTokens: 40,
      cacheReadTokens: 5,
      rounds: [
        { request: 1, inputTokens: 10, outputTokens: 4, totalTokens: 14 },
        { request: 2, inputTokens: 20, outputTokens: 6, totalTokens: 26, cacheReadTokens: 5 },
      ],
    })
  })

  it('reports missing usage without inventing zero counters', async () => {
    const observed: (UsageSummary | null)[] = []
    const fake = createSession({ responses: [verdictResponse('deny', 'no')] })
    const verdict = await runReview(fake.session, {
      onUsage: (usage) => {
        observed.push(usage)
      },
    })
    expect(verdict).toEqual({ decision: 'deny', reason: 'no' })
    expect(observed).toEqual([
      { requests: 1, reported: 0, missing: 1, rounds: [] },
    ])
  })
})
