/**
 * 设置模型：字段顺序、默认值与数值范围的唯一事实来源。
 * Host 配置校验与 Client 设置表单都引用这里，不在适配器或组件中复制常量。
 */

export type ReviewerRouteMode = 'specific' | 'follow'
export type FailurePolicy = 'ask-human' | 'deny'
export type ReviewerDenyPolicy = 'deny' | 'ask-human'
export type ReviewerReasonLanguage = 'auto' | 'zh' | 'en'

/** 一次审查使用的模型路由；空字符串表示该字段未配置，绝不自动回退。 */
export interface ReviewerRoute {
  provider: string
  model: string
  reasoningEffort: string
}

export interface Settings {
  recentUserMessages: number
  recentToolCalls: number
  maxUserMessageChars: number
  maxToolCallSummaryChars: number
  reviewerProvider: string
  reviewerModel: string
  reviewerReasoningEffort: string
  reviewerRouteMode: ReviewerRouteMode
  reviewerReasonLanguage: ReviewerReasonLanguage
  reviewerMaxRounds: number
  reviewerTimeoutMs: number
  historyLimit: number
  failurePolicy: FailurePolicy
  reviewerDenyPolicy: ReviewerDenyPolicy
}

/** 七个有界整数设置的范围；上下限都包含在合法范围内。 */
export const SETTINGS_LIMITS = Object.freeze({
  recentUserMessages: Object.freeze({ min: 0, max: 20 }),
  recentToolCalls: Object.freeze({ min: 0, max: 20 }),
  maxUserMessageChars: Object.freeze({ min: 200, max: 8000 }),
  maxToolCallSummaryChars: Object.freeze({ min: 100, max: 4000 }),
  // N 表示最多允许 N 轮实际只读工具调查；格式纠正不占轮次。
  reviewerMaxRounds: Object.freeze({ min: 1, max: 32 }),
  reviewerTimeoutMs: Object.freeze({ min: 1000, max: 300000 }),
  historyLimit: Object.freeze({ min: 1, max: 5000 }),
})

type BoundedSetting = keyof typeof SETTINGS_LIMITS
type TextSetting = 'reviewerProvider' | 'reviewerModel' | 'reviewerReasoningEffort'

export const DEFAULTS: Readonly<Settings> = Object.freeze({
  recentUserMessages: 6,
  recentToolCalls: 8,
  maxUserMessageChars: 2000,
  maxToolCallSummaryChars: 600,
  reviewerProvider: '',
  reviewerModel: '',
  reviewerReasoningEffort: '',
  // specific 即独立路由，不跟随当前代理。
  reviewerRouteMode: 'specific',
  reviewerReasonLanguage: 'auto',
  reviewerMaxRounds: 8,
  reviewerTimeoutMs: 60000,
  historyLimit: 256,
  failurePolicy: 'ask-human',
  reviewerDenyPolicy: 'deny',
})

/**
 * 字段的规范顺序：Settings、DEFAULTS、settingsKey、配置 schema 与设置表单
 * 都按此顺序排列，界面分组可以另加，但不得改变这里的稳定顺序。
 */
export const SETTINGS_FIELDS = Object.freeze([
  'recentUserMessages',
  'recentToolCalls',
  'maxUserMessageChars',
  'maxToolCallSummaryChars',
  'reviewerProvider',
  'reviewerModel',
  'reviewerReasoningEffort',
  'reviewerRouteMode',
  'reviewerReasonLanguage',
  'reviewerMaxRounds',
  'reviewerTimeoutMs',
  'historyLimit',
  'failurePolicy',
  'reviewerDenyPolicy',
] as const)

export type SettingsField = (typeof SETTINGS_FIELDS)[number]

function boundedInteger(input: Record<string, unknown>, field: BoundedSetting): number {
  const raw = input[field]
  const value = raw === undefined ? DEFAULTS[field] : raw
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new TypeError(`${field} must be a finite integer`)
  }
  const { min, max } = SETTINGS_LIMITS[field]
  if (value < min || value > max) {
    throw new RangeError(`${field} must be between ${min} and ${max}`)
  }
  return value
}

function textField(input: Record<string, unknown>, field: TextSetting): string {
  const raw = input[field]
  const value = raw === undefined ? DEFAULTS[field] : raw
  if (typeof value !== 'string') {
    throw new TypeError(`${field} must be a string`)
  }
  return value.trim()
}

function enumField<T extends string>(
  field: string,
  raw: unknown,
  fallback: T,
  allowed: readonly T[],
  expected: string,
): T {
  const value = raw === undefined ? fallback : raw
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    throw new TypeError(`${field} must be ${expected}`)
  }
  return value as T
}

/**
 * 校验并规范化任意输入为 Settings：缺失字段取默认值，数值必须落在范围内，
 * 文本裁剪首尾空白，provider/model 必须同时配置或同时为空，未知字段忽略。
 * 字段级错误信息都以出错字段开头，便于表单与日志定位到具体设置。
 * 输出字段顺序固定为 SETTINGS_FIELDS，避免对象形状随输入漂移。
 */
