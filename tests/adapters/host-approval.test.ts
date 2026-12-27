import { describe, expect, it, vi } from 'vitest'
import {
  applyAutoDenyNotice,
  createApprovalInvocation,
  createAutoDenyNotice,
  type DshApprovalContext,
  type DshApprovalRequest,
} from '../../src/host/adapters/dsh/approval'
import type { ReviewerRoute, Settings } from '../../src/shared/settings'
import { DEFAULTS } from '../../src/shared/settings'

interface FakePresetService {
  presets: Record<string, unknown>
  emitCatalogChanged(): void
  current(session: unknown): string | undefined
}

function createContext(overrides: Record<string, unknown> = {}) {
  const current = vi.fn((_session: unknown): string | undefined => 'auto-review-enhanced-workspace')
  const ensure = vi.fn(async (..._args: readonly unknown[]): Promise<string> => '/workspace/demo')
  const permissionPresets: FakePresetService = {
    presets: {},
    emitCatalogChanged() {},
    current,
  }
  const context: Record<string, unknown> = {
    permissionPresets,
    workingDirectory: { ensure },
    ...overrides,
  }
  context.get = (name: string): unknown => context[name]
  return {
    ctx: context as unknown as DshApprovalContext,
    permissionPresets,
    current,
    ensure,
    context,
  }
}

function createAgent(events: unknown = [{ seq: 1, type: 'tool/call', data: { callId: 'call-1', name: 'pwsh', arguments: '{}' } }]) {
  return {
    session: {
      id: 'session-1',
      snapshotEvents: vi.fn(() => events),
      readEvents: vi.fn(async () => events),
    },
    options: { provider: 'follow-provider', model: 'follow-model', reasoningEffort: 'high' },
  }
}

function createRequest(agent: unknown = createAgent(), overrides: Record<string, unknown> = {}) {
  return {
    agent,
    toolName: 'pwsh',
    callId: 'call-1',
    reason: 'needs approval to run tests',
    signal: new AbortController().signal,
    ...overrides,
  } as unknown as DshApprovalRequest & Record<string, unknown>
}

