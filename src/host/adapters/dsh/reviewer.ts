import { randomUUID } from 'node:crypto'
import { ReviewFailure } from '../../../core/errors.js'
import { isLanguageTag } from '../../../core/review/language.js'
import type {
  ReviewMessage,
  ReviewerContentBlock,
  ReviewerFinish,
  ReviewerFinishKind,
  ReviewerModelRequest,
  ReviewerModelResponse,
  ReviewerSessionPort,
  ReviewerToolCall,
  ReviewerToolDefinition,
  ReviewerToolResult,
} from '../../../core/ports.js'
import type { ReviewerRoute, Settings } from '../../../shared/settings.js'
import { effectiveReviewerRoute } from '../../../shared/settings.js'
import {
  listModelIds,
  listProviderIds,
  readSavedLanguagePreference,
  resolveFollowRoute,
  reviewerSessionIdFor,
  type DshReviewerAgent,
  type DshReviewerContext,
} from './models.js'
import { getService } from './runtime.js'

export type { DshReviewerAgent, DshReviewerContext } from './models.js'

const READ_ONLY_TOOL_NAMES = ['read', 'glob', 'grep'] as const
const READ_ONLY_TOOL_SET: ReadonlySet<string> = new Set(READ_ONLY_TOOL_NAMES)

/** DSH GenerateOptions 所需的最小请求结构；不导入宿主私有类型。 */
interface DshGenerateRequest {
  provider: string
  model: string
  reasoningEffort?: string
  sessionId?: string
  system: string
  messages: DshMessage[]
  tools: DshToolSchema[]
  signal?: AbortSignal | undefined
}

type DshMessage =
  | {
      role: 'user'
      id: string
      source: { kind: 'user' }
      content: ReviewerContentBlock[]
    }
  | {
      role: 'assistant'
      id: string
      source: { kind: 'model'; provider: string; model: string }
      content: ReviewerContentBlock[]
    }
  | {
      role: 'tool'
      id: string
      source: { kind: 'tool'; callId: string }
      toolCallId: string
      content: ReviewerContentBlock[]
      isError: boolean
    }

interface DshToolSchema {
  name: string
  description?: string
  parameters?: unknown
}

function isObjectLike(value: unknown): value is Record<string, unknown> {
  return value !== null && (typeof value === 'object' || typeof value === 'function')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function methodOf(
  target: unknown,
  name: string,
): ((...args: unknown[]) => unknown) | undefined {
  if (!isObjectLike(target)) return undefined
  try {
    const method = (target as Record<string, unknown>)[name]
    return typeof method === 'function' ? (method as (...args: unknown[]) => unknown) : undefined
  } catch {
    return undefined
  }
}

function invalidStream(): ReviewFailure {
  return new ReviewFailure(
    'REVIEWER_FAILED',
    'reviewer model response stream is malformed',
    'invalid_stream',
  )
}

function executionUnavailable(): ReviewFailure {
  return new ReviewFailure(
    'REVIEWER_FAILED',
    'reviewer read-only tool execution failed',
    'tool_execution_unavailable',
  )
}

function abortError(signal: AbortSignal): unknown {
  const reason: unknown = signal.reason
  return reason === undefined
    ? new DOMException('The operation was aborted', 'AbortError')
    : reason
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) throw abortError(signal)
}

/**
 * 跟随宿主系统 locale 的语言提示。仅作为已保存偏好的后备；
 * 不可用、抛错或非法标签都返回 undefined，由核心最终回退到 en。
 */
function systemLanguageTag(): string | undefined {
  try {
    const locale: unknown = Intl.DateTimeFormat().resolvedOptions().locale
    return isLanguageTag(locale) ? locale : undefined
  } catch {
    return undefined
  }
}

// ---------------------------------------------------------------------------
// 只读工具声明与执行
// ---------------------------------------------------------------------------

function tryGetTool(
  get: (...args: unknown[]) => unknown,
  service: unknown,
  args: readonly unknown[],
): unknown {
  try {
    return Reflect.apply(get, service, args)
  } catch {
    return undefined
  }
}

