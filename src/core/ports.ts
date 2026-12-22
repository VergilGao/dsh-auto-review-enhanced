import type { ReviewerRoute, Settings } from '../shared/settings.js'
import type { SessionEvent as EvidenceSessionEvent } from './review/evidence.js'

/**
 * 核心端口：业务规则只通过这里描述的窄接口获得外部效果（模型、工具、时钟、
 * 日志、历史与宿主审批）。端口不暴露 DSH 类型或宿主对象形状，适配器负责
 * 在边界处完成翻译与校验。
 */

/** 时间来源；核心不直接读取系统时钟。 */
export interface Clock {
  /** 返回毫秒时间戳。 */
  now(): number
}

/** 日志端口；所有方法可选，调用方必须吞掉日志自身抛出的异常。 */
export interface LoggerPort {
  debug?(message: string): void
  info?(message: string): void
  warn?(message: string): void
  error?(message: string): void
}

/** 会话日志事件的最小可读形状；与证据构建器的输入同构。 */
export type SessionEvent = EvidenceSessionEvent

/** 审查模型内容块：只包含文本、推理文本与工具调用三种领域形状。 */
export type ReviewerContentBlock =
  | { type: 'text'; text: string }
  | { type: 'reasoning'; text: string }
  | { type: 'tool-call'; id: string; name: string; arguments: string }

/**
 * 审查对话消息的领域形状。适配器负责补全宿主所需的消息 id、source 等元数据；
 * 核心不携带任何宿主消息格式。
 */
export type ReviewMessage =
  | { role: 'user'; content: readonly ReviewerContentBlock[] }
  | { role: 'assistant'; content: readonly ReviewerContentBlock[] }
  | {
      role: 'tool'
      toolCallId: string
      content: readonly ReviewerContentBlock[]
      isError: boolean
    }

/** 提供给模型声明的工具定义；结构化结论工具由核心自行追加。 */
export interface ReviewerToolDefinition {
  name: string
  description?: string
  parameters?: unknown
}

/** 一次只读工具调用；arguments 保持模型给出的 JSON 文本。 */
export interface ReviewerToolCall {
  id: string
  name: string
  arguments: string
}

/** 与某次工具调用按 callId 关联的标准化结果。 */
export interface ReviewerToolResult {
  callId: string
  content: readonly ReviewerContentBlock[]
  isError: boolean
}

/**
 * 请求中携带的模型路由。reasoningEffort 为空时该属性整体省略，
 * 使适配器能直接区分“未指定推理强度”与一个空选项。
 */
export interface ReviewerModelRoute {
  provider: string
  model: string
  reasoningEffort?: string
}

export interface ReviewerModelRequest {
  route: ReviewerModelRoute
  /** 仅当适配器提供非空请求方会话 id 时出现，值为 `${sourceSessionId}-auto-reviewer`。 */
  sessionId?: string
  systemPrompt: string
  messages: readonly ReviewMessage[]
  tools: readonly ReviewerToolDefinition[]
  signal?: AbortSignal
}

/**
 * 提供方结束原因。核心只把 stop 与 tool-calls 当作可继续解析的成功结束；
 * max-tokens 与显式 error/aborted 映射失败，其余未知/畸形值同样失败关闭。
 * failure.code 仅作安全分类标签；核心不会把原始异常文本或模型输出写入错误消息。
 */
export type ReviewerFinishKind = 'stop' | 'tool-calls' | 'max-tokens' | 'error' | 'aborted'

export interface ReviewerFinish {
  kind: ReviewerFinishKind
  failure?: {
    code?: string
    [key: string]: unknown
  }
  [key: string]: unknown
}

export interface ReviewerModelResponse {
  blocks: readonly ReviewerContentBlock[]
  /** 提供方原始 usage；缺失或非法字段由用量记账忽略，不推断补零。 */
  usage?: unknown
  finish: ReviewerFinish
}

