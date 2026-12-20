/**
 * 设置页的纯展示模型：服务端快照与本地草稿的协调、保存决策与模型来源切换。
 * 数值范围、默认值与字段顺序只来自 shared/settings；校验与差异只来自 client/domain；
 * 组件只消费这里的结果，并负责订阅、异步与渲染。
 */

import {
  DEFAULTS,
  SETTINGS_FIELDS,
  SETTINGS_LIMITS,
  validateSettings,
  type Settings,
  type SettingsField,
} from '../../../shared/settings.js'
import {
  buildFormOperations,
  normalizeInitialValues,
  validateDraft,
  type DraftValidation,
  type FormOperation,
  type SettingsDraft,
} from '../../domain/settings-form.js'
import type { ProviderModelGroup } from '../../domain/model-catalog.js'
import type {
  LocalePort,
  LocaleParams,
  SettingsFormSnapshot,
  SettingsMutationFailureReason,
} from '../../ports.js'
import { translate } from '../../ui/translate.js'

export type NumericField = keyof typeof SETTINGS_LIMITS

export type CatalogStatus = 'loading' | 'ready' | 'error'

export type CatalogFailure =
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'thrown'; readonly message: string }

/** 页脚状态只保存文案 key 与错误字段，渲染时再经 LocalePort 取当前语言。 */
export interface SaveStatusMessage {
  readonly kind: 'ok' | 'info' | 'error'
  readonly key: string
  readonly field?: SettingsField | undefined
}

export function normalizedDraft(settings: Settings | null | undefined): SettingsDraft {
  return normalizeInitialValues(settings ?? undefined)
}

/** 规范化后的设置草稿签名；字段顺序固定，可直接作为快照值比较。 */
export function serverDraftKey(settings: Settings): string {
  return JSON.stringify(normalizeInitialValues(settings))
}

export type ServerReconcile =
  | { readonly action: 'ignore' }
  | { readonly action: 'adopt'; readonly nextKey: string; readonly resetDraft: boolean }
  | { readonly action: 'conflict'; readonly nextKey: string }

/**
 * 外部服务端值变化时决定草稿命运：
 * - 值未变化：忽略；
 * - 首次取得服务端值，或草稿等于当前基线（无未保存编辑）：采用新值；
 * - 草稿已经等于新服务端值：只推进基线并清除冲突；
 * - 其余脏草稿：保留草稿并标记冲突，等待显式“加载最新”。
 */
export function reconcileServerSnapshot(
  previousServerKey: string | null,
  baseline: Settings,
  draft: SettingsDraft,
  nextServer: Settings,
): ServerReconcile {
  const nextDraft = normalizeInitialValues(nextServer)
  const nextKey = JSON.stringify(nextDraft)
  if (previousServerKey === nextKey) return { action: 'ignore' }
  if (previousServerKey === null) {
    return { action: 'adopt', nextKey, resetDraft: true }
  }
  const currentDraftKey = JSON.stringify(draft)
  const baselineKey = JSON.stringify(normalizeInitialValues(baseline))
  if (currentDraftKey === nextKey) return { action: 'adopt', nextKey, resetDraft: false }
  if (currentDraftKey === baselineKey) return { action: 'adopt', nextKey, resetDraft: true }
  return { action: 'conflict', nextKey }
}

export type SaveAttempt =
  | { readonly kind: 'blocked' }
  | { readonly kind: 'invalid'; readonly field: SettingsField; readonly key: string }
  | { readonly kind: 'noChanges' }
  | {
      readonly kind: 'save'
      readonly operations: readonly FormOperation[]
      readonly revision: number | undefined
    }

/**
 * 保存前的唯一决策：不可写/冲突/非 ready 时阻止；存在校验错误时不提交；
 * 相对基线无变化时只报告无更改；否则生成 set 操作并携带当前快照 revision。
 */
export function planSave(
  snapshot: SettingsFormSnapshot,
  baseline: Settings,
  draft: SettingsDraft,
  conflict: boolean,
): SaveAttempt {
  if (conflict || snapshot.status !== 'ready' || snapshot.value === null || !snapshot.writable) {
    return { kind: 'blocked' }
  }
  const errors = validateDraft(draft)
  for (const field of SETTINGS_FIELDS) {
    const error = errors[field]
    if (error !== null) return { kind: 'invalid', field, key: error }
  }
  const operations = buildFormOperations(baseline, draft)
  if (operations.length === 0) return { kind: 'noChanges' }
  return { kind: 'save', operations, revision: snapshot.revision ?? undefined }
}

