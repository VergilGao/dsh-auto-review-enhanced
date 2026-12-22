/**
 * 设置表单的纯模型：初始值规范化、逐字段校验、差异操作与脏检查。
 * 默认值、字段顺序与数值范围只来自 shared/settings；这里不复制常量、
 * 不翻译错误文案、不缓存草稿。草稿保留、冲突提示与提交时机由调用方管理。
 */

import {
  DEFAULTS,
  SETTINGS_FIELDS,
  SETTINGS_LIMITS,
  type ReviewerReasonLanguage,
  type ReviewerRouteMode,
  type FailurePolicy,
  type ReviewerDenyPolicy,
  type Settings,
  type SettingsField,
} from '../../shared/settings.js'

/**
 * 单字段写入操作；结构与 client/ports.ts 的 FormOperation 一致，便于直接传入
 * SettingsFormPort.mutate(operations, revision)。domain 不反向依赖 ports。
 */
export interface FormSetOperation {
  readonly op: 'set'
  /** 第一段是 Settings 字段名；表单当前只写单段字段。 */
  readonly path: readonly [SettingsField]
  readonly value: unknown
}

export interface FormUnsetOperation {
  readonly op: 'unset'
  readonly path: readonly [SettingsField]
}

export type FormOperation = FormSetOperation | FormUnsetOperation

/**
 * 表单草稿：所有字段都以字符串保存，数值输入框的原始文本可包含非法值，
 * 枚举值也可以是尚未通过校验的任意文本，由 validateDraft 逐字段报告。
 */
export type SettingsDraft = Record<SettingsField, string>

/** 允许部分或宽松的草稿输入；未提供（undefined）的字段回退到基线值。 */
export type SettingsDraftInput = Partial<Record<SettingsField, unknown>> | null | undefined

export type ValidationErrorCode =
  | 'settings.error.integer'
  | 'settings.error.range'
  | 'settings.error.reviewerPair'
  | 'settings.error.invalid'

export type DraftValidation = Record<SettingsField, ValidationErrorCode | null>

type NumericField = keyof typeof SETTINGS_LIMITS
type TextField = 'reviewerProvider' | 'reviewerModel' | 'reviewerReasoningEffort'
type EnumField =
  | 'reviewerRouteMode'
  | 'reviewerReasonLanguage'
  | 'failurePolicy'
  | 'reviewerDenyPolicy'

const NUMERIC_FIELDS: readonly NumericField[] = [
  'recentUserMessages',
  'recentToolCalls',
  'maxUserMessageChars',
  'maxToolCallSummaryChars',
  'reviewerMaxRounds',
  'reviewerTimeoutMs',
  'historyLimit',
]

const TEXT_FIELDS: readonly TextField[] = [
  'reviewerProvider',
  'reviewerModel',
  'reviewerReasoningEffort',
]

const ENUM_VALUES: Readonly<Record<EnumField, readonly string[]>> = {
  reviewerRouteMode: ['specific', 'follow'] satisfies readonly ReviewerRouteMode[],
  reviewerReasonLanguage: ['auto', 'zh', 'en'] satisfies readonly ReviewerReasonLanguage[],
  failurePolicy: ['ask-human', 'deny'] satisfies readonly FailurePolicy[],
  reviewerDenyPolicy: ['deny', 'ask-human'] satisfies readonly ReviewerDenyPolicy[],
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 只解析安全整数；字符串必须是可选负号的十进制整数，拒绝小数、指数和空白串。 */
function parseInteger(value: unknown): number | null {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) return null
    return value === 0 ? 0 : value
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!/^-?\d+$/.test(trimmed)) return null
    const parsed = Number(trimmed)
    if (!Number.isSafeInteger(parsed)) return null
    return parsed === 0 ? 0 : parsed
  }
  return null
}

/**
 * 把服务端快照（或任意宽松输入）规范化为草稿字符串：
 * 数值取安全整数（不可解析才回退默认值，范围内校验留给 validateDraft 以便
 * 向用户报告范围错误），文本裁剪首尾空白，枚举只保留受支持的值。
 * 只接受普通值，不读取字段引用或 getter 语义。
 */