/**
 * 只按白名单名称向真实工具目录索取定义，并重建为领域三字段对象。
 * 返回的 definition.name 与请求名称不符、形状非法或读取抛错时跳过该工具，
 * 防止宿主目录里的任意工具借名进入审查请求。
 * 查找作用域必须与执行作用域一致：DSH 对无 agent 的 get/execute 使用默认根，
 * 因此 agent 已定义时只查 [name, agent]，绝不回退到可能属于另一根的 [name]。
 */
function readRegisteredTools(
  ctx: DshReviewerContext,
  agent: DshReviewerAgent | undefined,
): ReviewerToolDefinition[] {
  const service = getService(ctx, 'tools')
  const get = methodOf(service, 'get')
  if (get === undefined) return []

  const tools: ReviewerToolDefinition[] = []
  for (const name of READ_ONLY_TOOL_NAMES) {
    const raw = tryGetTool(get, service, agent === undefined ? [name] : [name, agent])
    if (!isRecord(raw)) continue
    try {
      const declaredName = raw.name
      if (
        declaredName !== undefined &&
        declaredName !== null &&
        declaredName !== '' &&
        (typeof declaredName !== 'string' || declaredName !== name)
      ) {
        continue
      }
      const definition: ReviewerToolDefinition = { name }
      const description = raw.description
      if (typeof description === 'string') definition.description = description
      const parameters = raw.parameters
      if (parameters !== undefined) definition.parameters = parameters
      tools.push(definition)
    } catch {
      // 定义属性的 getter 抛错时视该工具未注册，不影响其余只读工具。
    }
  }
  return tools
}

function toolError(callId: string, text: string): ReviewerToolResult {
  return { callId, content: [{ type: 'text', text }], isError: true }
}

/** 将工具结果内容收窄为领域块；空数组、未知块或字段畸形均视为不可用。 */
function normalizeContentBlock(raw: unknown): ReviewerContentBlock | undefined {
  if (!isRecord(raw)) return undefined
  try {
    const type = raw.type
    if (type === 'text') {
      const text = raw.text
      return typeof text === 'string' ? { type: 'text', text } : undefined
    }
    if (type === 'reasoning') {
      const text = raw.text
      return typeof text === 'string' ? { type: 'reasoning', text } : undefined
    }
    if (type === 'tool-call') {
      const id = raw.id
      const name = raw.name
      const args = raw.arguments
      if (
        typeof id !== 'string' ||
        id.length === 0 ||
        typeof name !== 'string' ||
        typeof args !== 'string'
      ) {
        return undefined
      }
      return { type: 'tool-call', id, name, arguments: args }
    }
    return undefined
  } catch {
    return undefined
  }
}

function normalizeToolContent(value: unknown): ReviewerContentBlock[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined
  const blocks: ReviewerContentBlock[] = []
  for (const raw of value as readonly unknown[]) {
    const block = normalizeContentBlock(raw)
    if (block === undefined) return undefined
    blocks.push(block)
  }
  return blocks
}

function normalizeExecutionResult(
  callId: string,
  found: boolean,
  raw: unknown,
): ReviewerToolResult {
  if (!found || raw === undefined || raw === null) {
    return toolError(callId, 'The read-only tool returned no result.')
  }
  if (!isRecord(raw)) return toolError(callId, 'The read-only tool returned no usable content.')
  let content: unknown
  let isError: unknown
  try {
    content = raw.content
    isError = raw.isError
  } catch {
    return toolError(callId, 'The read-only tool returned no usable content.')
  }
  const blocks = normalizeToolContent(content)
  if (blocks === undefined) {
    // 宿主可能返回图片等核心无法表示的内容；转成明确的错误结果，不伪造成功。
    return toolError(callId, 'The read-only tool returned no usable content.')
  }
  return { callId, content: blocks, isError: isError === true }
}

// ---------------------------------------------------------------------------
// 请求翻译
// ---------------------------------------------------------------------------

function copyBlock(block: ReviewerContentBlock): ReviewerContentBlock {
  if (block.type === 'text') return { type: 'text', text: block.text }
  if (block.type === 'reasoning') return { type: 'reasoning', text: block.text }
  return { type: 'tool-call', id: block.id, name: block.name, arguments: block.arguments }
}

function copyBlocks(blocks: readonly ReviewerContentBlock[]): ReviewerContentBlock[] {
  return blocks.map(copyBlock)
}

