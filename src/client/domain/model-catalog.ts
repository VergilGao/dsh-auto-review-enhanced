/**
 * 模型目录的纯展示模型：按 provider 分组、保留全部真实模型，并把当前保存值中
 * 目录未列出的 provider/model/effort 作为禁用的"不可用"占位项保留，绝不丢弃。
 * 只消费适配器规范化后的目录（也容忍宿主原始分组形状），不访问远程服务、
 * 不翻译文案；占位项由界面结合 locale 的 unavailable 文案渲染。
 */

export interface ReasoningEffortOption {
  readonly id: string
  readonly name: string
  readonly description: string | null
}

/** 真实模型及其可选推理强度；efforts 为空表示该模型没有可选项。 */
export interface ModelOption {
  readonly id: string
  readonly name: string
  readonly description: string | null
  readonly efforts: readonly ReasoningEffortOption[]
  readonly defaultEffort: string | null
}

export interface ProviderModelGroup {
  readonly id: string
  readonly name: string
  readonly models: readonly ModelOption[]
}

/** 下拉选项；unavailable 的占位项同时 disabled，用户不能重新选中它。 */
export interface CatalogChoice {
  readonly value: string
  readonly name: string
  readonly unavailable: boolean
  readonly disabled: boolean
}

export interface ModelChoice extends CatalogChoice {
  readonly description: string | null
  readonly efforts: readonly ReasoningEffortOption[]
  readonly defaultEffort: string | null
}

export interface SavedModelSelection {
  readonly provider?: string | null | undefined
  readonly model?: string | null | undefined
  readonly effort?: string | null | undefined
}

/**
 * 当前草稿/保存值对应的选择视图：
 * - providers 始终列出真实 provider；已保存 provider 不在目录时追加占位项；
 * - models 只列当前选中 provider 的真实模型；已保存 model 不在其中时追加占位项；
 * - efforts 只列当前选中模型的真实推理强度；已保存 effort 不在其中时追加占位项；
 * - providerMissing/modelMissing/effortMissing 标记占位项是否存在，供界面提示；
 * - hasProviders 为 false 表示目录为空（界面显示"无可用模型"）。
 */