export function normalizeInitialValues(values: unknown): SettingsDraft {
  const source = isRecord(values) ? values : {}
  const computed = {} as Record<SettingsField, string>
  for (const field of NUMERIC_FIELDS) {
    const raw = source[field]
    const parsed = raw === undefined ? DEFAULTS[field] : parseInteger(raw)
    computed[field] = String(parsed === null ? DEFAULTS[field] : parsed)
  }
  for (const field of TEXT_FIELDS) {
    const raw = source[field]
    computed[field] = typeof raw === 'string' ? raw.trim() : DEFAULTS[field]
  }
  computed.reviewerRouteMode =
    source.reviewerRouteMode === 'follow' || source.reviewerRouteMode === 'specific'
      ? source.reviewerRouteMode
      : DEFAULTS.reviewerRouteMode
  computed.reviewerReasonLanguage =
    source.reviewerReasonLanguage === 'auto' ||
    source.reviewerReasonLanguage === 'zh' ||
    source.reviewerReasonLanguage === 'en'
      ? source.reviewerReasonLanguage
      : DEFAULTS.reviewerReasonLanguage
  computed.failurePolicy =
    source.failurePolicy === 'ask-human' || source.failurePolicy === 'deny'
      ? source.failurePolicy
      : DEFAULTS.failurePolicy
  computed.reviewerDenyPolicy =
    source.reviewerDenyPolicy === 'deny' || source.reviewerDenyPolicy === 'ask-human'
      ? source.reviewerDenyPolicy
      : DEFAULTS.reviewerDenyPolicy
  // 输出键顺序固定为 SETTINGS_FIELDS，与 Settings 契约和历史快照一致。
  const draft = {} as Record<SettingsField, string>
  for (const field of SETTINGS_FIELDS) draft[field] = computed[field]
  return draft
}

/** 把规范化草稿还原为类型化基线；仅用于内部比较与缺省字段回退。 */
function draftToSettings(draft: SettingsDraft): Settings {
  return {
    recentUserMessages: Number(draft.recentUserMessages),
    recentToolCalls: Number(draft.recentToolCalls),
    maxUserMessageChars: Number(draft.maxUserMessageChars),
    maxToolCallSummaryChars: Number(draft.maxToolCallSummaryChars),
    reviewerProvider: draft.reviewerProvider,
    reviewerModel: draft.reviewerModel,
    reviewerReasoningEffort: draft.reviewerReasoningEffort,
    reviewerRouteMode: draft.reviewerRouteMode as ReviewerRouteMode,
    reviewerReasonLanguage: draft.reviewerReasonLanguage as ReviewerReasonLanguage,
    reviewerMaxRounds: Number(draft.reviewerMaxRounds),
    reviewerTimeoutMs: Number(draft.reviewerTimeoutMs),
    historyLimit: Number(draft.historyLimit),
    failurePolicy: draft.failurePolicy as FailurePolicy,
    reviewerDenyPolicy: draft.reviewerDenyPolicy as ReviewerDenyPolicy,
  }
}

interface DraftAnalysis {
  readonly errors: DraftValidation
  /** 仅当对应字段 errors 为 null 时该值可信。 */
  readonly values: Settings
}

/**
 * 逐字段校验并规范化；缺失字段使用 fallback（validateDraft 用共享默认值，
 * buildFormOperations 用服务端基线）。所有字段都检查，不在首个错误处停止。
 */