/**
 * 领域消息到 DSH 消息的翻译：
 * - 每条消息在边界生成新的宿主 id，不复用也不缓存领域身份；
 * - user/assistant/tool 分别补全宿主 source；工具结果携带 callId 与 isError；
 * - 助手来源只记录当前路由的 provider/model。
 */
function toDshMessages(
  messages: readonly ReviewMessage[],
  route: { provider: string; model: string },
): DshMessage[] {
  return messages.map((message) => {
    const content = copyBlocks(message.content)
    if (message.role === 'tool') {
      return {
        role: 'tool',
        id: randomUUID(),
        source: { kind: 'tool', callId: message.toolCallId },
        toolCallId: message.toolCallId,
        content,
        isError: message.isError,
      }
    }
    if (message.role === 'assistant') {
      return {
        role: 'assistant',
        id: randomUUID(),
        source: { kind: 'model', provider: route.provider, model: route.model },
        content,
      }
    }
    return {
      role: 'user',
      id: randomUUID(),
      source: { kind: 'user' },
      content,
    }
  })
}

function toDshTool(tool: ReviewerToolDefinition): DshToolSchema {
  const schema: DshToolSchema = { name: tool.name }
  if (tool.description !== undefined) schema.description = tool.description
  if (tool.parameters !== undefined) schema.parameters = tool.parameters
  return schema
}

function toDshRequest(request: ReviewerModelRequest): DshGenerateRequest {
  const dshRequest: DshGenerateRequest = {
    provider: request.route.provider,
    model: request.route.model,
    system: request.systemPrompt,
    messages: toDshMessages(request.messages, request.route),
    tools: request.tools.map(toDshTool),
    signal: request.signal,
  }
  const reasoningEffort = request.route.reasoningEffort
  // 空推理强度整体省略，让提供方使用自己的默认值。
  if (reasoningEffort !== undefined && reasoningEffort !== '') {
    dshRequest.reasoningEffort = reasoningEffort
  }
  // 只有调用方提供了非空请求会话 id 时才发送；核心已保证其带 -auto-reviewer 后缀。
  if (request.sessionId !== undefined && request.sessionId.length > 0) {
    dshRequest.sessionId = request.sessionId
  }
  return dshRequest
}

// ---------------------------------------------------------------------------
// 流块组装
// ---------------------------------------------------------------------------

type OpenBlockType = 'text' | 'reasoning' | 'tool-call'

interface ReplyPart {
  type: OpenBlockType
  text: string
  id?: string
  name?: string
  args: string
  closed?: ReviewerContentBlock
}

function isOpenBlockType(value: unknown): value is OpenBlockType {
  return value === 'text' || value === 'reasoning' || value === 'tool-call'
}

function readBlockIndex(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw invalidStream()
  }
  return value
}

/**
 * 缺省的提供方结束原因不默认为 stop：生成一个领域联合之外、但核心会
 * 按未知 kind 拒绝的标记，使核心的严格结束原因校验负责失败关闭。
 */
function invalidFinish(): ReviewerFinish {
  return { kind: 'invalid' as unknown as ReviewerFinishKind }
}

function normalizeFinishFailure(raw: unknown): { code: string } | undefined {
  if (!isObjectLike(raw)) return undefined
  try {
    const code = (raw as Record<string, unknown>).code
    return typeof code === 'string' && code.length > 0 ? { code } : undefined
  } catch {
    return undefined
  }
}

/**
 * 严格映射提供方结束原因：
 * - stop / tool-calls / max-tokens 原样表达；
 * - error 只保留安全分类用的字符串 code，不保留原始错误文本；
 * - aborted 表达为显式 aborted；
 * - 缺失、畸形或未知值返回无效 finish，由核心映射为 provider_finished_invalid。
 */
function normalizeFinish(rawReason: unknown): ReviewerFinish {
  if (!isRecord(rawReason)) return invalidFinish()
  let kind: unknown
  try {
    kind = rawReason.kind
  } catch {
    return invalidFinish()
  }
  if (kind === 'stop' || kind === 'tool-calls' || kind === 'max-tokens') return { kind }
  if (kind === 'aborted') return { kind: 'aborted' }
  if (kind === 'error') {
    let rawFailure: unknown
    try {
      rawFailure = rawReason.failure
    } catch {
      rawFailure = undefined
    }
    const failure = normalizeFinishFailure(rawFailure)
    return failure === undefined ? { kind: 'error' } : { kind: 'error', failure }
  }
  return invalidFinish()
}