/**
 * 审查会话端口：一次 `review` 所需的模型与只读工具能力都从这里取得。
 * - `tools` 只声明宿主真实注册的 read/glob/grep；核心仍会再次按白名单过滤。
 * - `languageHint` 返回已校验的语言提示（已保存偏好优先，其次宿主系统 locale），
 *   核心只在设置为 auto 时采用它，非法或缺失会回退到 en。
 * - `requestSessionId` 已包含 `-auto-reviewer` 后缀；核心不重复拼接。
 */
export interface ReviewerSessionPort {
  resolveRoute(settings: Settings): ReviewerRoute
  readonly tools: readonly ReviewerToolDefinition[]
  languageHint(): string | undefined
  requestSessionId?(): string | undefined
  verifyRoute(route: ReviewerRoute, signal?: AbortSignal): Promise<void>
  complete(request: ReviewerModelRequest): Promise<ReviewerModelResponse>
  executeTools(
    calls: readonly ReviewerToolCall[],
    signal?: AbortSignal,
  ): Promise<readonly ReviewerToolResult[]>
}

/** 审批结果，与人工审批 `next()` 的返回值同型。 */
export type ApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'

export type DenialNoticeKind =
  | 'human-direct'
  | 'reviewer-auto'
  | 'reviewer-human'
  | 'failure-policy'

/** 一次性工具错误反馈：区分直接人工拒绝、模型自动拒绝、人工复核维持拒绝和失败策略拒绝。 */
export interface DenialNotice {
  kind: DenialNoticeKind
  reason?: string
}

/** 审查证据构建所需的上下文；由审批适配器确保工作目录并抓取事件快照。 */
export interface ApprovalEvidenceContext {
  cwd: string
  /** 宿主权威 workspace-write 根；兼容调用方缺失时由核心回退到 cwd。 */
  workspaceRoot?: string
  /** 宿主平台短标识；非法或缺失时证据记为 unknown。 */
  platform?: string
  events: readonly SessionEvent[]
}

/**
 * 一次宿主审批请求的领域投影（由审批适配器创建）。
 * 预设选择通过 `isSelected` 实时重新查询，不能在构造时缓存，否则审查进行中
 * 切换预设仍可能错误放行。`reviewer` 绑定本次请求方（工作区或未来的其他模式）
 * 可用的模型与只读工具；`next` 只在核心决定转人工时调用。
 */
export interface ApprovalInvocation {
  readonly sessionId: string
  readonly toolName: string
  readonly callId?: string | undefined
  readonly approvalReason: string
  readonly signal?: AbortSignal | undefined
  readonly reviewer: ReviewerSessionPort
  /** 实时判断当前会话是否仍选中本插件预设。 */
  isSelected(): boolean
  /** 确保工作目录并读取会话事件快照；调用失败必须抛出，不得伪造证据。 */
  loadEvidenceContext(signal?: AbortSignal): Promise<ApprovalEvidenceContext>
  /** 委托人工审批边界；核心只在转人工路径调用。 */
  next(): Promise<ApprovalOutcome>
}

/** 开始一条审批历史记录所需的字段；`now` 与 `id` 由调用方/仓库决定。 */
export interface HistoryBeginInput {
  id?: string | undefined
  sessionId: string
  toolName: string
  callId?: string | undefined
  approvalReason?: string | undefined
  arguments?: unknown
  now?: number | undefined
}

/**
 * 审批历史日志端口。泛型参数是共享历史契约中的记录类型（Task 5 的
 * `HistoryRecord`），核心端口在此不反向依赖该契约的具体字段。
 * - `begin` 只在内存中创建 reviewing 记录，不落盘。
 * - `save` 持久化终态/委托快照；失败必须拒绝，门据此拒绝自动放行。
 * - `closed` 表示仓库已关闭；`dispose` 幂等。
 */
export interface HistoryJournal<TRecord = unknown> {
  readonly closed: boolean
  begin(input: HistoryBeginInput): TRecord
  save(record: TRecord): Promise<void>
  dispose(): Promise<void>
}

/**
 * 运行时设置来源。每次 `read` 都重新解包宿主配置引用并校验，返回新快照；
 * 解包或校验失败时抛出，由调用方按安全策略处理。
 */
export interface SettingsSource {
  read(): Settings
}