function analyzeDraft(draft: SettingsDraftInput, fallback: Settings): DraftAnalysis {
  const source = isRecord(draft) ? draft : {}
  const rawErrors = {} as Record<SettingsField, ValidationErrorCode | null>
  const values = {} as Record<SettingsField, unknown>

  for (const field of NUMERIC_FIELDS) {
    const raw = source[field] === undefined ? fallback[field] : source[field]
    const parsed = parseInteger(raw)
    if (parsed === null) {
      rawErrors[field] = 'settings.error.integer'
      values[field] = fallback[field]
      continue
    }
    const { min, max } = SETTINGS_LIMITS[field]
    rawErrors[field] = parsed < min || parsed > max ? 'settings.error.range' : null
    values[field] = parsed
  }
  for (const field of TEXT_FIELDS) {
    const raw = source[field] === undefined ? fallback[field] : source[field]
    if (typeof raw !== 'string') {
      rawErrors[field] = 'settings.error.invalid'
      values[field] = fallback[field]
      continue
    }
    rawErrors[field] = null
    values[field] = raw.trim()
  }
  for (const field of Object.keys(ENUM_VALUES) as EnumField[]) {
    const raw = source[field] === undefined ? fallback[field] : source[field]
    if (typeof raw !== 'string' || !ENUM_VALUES[field].includes(raw)) {
      rawErrors[field] = 'settings.error.invalid'
      values[field] = fallback[field]
      continue
    }
    rawErrors[field] = null
    values[field] = raw
  }

  // 成对校验发生在裁剪之后；只有两侧都是字符串时才用成对错误覆盖 null。
  if (rawErrors.reviewerProvider === null && rawErrors.reviewerModel === null) {
    const provider = values.reviewerProvider as string
    const model = values.reviewerModel as string
    if ((provider === '') !== (model === '')) {
      rawErrors.reviewerProvider = 'settings.error.reviewerPair'
      rawErrors.reviewerModel = 'settings.error.reviewerPair'
    }
  }

  const errors = {} as DraftValidation
  for (const field of SETTINGS_FIELDS) errors[field] = rawErrors[field] ?? null
  return { errors, values: values as unknown as Settings }
}

/**
 * 返回每个 Settings 字段的错误码或 null；缺失字段按共享默认值视为有效。
 * 错误码直接是 locale key（settings.error.*），范围为闭区间，参数可由
 * 调用方从 SETTINGS_LIMITS[field] 取得并交给 LocalePort 插值。
 */
export function validateDraft(draft: SettingsDraftInput): DraftValidation {
  return analyzeDraft(draft, DEFAULTS).errors
}

/**
 * 只对相对服务端基线发生变化的字段生成 set 操作，顺序固定为 SETTINGS_FIELDS。
 * 草稿缺失字段回退到服务端基线；任何字段校验失败都返回空数组，绝不部分写入。
 * revision 不嵌入操作，调用方把快照 revision 作为 SettingsFormPort.mutate 的
 * 第二参数提交。
 */
export function buildFormOperations(
  server: Settings,
  draft: SettingsDraftInput,
): FormOperation[] {
  const initialDraft = normalizeInitialValues(server)
  const baseline = draftToSettings(initialDraft)
  const { errors, values } = analyzeDraft(draft, baseline)
  if (SETTINGS_FIELDS.some((field) => errors[field] !== null)) return []

  const operations: FormOperation[] = []
  for (const field of SETTINGS_FIELDS) {
    if (values[field] !== baseline[field]) {
      operations.push({ op: 'set', path: [field], value: values[field] })
    }
  }
  return operations
}

/**
 * 草稿是否有未保存编辑：与 buildFormOperations 一样按规范化后是否等于服务端
 * 基线判断；非法或无法解析的输入也算脏草稿，提醒调用方保留它而不是覆盖。
 * 对有效草稿，结果恒等于 buildFormOperations(server, draft).length > 0。
 */
export function isDraftDirty(server: Settings, draft: SettingsDraftInput): boolean {
  const initialDraft = normalizeInitialValues(server)
  if (!isRecord(draft)) return false
  for (const field of NUMERIC_FIELDS) {
    const raw = draft[field]
    if (raw === undefined) continue
    const parsed = parseInteger(raw)
    if (parsed === null || parsed !== Number(initialDraft[field])) return true
  }
  for (const field of TEXT_FIELDS) {
    const raw = draft[field]
    if (raw === undefined) continue
    if (typeof raw !== 'string' || raw.trim() !== initialDraft[field]) return true
  }
  for (const field of Object.keys(ENUM_VALUES) as EnumField[]) {
    const raw = draft[field]
    if (raw === undefined) continue
    if (raw !== initialDraft[field]) return true
  }
  return false
}