/**
 * 把 DSH 流块累积为领域响应。
 * 块按索引排序输出（不依赖到达顺序），稀疏索引不产生占位块；缺失
 * block-start/block-end 的增量流仍可组装，工具参数按增量拼接。
 * 已知块的畸形字段或同索引类型冲突会抛出 invalid_stream，绝不静默丢弃。
 */
class ReplyAssembler {
  private readonly parts = new Map<number, ReplyPart>()
  private rawUsage: unknown
  private usageSeen = false
  private rawFinish: unknown

  private ensure(index: number, type: OpenBlockType): ReplyPart {
    let part = this.parts.get(index)
    if (part === undefined) {
      part = { type, text: '', args: '' }
      this.parts.set(index, part)
    } else if (part.type !== type) {
      throw invalidStream()
    }
    return part
  }

  push(chunk: unknown): void {
    // DSH 未来可能追加新的块/元数据类型；本适配器只消费已知块，其余忽略。
    if (!isRecord(chunk)) return
    const type = chunk.type
    switch (type) {
      case 'block-start': {
        const index = readBlockIndex(chunk.index)
        const blockType = chunk.blockType
        if (!isOpenBlockType(blockType)) throw invalidStream()
        this.ensure(index, blockType)
        return
      }
      case 'text-delta': {
        const index = readBlockIndex(chunk.index)
        const part = this.ensure(index, 'text')
        const text = chunk.text
        if (typeof text !== 'string') throw invalidStream()
        part.text += text
        return
      }
      case 'reasoning-delta': {
        const index = readBlockIndex(chunk.index)
        const part = this.ensure(index, 'reasoning')
        const text = chunk.text
        if (typeof text !== 'string') throw invalidStream()
        part.text += text
        return
      }
      case 'tool-call-delta': {
        const index = readBlockIndex(chunk.index)
        const part = this.ensure(index, 'tool-call')
        const id = chunk.id
        if (id !== undefined && id !== null) {
          if (typeof id !== 'string') throw invalidStream()
          if (id.length > 0) part.id = id
        }
        const name = chunk.name
        if (name !== undefined && name !== null) {
          if (typeof name !== 'string') throw invalidStream()
          if (name.length > 0) part.name = name
        }
        const delta = chunk.argumentsDelta
        if (delta !== undefined && delta !== null) {
          if (typeof delta !== 'string') throw invalidStream()
          part.args += delta
        }
        return
      }
      case 'block-end': {
        const index = readBlockIndex(chunk.index)
        const rawBlock = chunk.block
        if (!isRecord(rawBlock)) throw invalidStream()
        const blockType = rawBlock.type
        if (!isOpenBlockType(blockType)) throw invalidStream()
        const part = this.ensure(index, blockType)
        if (blockType === 'text' || blockType === 'reasoning') {
          const rawText = rawBlock.text
          if (rawText !== undefined && typeof rawText !== 'string') throw invalidStream()
          part.closed =
            typeof rawText === 'string'
              ? { type: blockType, text: rawText }
              : { type: blockType, text: part.text }
          return
        }
        const rawId = rawBlock.id
        const rawName = rawBlock.name
        const rawArguments = rawBlock.arguments
        if (rawId !== undefined && typeof rawId !== 'string') throw invalidStream()
        if (rawName !== undefined && typeof rawName !== 'string') throw invalidStream()
        if (rawArguments !== undefined && typeof rawArguments !== 'string') throw invalidStream()
        part.closed = {
          type: 'tool-call',
          id:
            typeof rawId === 'string' && rawId.length > 0
              ? rawId
              : (part.id ?? `call-${index}`),
          name: typeof rawName === 'string' ? rawName : (part.name ?? ''),
          arguments: typeof rawArguments === 'string' ? rawArguments : part.args,
        }
        return
      }
      case 'usage':
        // 用量原样保留给 shared/usage 校验；本层不补零、不推断总数。
        this.rawUsage = chunk.usage
        this.usageSeen = true
        return
      case 'finish':
        this.rawFinish = chunk.reason
        return
      default:
        return
    }
  }

