import { ReviewFailure } from '../../../core/errors.js'
import { isLanguageTag } from '../../../core/review/language.js'
import type { ReviewerRoute } from '../../../shared/settings.js'
import { getService } from './runtime.js'

/**
 * DSH ctx/agent 的最小本地结构类型。
 * 不从 DSH 包导入类型；所有宿主表面都在运行时重新探测，缺失时失败关闭。
 */
export interface DshReviewerContext {
  readonly llm?: unknown
  readonly tools?: unknown
  readonly settings?: unknown
  readonly get?: unknown
}

export interface DshReviewerAgent {
  readonly options?: unknown
  /** DSH 0.4 的会话级模型选择接口，提供 `current()`。 */
  readonly model?: unknown
  readonly session?: unknown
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

function readField(target: unknown, key: string): unknown {
  if (!isObjectLike(target)) return undefined
  try {
    return (target as Record<string, unknown>)[key]
  } catch {
    return undefined
  }
}

function unavailable(message: string): ReviewFailure {
  return new ReviewFailure('REVIEWER_MODEL_UNAVAILABLE', message)
}

/**
 * DSH 目录条目可以是裸字符串或带 id 的对象；其他形状一律忽略。
 * 空字符串与空 id 不构成可用的提供方/模型标识。
 */
function routeId(entry: unknown): string | undefined {
  if (typeof entry === 'string') return entry.length > 0 ? entry : undefined
  if (!isRecord(entry)) return undefined
  const id = readField(entry, 'id')
  return typeof id === 'string' && id.length > 0 ? id : undefined
}

function normalizeCatalog(value: unknown): string[] {
  const ids: string[] = []
  for (const entry of value as readonly unknown[]) {
    const id = routeId(entry)
    if (id !== undefined) ids.push(id)
  }
  return ids
}

async function listCatalog(
  ctx: DshReviewerContext | null | undefined,
  methodName: 'listProviders' | 'listModels',
  args: readonly unknown[],
  failureMessage: string,
): Promise<string[]> {
  const llm = getService(ctx, 'llm')
  const method = methodOf(llm, methodName)
  if (method === undefined) throw unavailable(failureMessage)

  let result: unknown
  try {
    result = await Reflect.apply(method, llm, args)
  } catch {
    // 宿主目录错误可能带有提供方原始文本，不向核心透传。
    throw unavailable(failureMessage)
  }
  if (!Array.isArray(result)) throw unavailable(failureMessage)
  return normalizeCatalog(result)
}

/** 读取实时提供方目录并归一化为 id 列表；目录不可用时以稳定错误码失败关闭。 */
export async function listProviderIds(
  ctx: DshReviewerContext | null | undefined,
): Promise<string[]> {
  return listCatalog(ctx, 'listProviders', [], 'reviewer provider catalog is unavailable')
}

/** 读取指定提供方的实时模型目录并归一化为 id 列表。 */
export async function listModelIds(
  ctx: DshReviewerContext | null | undefined,
  provider: string,
): Promise<string[]> {
  return listCatalog(ctx, 'listModels', [provider], 'reviewer model catalog is unavailable')
}

function routeField(target: unknown, key: string): string {
  const value = readField(target, key)
  return typeof value === 'string' ? value : ''
}

/** 把宿主当前模型选择收窄为路由；每个字段缺失或不是字符串时即为空。 */
function routeFields(value: unknown): ReviewerRoute {
  return {
    provider: routeField(value, 'provider'),
    model: routeField(value, 'model'),
    reasoningEffort: routeField(value, 'reasoningEffort'),
  }
}

/**
 * 跟随模式读取宿主当前会话的权威模型选择：DSH 0.4 的 agent.model.current()
 * 优先于初始 options，并包含会话内后续切换；没有该接口时读取 agent.options。
 * 当前选择查询失败或返回不完整时不回退已保存的独立路由或硬编码默认值。
 */
export function resolveFollowRoute(agent: DshReviewerAgent | null | undefined): ReviewerRoute {
  const model = readField(agent, 'model')
  const current = methodOf(model, 'current')
  if (current !== undefined) {
    try {
      return routeFields(Reflect.apply(current, model, []))
    } catch {
      return routeFields(undefined)
    }
  }
  return routeFields(readField(agent, 'options'))
}

/**
 * 读取设置服务中 ns=locale 的已保存语言偏好，只接受 BCP 47 形状的标签。
 * 该函数只报告已保存偏好；调用方可以再回退到宿主系统 locale。
 */
export function readSavedLanguagePreference(
  ctx: DshReviewerContext | null | undefined,
): string | undefined {
  try {
    const settings = getService(ctx, 'settings')
    const describe = methodOf(settings, 'describe')
    if (describe === undefined) return undefined
    const descriptors = Reflect.apply(describe, settings, [])
    if (!Array.isArray(descriptors)) return undefined

    for (const descriptor of descriptors as readonly unknown[]) {
      if (readField(descriptor, 'ns') !== 'locale') continue
      const value = readField(descriptor, 'value')
      const preference = readField(value, 'preference')
      return isLanguageTag(preference) ? preference : undefined
    }
  } catch {
    // 设置服务属于可选语言提示来源；读取失败只回退到系统 locale / en。
  }
  return undefined
}

/**
 * 审查请求使用独立的请求方会话命名空间：只对非空字符串的原始会话 id
 * 追加一次 `-auto-reviewer`。无法读取或为空时不提供请求会话 id。
 */
export function reviewerSessionIdFor(
  agent: DshReviewerAgent | null | undefined,
): string | undefined {
  const session = readField(agent, 'session')
  if (!isRecord(session)) return undefined
  const id = readField(session, 'id')
  return typeof id === 'string' && id.length > 0 ? `${id}-auto-reviewer` : undefined
}
