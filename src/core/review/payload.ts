import type {
  ReviewAttemptToolCall,
  ReviewTextShape,
  ReviewVerdictNormalization,
} from '../../shared/history.js'
import type { ReviewerContentBlock, ReviewerToolCall } from '../ports.js'

export interface NormalizedVerdictPayload {
  text: string
  normalizations: ReviewVerdictNormalization[]
}

export interface AnalyzedTextPayload extends NormalizedVerdictPayload {
  shape: ReviewTextShape
}

export interface BlockSummary {
  readonly blocks: {
    readonly text: number
    readonly reasoning: number
    readonly toolCalls: number
  }
  readonly textChars: number
  readonly reasoningChars: number
  readonly text: string
  readonly hasText: boolean
}

export interface ToolCallDiagnosticSummary {
  readonly toolCalls: ReviewAttemptToolCall[]
  readonly toolCallsOmitted: number
}

const MAX_DIAGNOSTIC_TOOL_CALLS = 8

function addNormalization(
  operations: ReviewVerdictNormalization[],
  operation: ReviewVerdictNormalization,
): void {
  if (!operations.includes(operation)) operations.push(operation)
}

function wholeJsonFence(text: string): string | null {
  const match = /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*```$/iu.exec(text)
  const content = match?.[1]
  // 多段围栏或内容里再次出现围栏标记时，不把首尾误当成同一层包装。
  return content === undefined || content.includes('```') ? null : content
}

/**
 * 保守归一化裁决候选：只修复完整包裹层，绝不从说明文字中抽取对象或猜测 JSON 语法。
 * 依次移除一个 BOM、首尾空白、一个完整 Markdown JSON 围栏和一层 JSON 字符串包装。
 */
export function normalizeVerdictPayload(raw: string): NormalizedVerdictPayload {
  const source = typeof raw === 'string' ? raw : ''
  let text = source
  const normalizations: ReviewVerdictNormalization[] = []

  if (text.startsWith('\uFEFF')) {
    text = text.slice(1)
    addNormalization(normalizations, 'strip-bom')
  }
  const trimmed = text.trim()
  if (trimmed !== text) {
    addNormalization(normalizations, 'trim')
    text = trimmed
  }

  const fenced = wholeJsonFence(text)
  if (fenced !== null) {
    addNormalization(normalizations, 'strip-json-fence')
    text = fenced.trim()
  }

  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) {
    try {
      const decoded: unknown = JSON.parse(text)
      if (typeof decoded === 'string') {
        addNormalization(normalizations, 'decode-json-string')
        const decodedTrimmed = decoded.trim()
        if (decodedTrimmed !== decoded) addNormalization(normalizations, 'trim')
        text = decodedTrimmed
      }
    } catch {
      // 非法字符串包装不剥离，留给严格 JSON 解析失败。
    }
  }

  return { text, normalizations }
}

function isParsedObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 文本形态仅用于诊断统计；不保留或返回文本片段。 */
export function classifyTextShape(raw: string): ReviewTextShape {
  const normalized = normalizeVerdictPayload(raw)
  if (normalized.text.trim().length === 0) return 'empty'
  if (normalized.normalizations.includes('strip-json-fence')) return 'json-fenced'

  let parsed: unknown
  let validJson = false
  try {
    parsed = JSON.parse(normalized.text)
    validJson = true
  } catch {
    validJson = false
  }
  if (normalized.normalizations.includes('decode-json-string')) {
    return validJson && isParsedObject(parsed) ? 'json-double-encoded' : 'json-other'
  }
  if (validJson) return isParsedObject(parsed) ? 'json-object' : 'json-other'
  return /^[{["]/u.test(normalized.text) ? 'json-malformed' : 'prose'
}

export function analyzeTextPayload(raw: string): AnalyzedTextPayload {
  return { ...normalizeVerdictPayload(raw), shape: classifyTextShape(raw) }
}

/** 64 位 FNV-1a；用于在本机日志比较完整原始载荷是否相同，不是安全哈希。 */
export function fingerprintPayload(raw: string): string {
  let hash = 0xcbf29ce484222325n
  for (let index = 0; index < raw.length; index += 1) {
    hash ^= BigInt(raw.charCodeAt(index))
    hash = BigInt.asUintN(64, hash * 0x100000001b3n)
  }
  return hash.toString(16).padStart(16, '0')
}

export function summarizeBlocks(blocks: readonly ReviewerContentBlock[]): BlockSummary {
  let textBlocks = 0
  let reasoningBlocks = 0
  let toolCallBlocks = 0
  let textChars = 0
  let reasoningChars = 0
  let text = ''
  for (const block of blocks) {
    if (block.type === 'text') {
      textBlocks += 1
      textChars += block.text.length
      text += block.text
    } else if (block.type === 'reasoning') {
      reasoningBlocks += 1
      reasoningChars += block.text.length
    } else {
      toolCallBlocks += 1
    }
  }
  return {
    blocks: { text: textBlocks, reasoning: reasoningBlocks, toolCalls: toolCallBlocks },
    textChars,
    reasoningChars,
    text,
    hasText: textBlocks > 0,
  }
}

export function summarizeToolCalls(
  calls: readonly ReviewerToolCall[],
): ToolCallDiagnosticSummary {
  const toolCalls: ReviewAttemptToolCall[] = []
  for (const call of calls.slice(0, MAX_DIAGNOSTIC_TOOL_CALLS)) {
    toolCalls.push({
      name: call.name.replace(/[\u0000-\u001f\u007f]/gu, '?').slice(0, 64),
      argsChars: call.arguments.length,
      argsFingerprint: fingerprintPayload(call.arguments),
    })
  }
  return {
    toolCalls,
    toolCallsOmitted: Math.max(0, calls.length - MAX_DIAGNOSTIC_TOOL_CALLS),
  }
}