export function validateSettings(raw: unknown): Settings {
  let input: Record<string, unknown>
  if (raw === undefined || raw === null) {
    input = {}
  } else if (typeof raw === 'object' && !Array.isArray(raw)) {
    input = raw as Record<string, unknown>
  } else {
    throw new TypeError('workspace auto review settings must be an object')
  }

  const recentUserMessages = boundedInteger(input, 'recentUserMessages')
  const recentToolCalls = boundedInteger(input, 'recentToolCalls')
  const maxUserMessageChars = boundedInteger(input, 'maxUserMessageChars')
  const maxToolCallSummaryChars = boundedInteger(input, 'maxToolCallSummaryChars')
  const reviewerProvider = textField(input, 'reviewerProvider')
  const reviewerModel = textField(input, 'reviewerModel')
  const reviewerReasoningEffort = textField(input, 'reviewerReasoningEffort')

  // 成对校验发生在裁剪之后：只配一边（含空白值）会让独立路由不完整。
  if ((reviewerProvider === '') !== (reviewerModel === '')) {
    throw new TypeError('reviewerProvider and reviewerModel must be configured together')
  }

  // 按 SETTINGS_FIELDS 的规范顺序继续校验其余字段，多个错误同时存在时
  // 也总是定位到字段顺序中靠前的那个。
  const reviewerRouteMode = enumField(
    'reviewerRouteMode',
    input.reviewerRouteMode,
    DEFAULTS.reviewerRouteMode,
    ['specific', 'follow'] as const,
    'specific or follow',
  )
  const reviewerReasonLanguage = enumField(
    'reviewerReasonLanguage',
    input.reviewerReasonLanguage,
    DEFAULTS.reviewerReasonLanguage,
    ['auto', 'zh', 'en'] as const,
    'auto, zh, or en',
  )
  const reviewerMaxRounds = boundedInteger(input, 'reviewerMaxRounds')
  const reviewerTimeoutMs = boundedInteger(input, 'reviewerTimeoutMs')
  const historyLimit = boundedInteger(input, 'historyLimit')
  const failurePolicy = enumField(
    'failurePolicy',
    input.failurePolicy,
    DEFAULTS.failurePolicy,
    ['ask-human', 'deny'] as const,
    'ask-human or deny',
  )
  const reviewerDenyPolicy = enumField(
    'reviewerDenyPolicy',
    input.reviewerDenyPolicy,
    DEFAULTS.reviewerDenyPolicy,
    ['deny', 'ask-human'] as const,
    'deny or ask-human',
  )

  return {
    recentUserMessages,
    recentToolCalls,
    maxUserMessageChars,
    maxToolCallSummaryChars,
    reviewerProvider,
    reviewerModel,
    reviewerReasoningEffort,
    reviewerRouteMode,
    reviewerReasonLanguage,
    reviewerMaxRounds,
    reviewerTimeoutMs,
    historyLimit,
    failurePolicy,
    reviewerDenyPolicy,
  }
}

/**
 * 审查配置指纹：先按 validateSettings 规范化，再排除仅影响保留容量的
 * historyLimit。其余十三个字段任一变化都必须改变指纹，使进行中的结论失效。
 */
export function settingsKey(settings: Settings): string {
  const normalized = validateSettings(settings)
  const keyed: Record<string, unknown> = {}
  for (const field of SETTINGS_FIELDS) {
    if (field === 'historyLimit') continue
    keyed[field] = normalized[field]
  }
  return JSON.stringify(keyed)
}

function routeText(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/**
 * 计算一次审查实际使用的路由。
 * 跟随模式只取当前代理传入的路由，三个字段各自缺失即为空，绝不回退到
 * 已保存的独立配置或任何硬编码模型；显式模式只取已校验的设置。
 */
export function effectiveReviewerRoute(
  settings: Settings,
  agentRoute: Partial<ReviewerRoute> | undefined,
): ReviewerRoute {
  if (settings.reviewerRouteMode === 'follow') {
    return {
      provider: routeText(agentRoute?.provider),
      model: routeText(agentRoute?.model),
      reasoningEffort: routeText(agentRoute?.reasoningEffort),
    }
  }
  return {
    provider: routeText(settings.reviewerProvider),
    model: routeText(settings.reviewerModel),
    reasoningEffort: routeText(settings.reviewerReasoningEffort),
  }
}

/**
 * 仅校验历史上限的单个值：非负安全整数且在 1–5000 内才生效，否则回退到
 * DEFAULTS.historyLimit。配置引用的解包（如 .get()）属于 Host 配置适配器，
 * 不在这里进行，因此读取失效配置也不可能阻断历史或审批路径。
 */
export function validateHistoryLimit(value: unknown): number {
  const { min, max } = SETTINGS_LIMITS.historyLimit
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    return DEFAULTS.historyLimit
  }
  return value
}
