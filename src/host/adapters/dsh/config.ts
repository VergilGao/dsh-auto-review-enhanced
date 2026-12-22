import Schema from '@deepseek-ai/schemastery'
import type { SettingsSource } from '../../../core/ports.js'
import {
  DEFAULTS,
  SETTINGS_FIELDS,
  SETTINGS_LIMITS,
  validateHistoryLimit,
  validateSettings,
  type Settings,
  type SettingsField,
} from '../../../shared/settings.js'

interface SchemaNode {
  min(value: number): SchemaNode
  max(value: number): SchemaNode
  step(value: number): SchemaNode
  default(value: unknown): SchemaNode
  volatile(): SchemaNode
}

interface SchemaBuilder {
  number(): SchemaNode
  string(): SchemaNode
  union(values: readonly unknown[]): SchemaNode
  object(dict: Readonly<Record<string, SchemaNode>>): unknown
}

const schemaBuilder = Schema as unknown as SchemaBuilder

const REVIEWER_ROUTE_MODES = ['specific', 'follow'] as const satisfies readonly Settings['reviewerRouteMode'][]
const REVIEWER_REASON_LANGUAGES = ['auto', 'zh', 'en'] as const satisfies readonly Settings['reviewerReasonLanguage'][]
const FAILURE_POLICIES = ['ask-human', 'deny'] as const satisfies readonly Settings['failurePolicy'][]
const REVIEWER_DENY_POLICIES = ['deny', 'ask-human'] as const satisfies readonly Settings['reviewerDenyPolicy'][]

function numericField(
  builder: SchemaBuilder,
  field: keyof typeof SETTINGS_LIMITS,
): SchemaNode {
  const { min, max } = SETTINGS_LIMITS[field]
  // 所有字段 volatile：运行期保存后产生新的配置引用，下一次审批读取即生效。
  return builder.number()
    .min(min)
    .max(max)
    .step(1)
    .default(DEFAULTS[field])
    .volatile()
}

function textField(
  builder: SchemaBuilder,
  field: 'reviewerProvider' | 'reviewerModel' | 'reviewerReasoningEffort',
): SchemaNode {
  return builder.string().default(DEFAULTS[field]).volatile()
}

/**
 * 构造 DSH Host 配置 schema：字段顺序、默认值、数值范围均来自 shared/settings。
 * 适配器只负责映射到宿主 Schemastery 的链式 API。
 */
export function buildConfigSchema(): unknown {
  // 字面量插入顺序与 SETTINGS_FIELDS 一致；Record 约束防止遗漏或增造字段。
  const fields: Record<SettingsField, SchemaNode> = {
    recentUserMessages: numericField(schemaBuilder, 'recentUserMessages'),
    recentToolCalls: numericField(schemaBuilder, 'recentToolCalls'),
    maxUserMessageChars: numericField(schemaBuilder, 'maxUserMessageChars'),
    maxToolCallSummaryChars: numericField(schemaBuilder, 'maxToolCallSummaryChars'),
    reviewerProvider: textField(schemaBuilder, 'reviewerProvider'),
    reviewerModel: textField(schemaBuilder, 'reviewerModel'),
    reviewerReasoningEffort: textField(schemaBuilder, 'reviewerReasoningEffort'),
    reviewerRouteMode: schemaBuilder
      .union(REVIEWER_ROUTE_MODES)
      .default(DEFAULTS.reviewerRouteMode)
      .volatile(),
    reviewerReasonLanguage: schemaBuilder
      .union(REVIEWER_REASON_LANGUAGES)
      .default(DEFAULTS.reviewerReasonLanguage)
      .volatile(),
    reviewerMaxRounds: numericField(schemaBuilder, 'reviewerMaxRounds'),
    reviewerTimeoutMs: numericField(schemaBuilder, 'reviewerTimeoutMs'),
    historyLimit: numericField(schemaBuilder, 'historyLimit'),
    failurePolicy: schemaBuilder
      .union(FAILURE_POLICIES)
      .default(DEFAULTS.failurePolicy)
      .volatile(),
    reviewerDenyPolicy: schemaBuilder
      .union(REVIEWER_DENY_POLICIES)
      .default(DEFAULTS.reviewerDenyPolicy)
      .volatile(),
  }
  return schemaBuilder.object(fields)
}

function isReference(value: unknown): value is { get(): unknown } {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as { get?: unknown }).get === 'function'
  )
}

/**
 * 读取一个配置字段；DSH volatile 引用每次读取都调用 `.get()` 取得当前快照。
 * 引用抛错或返回值非法时不缓存旧值，交给 validateSettings 安全失败。
 */
function readField(source: Record<string, unknown>, field: string): unknown {
  const value = source[field]
  return isReference(value) ? value.get() : value
}

/**
 * 返回每次调用都重新解包并校验的运行时设置来源。
 * null/undefined 按共享校验语义视为未配置并使用默认值；数组和非对象明确拒绝。
 */
export function readSettingsSource(config: unknown): SettingsSource {
  return {
    read(): Settings {
      if (config === null || config === undefined) return validateSettings(config)
      if (typeof config !== 'object' || Array.isArray(config)) return validateSettings(config)

      const source = config as Record<string, unknown>
      const raw: Record<string, unknown> = {}
      for (const field of SETTINGS_FIELDS) {
        raw[field] = readField(source, field)
      }
      return validateSettings(raw)
    },
  }
}

/**
 * 历史保留容量与审查路由解耦：即使其他字段非法或配置引用损坏，
 * 也只回退到共享默认上限，绝不阻断历史读取或审批路径。
 */
export function readHistoryLimitFromConfig(config: unknown): number {
  try {
    if (config === null || config === undefined) return validateHistoryLimit(undefined)
    if (typeof config !== 'object' || Array.isArray(config)) return validateHistoryLimit(undefined)
    return validateHistoryLimit(readField(config as Record<string, unknown>, 'historyLimit'))
  } catch {
    return validateHistoryLimit(undefined)
  }
}