  private blocks(): ReviewerContentBlock[] {
    const indices = [...this.parts.keys()].sort((left, right) => left - right)
    return indices.map((index) => {
      const part = this.parts.get(index)
      if (part === undefined) throw invalidStream()
      if (part.closed !== undefined) return copyBlock(part.closed)
      if (part.type === 'text') return { type: 'text', text: part.text }
      if (part.type === 'reasoning') return { type: 'reasoning', text: part.text }
      return {
        type: 'tool-call',
        id: part.id ?? `call-${index}`,
        name: part.name ?? '',
        arguments: part.args,
      }
    })
  }

  response(): ReviewerModelResponse {
    const blocks = this.blocks()
    const finish = normalizeFinish(this.rawFinish)
    const response: ReviewerModelResponse = { blocks, finish }
    if (this.usageSeen && this.rawUsage !== undefined) response.usage = this.rawUsage
    return response
  }
}

// ---------------------------------------------------------------------------
// 会话端口
// ---------------------------------------------------------------------------

/**
 * 创建绑定到 DSH ctx/agent 的审查会话端口。
 * 所有模型流与只读工具访问都留在本适配器；不创建子代理或会话，
 * 也不读取项目指令、技能目录或运行时上下文。
 */
export function createReviewerSession(
  ctx: DshReviewerContext,
  agent?: DshReviewerAgent,
): ReviewerSessionPort {
  return {
    resolveRoute(settings: Settings): ReviewerRoute {
      const followRoute =
        settings.reviewerRouteMode === 'follow' ? resolveFollowRoute(agent) : undefined
      return effectiveReviewerRoute(settings, followRoute)
    },

    get tools(): readonly ReviewerToolDefinition[] {
      // 每次读取都重新确认宿主当前真实注册的只读工具，不缓存声明快照。
      return readRegisteredTools(ctx, agent)
    },

    languageHint(): string | undefined {
      const saved = readSavedLanguagePreference(ctx)
      if (saved !== undefined) return saved
      return systemLanguageTag()
    },

    requestSessionId(): string | undefined {
      return reviewerSessionIdFor(agent)
    },

    async verifyRoute(route: ReviewerRoute, signal?: AbortSignal): Promise<void> {
      throwIfAborted(signal)
      if (!isRecord(route)) {
        throw new ReviewFailure('REVIEWER_MODEL_UNAVAILABLE', 'reviewer model route is unavailable')
      }
      let provider: unknown
      let model: unknown
      try {
        provider = route.provider
        model = route.model
      } catch {
        throw new ReviewFailure('REVIEWER_MODEL_UNAVAILABLE', 'reviewer model route is unavailable')
      }
      if (
        typeof provider !== 'string' ||
        typeof model !== 'string' ||
        provider.trim() === '' ||
        model.trim() === ''
      ) {
        throw new ReviewFailure('REVIEWER_MODEL_UNAVAILABLE', 'reviewer model route is unavailable')
      }

      let providers: string[]
      try {
        providers = await listProviderIds(ctx)
      } catch {
        if (signal?.aborted === true) throw abortError(signal)
        // 目录缺失、方法缺失、抛错与非数组结果统一映射为稳定失败码，不泄漏原始错误。
        throw new ReviewFailure(
          'REVIEWER_MODEL_UNAVAILABLE',
          'reviewer provider is unavailable',
        )
      }
      throwIfAborted(signal)
      if (!providers.includes(provider)) {
        throw new ReviewFailure('REVIEWER_MODEL_UNAVAILABLE', 'reviewer provider is unavailable')
      }

      let models: string[]
      try {
        models = await listModelIds(ctx, provider)
      } catch {
        if (signal?.aborted === true) throw abortError(signal)
        throw new ReviewFailure(
          'REVIEWER_MODEL_UNAVAILABLE',
          'reviewer model is unavailable for the selected provider',
        )
      }
      throwIfAborted(signal)
      if (!models.includes(model)) {
        throw new ReviewFailure(
          'REVIEWER_MODEL_UNAVAILABLE',
          'reviewer model is unavailable for the selected provider',
        )
      }
    },

    async complete(request: ReviewerModelRequest): Promise<ReviewerModelResponse> {
      throwIfAborted(request.signal)
      const llm = getService(ctx, 'llm')
      const stream = methodOf(llm, 'stream')
      if (stream === undefined) {
        throw new ReviewFailure(
          'REVIEWER_FAILED',
          'reviewer model stream is unavailable',
          'llm_stream_unavailable',
        )
      }
      const dshRequest = toDshRequest(request)
      // 同步抛错与迭代器异常都原样传播：核心据此把 AbortError 归为取消、
      // 把其余异常脱敏为 REVIEWER_FAILED；本层不吞掉取消或伪造成功响应。
      const streamed: unknown = Reflect.apply(stream, llm, [dshRequest])
      if (
        !isObjectLike(streamed) ||
        (typeof (streamed as Record<PropertyKey, unknown>)[Symbol.asyncIterator] !== 'function' &&
          typeof (streamed as Record<PropertyKey, unknown>)[Symbol.iterator] !== 'function')
      ) {
        throw new ReviewFailure(
          'REVIEWER_FAILED',
          'reviewer model stream is unavailable',
          'invalid_stream',
        )
      }
      const assembler = new ReplyAssembler()
      for await (const chunk of streamed as unknown as AsyncIterable<unknown>) {
        throwIfAborted(request.signal)
        assembler.push(chunk)
      }
      throwIfAborted(request.signal)
      return assembler.response()
    },

    async executeTools(
      calls: readonly ReviewerToolCall[],
      signal?: AbortSignal,
    ): Promise<readonly ReviewerToolResult[]> {
      throwIfAborted(signal)
      // 双重过滤：既限于只读白名单，又必须在执行前重新确认宿主仍真实注册。
      const registered = new Set(readRegisteredTools(ctx, agent).map((tool) => tool.name))
      const output: Array<ReviewerToolResult | undefined> = new Array(calls.length)
      const eligibleIndices: number[] = []
      const eligibleCalls: ReviewerToolCall[] = []

      for (const [index, call] of calls.entries()) {
        if (READ_ONLY_TOOL_SET.has(call.name) && registered.has(call.name)) {
          eligibleIndices.push(index)
          // 只传递领域三字段，避免调用对象夹带宿主管线信息。
          eligibleCalls.push({ id: call.id, name: call.name, arguments: call.arguments })
        } else {
          output[index] = toolError(call.id, `Tool "${call.name}" is not available to the reviewer.`)
        }
      }

      if (eligibleCalls.length > 0) {
        const service = getService(ctx, 'tools')
        const execute = methodOf(service, 'execute')
        if (execute === undefined) throw executionUnavailable()
        throwIfAborted(signal)
        // 批量执行异常由调用方处理；此处不转换为工具结果，避免把宿主故障伪装成模型可重试的输出。
        const batch: unknown = await Reflect.apply(execute, service, [
          { calls: eligibleCalls, signal, agent },
        ])
        throwIfAborted(signal)
        const results = new Map<string, unknown>()
        const batchRecords = isRecord(batch) ? batch.results : undefined
        if (Array.isArray(batchRecords)) {
          for (const entry of batchRecords as readonly unknown[]) {
            if (!isRecord(entry)) continue
            let callId: unknown
            let result: unknown
            try {
              callId = entry.callId
              result = entry.result
            } catch {
              continue
            }
            // 同一 callId 重复出现时只认第一条，防止后到的结果覆盖已选结果。
            if (typeof callId !== 'string' || results.has(callId)) continue
            results.set(callId, result)
          }
        }
        for (const index of eligibleIndices) {
          const call = calls[index]
          if (call === undefined) continue
          const found = results.has(call.id)
          output[index] = normalizeExecutionResult(
            call.id,
            found,
            found ? results.get(call.id) : undefined,
          )
        }
      }

      return output.map((result, index) => {
        if (result !== undefined) return result
        const call = calls[index]
        // 理论上所有位置都已在前面的分支赋值；保留安全回退以防数组形状异常。
        return toolError(call?.id ?? `call-${index}`, 'The read-only tool returned no result.')
      })
    },
  }
}