/**
 * 保存成功但端口快照尚未前移时的本地基线：把已接受的操作叠加到提交前基线，
 * 再经共享校验规范化，结果与宿主接受的设置形状一致。
 */
export function applyAcceptedOperations(
  baseline: Settings,
  operations: readonly FormOperation[],
): Settings {
  const raw: Record<string, unknown> = { ...baseline }
  for (const operation of operations) {
    const field = operation.path[0]
    if (field === undefined) continue
    if (operation.op === 'set') raw[field] = operation.value
    else delete raw[field]
  }
  return validateSettings(raw)
}

/** 校验错误码（settings.error.*）的插值参数；范围错误携带共享上下限。 */
export function validationParams(
  field: SettingsField | undefined,
  code: string,
): LocaleParams | undefined {
  if (field === undefined || code !== 'settings.error.range') return undefined
  if (!Object.prototype.hasOwnProperty.call(SETTINGS_LIMITS, field)) return undefined
  const limits = SETTINGS_LIMITS[field as NumericField]
  return { min: limits.min, max: limits.max }
}

/** 渲染时把校验错误码经当前 LocalePort 转成文案；范围参数来自共享常量。 */
export function validationText(
  locale: LocalePort | undefined,
  field: SettingsField,
  code: string,
): string {
  return translate(locale, code, validationParams(field, code))
}

/** 设置卡片共享的只读输入属性；具体卡片只负责自己的字段与分组。 */
export interface SettingsCardFieldsProps {
  readonly draft: SettingsDraft
  readonly errors: DraftValidation
  readonly disabled: boolean
  readonly locale?: LocalePort | undefined
  readonly idPrefix: string
  readonly onChange: (field: SettingsField, value: string) => void
}

/** 保存失败时选择冲突文案或普通失败文案；显式冲突优先。 */
export function saveFailureMessage(
  reason: SettingsMutationFailureReason | undefined,
  alreadyConflicted: boolean,
): SaveStatusMessage {
  const conflicted = reason === 'conflict' || alreadyConflicted
  return {
    kind: 'error',
    key: conflicted ? 'settings.conflict.saveFailed' : 'settings.saveFailed',
  }
}

export interface SaveButtonView {
  readonly disabled: boolean
  readonly labelKey: string
  readonly busy: boolean
}

/** 保存按钮的可用性与文案 key：只读、冲突、保存中均禁用。 */
export function saveButtonView(
  writable: boolean,
  busy: boolean,
  conflict: boolean,
): SaveButtonView {
  return {
    disabled: busy || !writable || conflict,
    labelKey: busy ? 'settings.saving' : 'settings.save',
    busy,
  }
}

/** 切换模型提供方时保持 provider/model 成对有效，并丢弃不再适用的推理强度。 */
export function changeReviewerProvider(
  draft: SettingsDraft,
  provider: string,
  groups: readonly ProviderModelGroup[],
): SettingsDraft {
  const next: SettingsDraft = { ...draft, reviewerProvider: provider }
  if (provider === '') {
    next.reviewerModel = ''
    next.reviewerReasoningEffort = ''
    return next
  }
  const group = groups.find((candidate) => candidate.id === provider)
  const model = group?.models.find((candidate) => candidate.id === draft.reviewerModel)
  if (model === undefined) {
    next.reviewerModel = ''
    next.reviewerReasoningEffort = ''
    return next
  }
  const effort = draft.reviewerReasoningEffort
  if (effort !== '' && !model.efforts.some((option) => option.id === effort)) {
    next.reviewerReasoningEffort = ''
  }
  return next
}

/** 切换模型时只保留新模型目录中仍存在的推理强度。 */
export function changeReviewerModel(
  draft: SettingsDraft,
  modelId: string,
  groups: readonly ProviderModelGroup[],
): SettingsDraft {
  const next: SettingsDraft = { ...draft, reviewerModel: modelId }
  const group = groups.find((candidate) => candidate.id === draft.reviewerProvider)
  const model = group?.models.find((candidate) => candidate.id === modelId)
  const effort = draft.reviewerReasoningEffort
  if (
    model === undefined ||
    effort === '' ||
    !model.efforts.some((option) => option.id === effort)
  ) {
    next.reviewerReasoningEffort = ''
  }
  return next
}

/** 空设置基线：不可用/加载中占位，不参与保存（planSave 会先阻止）。 */
export function emptyBaseline(): Settings {
  return { ...DEFAULTS }
}