describe('createApprovalInvocation', () => {
  it('maps the DSH request identity, reason, signal and reviewer session into the domain invocation', () => {
    const { ctx } = createContext()
    const agent = createAgent()
    const request = createRequest(agent)
    const invocation = createApprovalInvocation(ctx, request)

    expect(invocation.sessionId).toBe('session-1')
    expect(invocation.toolName).toBe('pwsh')
    expect(invocation.callId).toBe('call-1')
    expect(invocation.approvalReason).toBe('needs approval to run tests')
    expect(invocation.signal).toBe(request.signal)
    expect(invocation.reviewer).toBeDefined()
    expect(typeof invocation.reviewer.resolveRoute).toBe('function')
    expect(typeof invocation.reviewer.complete).toBe('function')
    expect(typeof invocation.reviewer.executeTools).toBe('function')

    const settings: Settings = {
      ...DEFAULTS,
      reviewerRouteMode: 'follow',
      reviewerProvider: 'configured-provider',
      reviewerModel: 'configured-model',
    }
    const route: ReviewerRoute = invocation.reviewer.resolveRoute(settings)
    expect(route).toEqual({ provider: 'follow-provider', model: 'follow-model', reasoningEffort: 'high' })
    expect(invocation.reviewer.requestSessionId?.()).toBe('session-1-auto-reviewer')
  })

  it('falls back to displayReason.en when reason is absent and tolerates missing identifiers', () => {
    const { ctx } = createContext()
    const agent = createAgent()
    const request = createRequest(agent, {
      reason: undefined,
      displayReason: { en: 'Localized reason', zh: '本地化理由' },
      callId: undefined,
    })
    const invocation = createApprovalInvocation(ctx, request)
    expect(invocation.approvalReason).toBe('Localized reason')
    expect(invocation.callId).toBeUndefined()

    const bare = createApprovalInvocation(ctx, {} as DshApprovalRequest)
    expect(bare.sessionId).toBe('')
    expect(bare.toolName).toBe('')
    expect(bare.callId).toBeUndefined()
    expect(bare.approvalReason).toBe('')
    expect(bare.signal).toBeUndefined()
  })

  it('treats an empty callId as absent and ignores non-string tool names', () => {
    const { ctx } = createContext()
    const empty = createApprovalInvocation(ctx, createRequest(createAgent(), { callId: '' }))
    expect(empty.callId).toBeUndefined()
    const malformed = createApprovalInvocation(ctx, {
      agent: { session: { id: 42 } },
      toolName: { bad: true },
      callId: { bad: true },
      reason: 7,
    } as unknown as DshApprovalRequest)
    expect(malformed.sessionId).toBe('')
    expect(malformed.toolName).toBe('')
    expect(malformed.callId).toBeUndefined()
    expect(malformed.approvalReason).toBe('')
  })

  it('re-queries the current preset for the request session on every selection check', async () => {
    const { ctx, current } = createContext()
    const agent = createAgent()
    const rawNext = vi.fn(async () => 'allowed-once')
    const invocation = createApprovalInvocation(ctx, createRequest(agent), rawNext)

    expect(invocation.isSelected()).toBe(true)
    expect(current).toHaveBeenCalledTimes(1)
    expect(current).toHaveBeenLastCalledWith(agent.session)

    current.mockReturnValue('read-only')
    expect(invocation.isSelected()).toBe(false)
    current.mockReturnValue('auto-review-enhanced-workspace')
    expect(invocation.isSelected()).toBe(true)
    expect(current).toHaveBeenCalledTimes(3)

    current.mockImplementation(() => {
      throw new Error('host failure')
    })
    expect(invocation.isSelected()).toBe(false)
    // 查询失败不是“确认非本预设”：已选中的调用必须失败关闭，不能调用原始 next。
    await expect(invocation.next()).resolves.toBe('unavailable')
    expect(rawNext).not.toHaveBeenCalled()

    const noPresets = createContext({ permissionPresets: undefined })
    const noPresetsInvocation = createApprovalInvocation(
      noPresets.ctx,
      createRequest(agent),
      rawNext,
    )
    expect(noPresetsInvocation.isSelected()).toBe(false)
    await expect(noPresetsInvocation.next()).resolves.toBe('unavailable')
    expect(rawNext).not.toHaveBeenCalled()
    // 通过 ctx.get 或直接属性访问都应能解析服务。
    const swapped = createContext()
    swapped.permissionPresets.current = () => 'auto-review-enhanced-workspace'
    expect(createApprovalInvocation(swapped.ctx, createRequest(agent)).isSelected()).toBe(true)
  })

  it('maps raw next only for a confirmed different preset, never after a failed lookup', async () => {
    const { ctx, current, permissionPresets } = createContext()
    const rawNext = vi.fn(async () => 'rejected')
    current.mockReturnValue('native-read-only')
    const confirmedOther = createApprovalInvocation(ctx, createRequest(), rawNext)
    expect(confirmedOther.isSelected()).toBe(false)
    await expect(confirmedOther.next()).resolves.toBe('rejected')
    expect(rawNext).toHaveBeenCalledTimes(1)

    current.mockReturnValue('auto-review-enhanced-workspace')
    const selected = createApprovalInvocation(ctx, createRequest(), rawNext)
    expect(selected.isSelected()).toBe(true)
    // 选中后查询结果退化/方法缺失：isSelected 为 false，但 next 必须失败关闭。
    current.mockReturnValue(undefined)
    expect(selected.isSelected()).toBe(false)
    await expect(selected.next()).resolves.toBe('unavailable')
    expect(rawNext).toHaveBeenCalledTimes(1)

    const missingMethod = createApprovalInvocation(ctx, createRequest(), rawNext)
    ;(permissionPresets as { current?: unknown }).current = undefined
    expect(missingMethod.isSelected()).toBe(false)
    await expect(missingMethod.next()).resolves.toBe('unavailable')
    expect(rawNext).toHaveBeenCalledTimes(1)
  })

  it('loads evidence through workingDirectory.ensure and prefers the asynchronous event reader', async () => {
    const { ctx, ensure } = createContext()
    const agent = createAgent()
    const events = [{ seq: 1, type: 'user/message', data: { content: 'run tests' } }]
    agent.session.readEvents.mockResolvedValue(events)
    const invocation = createApprovalInvocation(ctx, createRequest(agent))
    const signal = new AbortController().signal

    const loaded = await invocation.loadEvidenceContext(signal)
    expect(loaded).toEqual({
      cwd: '/workspace/demo',
      workspaceRoot: '/workspace/demo',
      platform: process.platform,
      events,
    })
    expect(ensure).toHaveBeenCalledTimes(1)
    expect(ensure.mock.calls[0]?.[0]).toBe(agent)
    expect(ensure.mock.calls[0]?.[1]).toBe(signal)
    expect(agent.session.readEvents).toHaveBeenCalledTimes(1)
    expect(agent.session.snapshotEvents).not.toHaveBeenCalled()
  })

  it('uses the authoritative sandbox-policy workspace root for the session', async () => {
    const resolve = vi.fn((_request: unknown) => ({
      workspaceRoot: 'C:\\workspace\\authoritative-root',
      mode: 'workspace-write',
    }))
    const { ctx, ensure } = createContext({ sandboxPolicy: { resolve } })
    const agent = createAgent()
    const events = [{ seq: 1, type: 'user/message', data: { content: 'edit external config' } }]
    agent.session.readEvents.mockResolvedValue(events)

    const loaded = await createApprovalInvocation(ctx, createRequest(agent)).loadEvidenceContext()

    expect(loaded).toEqual({
      cwd: '/workspace/demo',
      workspaceRoot: 'C:\\workspace\\authoritative-root',
      platform: process.platform,
      events,
    })
    expect(resolve).toHaveBeenCalledTimes(1)
    expect(resolve).toHaveBeenCalledWith({ session: agent.session })
    expect(ensure).toHaveBeenCalledTimes(1)
  })

  it('fails closed rather than substituting cwd when an available sandbox policy cannot resolve', async () => {
    for (const resolve of [
      vi.fn(() => {
        throw new Error('SECRET policy failure')
      }),
      vi.fn(async () => ({ workspaceRoot: '   ' })),
      vi.fn(() => ({ mode: 'workspace-write' })),
      vi.fn(() => ({ workspaceRoot: 42 })),
    ]) {
      const { ctx } = createContext({ sandboxPolicy: { resolve } })
      await expect(
        createApprovalInvocation(ctx, createRequest()).loadEvidenceContext(),
      ).rejects.toMatchObject({ code: 'EVIDENCE_UNAVAILABLE' })
    }
  })

  it('falls back to synchronous snapshotEvents when no asynchronous event reader exists', async () => {
    const { ctx, ensure } = createContext()
    const events = [{ seq: 2, type: 'tool/call', data: { callId: 'call-1', name: 'pwsh', arguments: '{}' } }]
    const agent = {
      session: { id: 'session-1', snapshotEvents: vi.fn(() => events) },
      options: {},
    }
    const invocation = createApprovalInvocation(ctx, createRequest(agent))
    await expect(invocation.loadEvidenceContext()).resolves.toEqual({
      cwd: '/workspace/demo',
      workspaceRoot: '/workspace/demo',
      platform: process.platform,
      events,
    })
    expect(ensure).toHaveBeenCalledTimes(1)
    expect(agent.session.snapshotEvents).toHaveBeenCalledTimes(1)
  })

  it('throws instead of fabricating evidence when cwd, events or methods are unavailable', async () => {
    const { ctx, ensure } = createContext()
    const agent = createAgent()
    const invocation = createApprovalInvocation(ctx, createRequest(agent))

    ensure.mockRejectedValueOnce(new Error('cwd unavailable'))
    await expect(invocation.loadEvidenceContext()).rejects.toThrow('cwd unavailable')

    ensure.mockResolvedValueOnce('')
    await expect(invocation.loadEvidenceContext()).rejects.toThrow()

    agent.session.readEvents.mockResolvedValueOnce({ not: 'an array' } as unknown as unknown[])
    await expect(invocation.loadEvidenceContext()).rejects.toThrow()

    agent.session.readEvents.mockRejectedValueOnce(new Error('read failed'))
    await expect(invocation.loadEvidenceContext()).rejects.toThrow('read failed')
    expect(agent.session.snapshotEvents).not.toHaveBeenCalled()

    const snapshotOnly = {
      session: {
        id: 'session-1',
        snapshotEvents: vi.fn(() => {
          throw new Error('snapshot failed')
        }),
      },
    }
    await expect(
      createApprovalInvocation(ctx, createRequest(snapshotOnly)).loadEvidenceContext(),
    ).rejects.toThrow('snapshot failed')

    const noSessionEvents = createApprovalInvocation(
      ctx,
      createRequest({ session: { id: 'session-1' }, options: {} }),
    )
    await expect(noSessionEvents.loadEvidenceContext()).rejects.toThrow()

    const noDirectory = createContext({ workingDirectory: undefined })
    await expect(
      createApprovalInvocation(noDirectory.ctx, createRequest(agent)).loadEvidenceContext(),
    ).rejects.toThrow()
  })

  it.each(['allowed-once', 'rejected', 'cancelled', 'unavailable'] as const)(
    'maps a raw next outcome of %s to the same DSH outcome string',
    async (outcome) => {
      const { ctx } = createContext()
      const next = vi.fn(async () => outcome)
      const invocation = createApprovalInvocation(ctx, createRequest(), next)
      await expect(invocation.next()).resolves.toBe(outcome)
      expect(next).toHaveBeenCalledTimes(1)
    },
  )

  it('normalizes unknown, malformed or thrown raw next results to unavailable', async () => {
    const { ctx } = createContext()
    const invocationFor = (next: () => unknown) =>
      createApprovalInvocation(ctx, createRequest(), next as () => Promise<unknown>)

    await expect(invocationFor(async () => 'allow').next()).resolves.toBe('unavailable')
    await expect(invocationFor(async () => true).next()).resolves.toBe('unavailable')
    await expect(invocationFor(async () => undefined).next()).resolves.toBe('unavailable')
    await expect(
      invocationFor(async () => {
        throw new Error('human channel failed')
      }).next(),
    ).resolves.toBe('unavailable')
    // 缺少原始 next 时同样失败关闭。
    await expect(createApprovalInvocation(ctx, createRequest()).next()).resolves.toBe('unavailable')
  })
})