export interface ModelCatalogView {
  readonly providers: readonly CatalogChoice[]
  readonly models: readonly ModelChoice[]
  readonly efforts: readonly CatalogChoice[]
  readonly providerMissing: boolean
  readonly modelMissing: boolean
  readonly effortMissing: boolean
  readonly hasProviders: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function trimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function descriptionOf(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null
}

function normalizeEfforts(raw: unknown): ReasoningEffortOption[] {
  const source = isRecord(raw) ? raw.efforts : undefined
  if (!Array.isArray(source)) return []
  const efforts: ReasoningEffortOption[] = []
  const seen = new Set<string>()
  for (const item of source) {
    let id: string
    let name: string
    let description: string | null
    if (typeof item === 'string') {
      id = item.trim()
      if (id.length === 0) continue
      name = id
      description = null
    } else if (isRecord(item)) {
      id = trimmedString(item.id)
      if (id.length === 0) continue
      const rawName = trimmedString(item.name)
      name = rawName.length > 0 ? rawName : id
      description = descriptionOf(item.description)
    } else {
      continue
    }
    if (seen.has(id)) continue
    seen.add(id)
    efforts.push({ id, name, description })
  }
  return efforts
}

function defaultEffortOf(raw: unknown): string | null {
  if (!isRecord(raw)) return null
  const value = trimmedString(raw.defaultEffort)
  return value.length > 0 ? value : null
}

function rawGroupsOf(catalog: unknown): readonly unknown[] {
  if (Array.isArray(catalog)) return catalog
  if (!isRecord(catalog)) return []
  if (Array.isArray(catalog.groups)) return catalog.groups
  if (Array.isArray(catalog.providers)) return catalog.providers
  return []
}

/**
 * 按宿主顺序合并 provider 分组并去重（同一 provider/model 只保留首次出现），
 * 丢弃无效条目、空模型 id 与没有任何真实模型的 provider。对规范化目录幂等。
 */
export function groupModelOptions(catalog: unknown): ProviderModelGroup[] {
  const groups: ProviderModelGroup[] = []
  const byProvider = new Map<string, { id: string; name: string; models: ModelOption[] }>()
  const seenPairs = new Set<string>()

  for (const rawGroup of rawGroupsOf(catalog)) {
    if (!isRecord(rawGroup)) continue
    const providerId = trimmedString(rawGroup.id)
    if (providerId.length === 0) continue
    let group = byProvider.get(providerId)
    if (group === undefined) {
      const rawName = trimmedString(rawGroup.name)
      group = { id: providerId, name: rawName.length > 0 ? rawName : providerId, models: [] }
      byProvider.set(providerId, group)
      groups.push(group)
    }
    if (!Array.isArray(rawGroup.models)) continue
    for (const rawModel of rawGroup.models) {
      if (!isRecord(rawModel)) continue
      const modelId = trimmedString(rawModel.id)
      if (modelId.length === 0) continue
      const pair = `${providerId}\u0000${modelId}`
      if (seenPairs.has(pair)) continue
      seenPairs.add(pair)
      const rawName = trimmedString(rawModel.name)
      group.models.push({
        id: modelId,
        name: rawName.length > 0 ? rawName : modelId,
        description: descriptionOf(rawModel.description),
        efforts: normalizeEfforts(rawModel.reasoning),
        defaultEffort: defaultEffortOf(rawModel.reasoning),
      })
    }
  }
  return groups.filter((group) => group.models.length > 0)
}

function savedString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function choice(value: string, name: string): CatalogChoice {
  return { value, name, unavailable: false, disabled: false }
}

function placeholder(value: string): CatalogChoice {
  return { value, name: value, unavailable: true, disabled: true }
}

/**
 * 结合当前保存/草稿值生成 provider、model、effort 三级选项视图。
 * 真实目录项永远可选；保存值未出现在目录中时追加禁用占位项而不是丢弃它。
 */
export function modelCatalogView(
  catalog: unknown,
  selection?: SavedModelSelection | null,
): ModelCatalogView {
  const groups = groupModelOptions(catalog)
  const savedProvider = savedString(selection?.provider)
  const savedModel = savedString(selection?.model)
  const savedEffort = savedString(selection?.effort)
  const providerKey = savedProvider.trim()
  const modelKey = savedModel.trim()
  const effortKey = savedEffort.trim()

  const selectedGroup =
    providerKey.length === 0 ? undefined : groups.find((group) => group.id === providerKey)
  const selectedModel =
    selectedGroup === undefined || modelKey.length === 0
      ? undefined
      : selectedGroup.models.find((model) => model.id === modelKey)
  const providerMissing = providerKey.length > 0 && selectedGroup === undefined
  const modelMissing = modelKey.length > 0 && selectedModel === undefined
  const effortMissing =
    effortKey.length > 0 &&
    !(selectedModel !== undefined && selectedModel.efforts.some((effort) => effort.id === effortKey))

  const providers: CatalogChoice[] = groups.map((group) => choice(group.id, group.name))
  if (providerMissing) providers.push(placeholder(savedProvider))

  const models: ModelChoice[] = []
  if (selectedGroup !== undefined) {
    for (const model of selectedGroup.models) {
      models.push({
        value: model.id,
        name: model.name,
        description: model.description,
        efforts: model.efforts,
        defaultEffort: model.defaultEffort,
        unavailable: false,
        disabled: false,
      })
    }
  }
  if (modelMissing) {
    models.push({
      value: savedModel,
      name: savedModel,
      description: null,
      efforts: [],
      defaultEffort: null,
      unavailable: true,
      disabled: true,
    })
  }

  const efforts: CatalogChoice[] = []
  if (selectedModel !== undefined) {
    for (const effort of selectedModel.efforts) efforts.push(choice(effort.id, effort.name))
  }
  if (effortMissing) efforts.push(placeholder(savedEffort))

  return {
    providers,
    models,
    efforts,
    providerMissing,
    modelMissing,
    effortMissing,
    hasProviders: groups.length > 0,
  }
}