describe('automatic denial notice', () => {
  it('creates distinct text blocks for direct human, reviewer automatic, and human-reviewed reviewer denials', () => {
    const reviewerAuto = createAutoDenyNotice({
      kind: 'reviewer-auto',
      reason: 'The command would delete the repository.',
    })
    expect(reviewerAuto.type).toBe('text')
    expect(reviewerAuto.text).toContain('reviewer model automatically denied this call')
    expect(reviewerAuto.text).toContain('no human reviewed the denial')
    expect(reviewerAuto.text).toContain('Review reason: The command would delete the repository.')
    expect(reviewerAuto.text).toContain('Native tool error follows')
    expect(reviewerAuto.text.indexOf('Native tool error follows')).toBeGreaterThan(
      reviewerAuto.text.indexOf('The command would delete the repository.'),
    )

    const reviewerHuman = createAutoDenyNotice({
      kind: 'reviewer-human',
      reason: 'The reviewer was concerned about scope.',
    })
    expect(reviewerHuman.text).toContain('reviewer model denied this call')
    expect(reviewerHuman.text).toContain(
      'a human reviewed that denial and still rejected it',
    )
    expect(reviewerHuman.text).toContain('Review reason: The reviewer was concerned about scope.')
    expect(reviewerHuman.text).not.toBe(reviewerAuto.text)

    const humanDirect = createAutoDenyNotice({ kind: 'human-direct' })
    expect(humanDirect.text).toContain('human reviewer directly rejected this call')
    expect(humanDirect.text).toContain('no reviewer-model denial')
    expect(humanDirect.text).not.toContain('Review reason:')
    expect(humanDirect.text).toContain('Native tool error follows')

    const policy = createAutoDenyNotice({
      kind: 'failure-policy',
      reason: 'Automatic review failed (REVIEWER_FAILED); failurePolicy=deny rejected this call.',
    })
    expect(policy.text).toContain('failure policy rejected this call without human review')
    expect(policy.text).toContain('failurePolicy=deny')
  })

  it('prepends the notice to block feedback while preserving kind, native content and extra fields', () => {
    const native = [{ type: 'text', text: 'native block feedback' }]
    const decision = { kind: 'block', feedback: native, info: { code: 'DENIED' } }
    const denial = { kind: 'reviewer-auto' as const, reason: 'policy reason' }
    const result = applyAutoDenyNotice(decision, [{ type: 'image', data: 'native' }], denial)
    expect(result).not.toBe(decision)
    expect(result.kind).toBe('block')
    expect(result.info).toBe(decision.info)
    expect(result.feedback[0]).toEqual(createAutoDenyNotice(denial))
    expect(result.feedback[1]).toBe(native[0])
    expect(result.feedback).toHaveLength(2)
    expect(native).toHaveLength(1)
  })

  it('prepends the notice to accept content and falls back to the native result content', () => {
    const native = [{ type: 'text', text: 'native tool error' }]
    const withContent = applyAutoDenyNotice(
      { kind: 'accept', content: native, additionalContexts: [{ role: 'user' }] },
      [{ type: 'text', text: 'ignored result content' }],
      { kind: 'reviewer-human', reason: 'reason one' },
    )
    expect(withContent.kind).toBe('accept')
    expect(withContent.content[0]).toEqual(
      createAutoDenyNotice({ kind: 'reviewer-human', reason: 'reason one' }),
    )
    expect(withContent.content[1]).toBe(native[0])
    expect(withContent.additionalContexts).toEqual([{ role: 'user' }])
    expect(native).toHaveLength(1)

    const withoutContent = applyAutoDenyNotice(
      { kind: 'accept' } as { kind: 'accept'; content?: unknown[] },
      native,
      { kind: 'human-direct' },
    )
    expect(withoutContent.kind).toBe('accept')
    expect(withoutContent.content).toEqual([createAutoDenyNotice({ kind: 'human-direct' }), native[0]])
  })

  it('handles non-array content safely and never overwrites a value-form accept decision', () => {
    for (const bad of ['text', 42, { type: 'text', text: 'not an array' }, null, undefined]) {
      const block = applyAutoDenyNotice(
        { kind: 'block', feedback: bad },
        bad,
        { kind: 'reviewer-auto', reason: 'block reason' },
      )
      expect(block.kind).toBe('block')
      expect(block.feedback).toEqual([
        createAutoDenyNotice({ kind: 'reviewer-auto', reason: 'block reason' }),
      ])

      const accept = applyAutoDenyNotice(
        { kind: 'accept', content: bad },
        bad,
        { kind: 'human-direct' },
      )
      expect(accept.kind).toBe('accept')
      expect(accept.content).toEqual([createAutoDenyNotice({ kind: 'human-direct' })])
    }

    const blockFromNative = applyAutoDenyNotice(
      { kind: 'block', feedback: 'malformed' },
      [{ type: 'text', text: 'native error' }],
      { kind: 'reviewer-auto', reason: 'kept native' },
    )
    expect(blockFromNative.feedback[0]).toEqual(
      createAutoDenyNotice({ kind: 'reviewer-auto', reason: 'kept native' }),
    )
    expect(blockFromNative.feedback[1]).toEqual({ type: 'text', text: 'native error' })

    const valueDecision = { kind: 'accept', value: { ok: true } }
    const denial = { kind: 'human-direct' as const }
    expect(applyAutoDenyNotice(valueDecision, [], denial)).toBe(valueDecision)

    const malformedDecision = { kind: 'something-else' }
    expect(applyAutoDenyNotice(malformedDecision, [], denial)).toBe(malformedDecision)
    expect(applyAutoDenyNotice(null, [], denial)).toBeNull()
  })
})
